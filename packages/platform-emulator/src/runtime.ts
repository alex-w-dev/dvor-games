import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { IncomingMessage, Server } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import {
  GameScriptRoom,
  type StartMatchOpts,
} from "./match/rooms/game-script-room";
import { signTicket, verifyTicket } from "./match/ticket";
import {
  buildLobbyList,
  lobbyGroupPrefix,
  normalizeLobbyShard,
} from "./match/lobby-shards";
import { logBus } from "./match/log-bus";
import { gameIdFromSlug, gameVersionIdFromSlug } from "./ids";

const TICKET_SECRET =
  process.env.MATCH_TICKET_SECRET ||
  process.env.JWT_SECRET ||
  "dev-match-ticket";

export type RuntimeOptions = {
  gamesRoot: string;
  publicUrl: string;
  mainApiBase: string;
  internalSecret: string;
};

type ScriptHit = { source: string; tickRate: number };

export class MatchRuntime {
  private readonly rooms = new Map<string, GameScriptRoom>();
  private readonly roomsCreating = new Map<string, Promise<GameScriptRoom>>();
  private readonly scriptCache = new Map<string, ScriptHit>();
  private wss: WebSocketServer | null = null;

  constructor(private readonly opts: RuntimeOptions) {}

  get ticketSecret(): string {
    return TICKET_SECRET;
  }

  attach(server: Server): void {
    this.wss = new WebSocketServer({ noServer: true });
    server.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url || "/", this.opts.publicUrl);
      if (url.pathname !== "/match") {
        socket.destroy();
        return;
      }
      this.wss!.handleUpgrade(req, socket, head, (ws) => {
        this.wss!.emit("connection", ws, req);
      });
    });
    this.wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
      void this.onConnection(ws, req);
    });
  }

  issueTicket(input: {
    slug: string;
    kind: "lobby" | "match";
    mode?: string;
    instanceId?: string;
    lobbyShard?: number;
    sub?: string;
    username?: string;
  }): {
    ticket: string;
    kind: "lobby" | "match";
    gameId: number;
    gameVersionId: string;
    matchRuntimeUrl: string;
    slug: string;
  } {
    const gameId = gameIdFromSlug(input.slug);
    const gameVersionId = gameVersionIdFromSlug(input.slug);
    const ticket = signTicket(
      {
        sub: input.sub || "local-dev",
        gameId,
        gameVersionId,
        slug: input.slug,
        kind: input.kind,
        mode: input.mode,
        instanceId: input.instanceId,
        lobbyShard: input.lobbyShard,
        username: input.username || "Local Dev",
      },
      TICKET_SECRET,
    );
    return {
      ticket,
      kind: input.kind,
      gameId,
      gameVersionId,
      matchRuntimeUrl: this.opts.publicUrl,
      slug: input.slug,
    };
  }

  private loadScript(slug: string, kind: "lobby" | "match"): ScriptHit | null {
    const cacheKey = `${slug}:${kind}`;
    const cached = this.scriptCache.get(cacheKey);
    if (cached) return cached;

    const candidates = [
      path.join(this.opts.gamesRoot, slug, "dist", "server", `${kind}.js`),
      path.join(this.opts.gamesRoot, slug, "server", `${kind}.js`),
    ];
    let source: string | null = null;
    for (const file of candidates) {
      if (fs.existsSync(file)) {
        source = fs.readFileSync(file, "utf8");
        break;
      }
    }
    if (!source) return null;

    let tickRate = 20;
    const manifestPath = path.join(
      this.opts.gamesRoot,
      slug,
      "dist",
      "platform.manifest.json",
    );
    const manifestAlt = path.join(
      this.opts.gamesRoot,
      slug,
      "platform.manifest.json",
    );
    for (const mp of [manifestPath, manifestAlt]) {
      if (!fs.existsSync(mp)) continue;
      try {
        const m = JSON.parse(fs.readFileSync(mp, "utf8")) as {
          tickRate?: number;
        };
        if (m.tickRate) tickRate = Number(m.tickRate) || 20;
      } catch {
        /* ignore */
      }
      break;
    }

    const hit = { source, tickRate };
    this.scriptCache.set(cacheKey, hit);
    return hit;
  }

  /** Drop script cache so rebuilds are picked up. */
  invalidateScripts(slug?: string): void {
    if (!slug) {
      this.scriptCache.clear();
      return;
    }
    for (const key of [...this.scriptCache.keys()]) {
      if (key.startsWith(`${slug}:`)) this.scriptCache.delete(key);
    }
  }

  /** Invalidate scripts and tear down live rooms for a rebuilt game. */
  async reloadGame(slug: string): Promise<void> {
    this.invalidateScripts(slug);
    const doomed: GameScriptRoom[] = [];
    for (const [id, room] of this.rooms) {
      if (room.slug !== slug) continue;
      this.rooms.delete(id);
      doomed.push(room);
    }
    await Promise.all(
      doomed.map((room) =>
        room.dispose("reload").catch(() => {
          /* ignore */
        }),
      ),
    );
  }

  private roomKey(payload: {
    kind: "lobby" | "match";
    gameId: number;
    gameVersionId: string;
    mode?: string;
    instanceId?: string;
    lobbyShard?: number;
  }): string {
    if (payload.kind === "match" && payload.instanceId) {
      return `match:${payload.gameId}:${payload.gameVersionId}:${payload.instanceId}`;
    }
    if (payload.kind === "lobby") {
      const shard = normalizeLobbyShard(payload.lobbyShard);
      return `${lobbyGroupPrefix(payload.gameId, payload.gameVersionId, payload.mode)}${shard}`;
    }
    return `${payload.kind}:${payload.gameId}:${payload.gameVersionId}:${payload.mode || "default"}`;
  }

  private async createRoom(params: {
    roomId: string;
    kind: "lobby" | "match";
    gameId: number;
    gameVersionId: string;
    slug: string;
    mode?: string;
  }): Promise<GameScriptRoom> {
    const script = this.loadScript(params.slug, params.kind);
    if (!script) {
      throw new Error(
        `No server/${params.kind}.js for ${params.slug} (build dist first)`,
      );
    }

    const room = new GameScriptRoom({
      id: params.roomId,
      kind: params.kind,
      gameId: params.gameId,
      gameVersionId: params.gameVersionId,
      slug: params.slug,
      mode: params.mode,
      tickRate: script.tickRate,
      scriptSource: script.source,
      mainApiBase: this.opts.mainApiBase,
      internalSecret: this.opts.internalSecret,
      onEmpty: (id) => {
        const r = this.rooms.get(id);
        if (r) {
          void r.dispose();
          this.rooms.delete(id);
        }
      },
      onEnd: (id) => {
        this.rooms.delete(id);
      },
      onStartMatch:
        params.kind === "lobby"
          ? (lobby, opts) => this.handleStartMatch(lobby, opts)
          : undefined,
    });
    this.rooms.set(params.roomId, room);
    return room;
  }

  private async getOrCreateRoom(payload: {
    gameId: number;
    gameVersionId: string;
    kind: "lobby" | "match";
    mode?: string;
    instanceId?: string;
    lobbyShard?: number;
    slug: string;
  }): Promise<GameScriptRoom> {
    const id = this.roomKey(payload);
    const existing = this.rooms.get(id);
    if (existing?.isDisposed) {
      this.rooms.delete(id);
    } else if (existing?.isStarted) {
      return existing;
    }

    const inFlight = this.roomsCreating.get(id);
    if (inFlight) return inFlight;

    const pending = (async () => {
      const stale = this.rooms.get(id);
      if (stale && !stale.isStarted) {
        this.rooms.delete(id);
        try {
          await stale.dispose("not_started");
        } catch {
          /* ignore */
        }
      }
      const ready = this.rooms.get(id);
      if (ready?.isStarted) return ready;

      const room = await this.createRoom({
        roomId: id,
        kind: payload.kind,
        gameId: payload.gameId,
        gameVersionId: payload.gameVersionId,
        slug: payload.slug,
        mode: payload.mode,
      });
      try {
        await room.start({
          mode: payload.mode,
          instanceId: payload.instanceId,
        });
        return room;
      } catch (err) {
        this.rooms.delete(id);
        try {
          await room.dispose("start_failed");
        } catch {
          /* ignore */
        }
        throw err;
      } finally {
        this.roomsCreating.delete(id);
      }
    })();
    this.roomsCreating.set(id, pending);
    return pending;
  }

  private async handleStartMatch(
    lobby: GameScriptRoom,
    opts: StartMatchOpts,
  ): Promise<void> {
    const instanceId = randomUUID();
    const matchRoomId = this.roomKey({
      kind: "match",
      gameId: lobby.gameId,
      gameVersionId: lobby.gameVersionId,
      instanceId,
    });

    if (this.rooms.has(matchRoomId)) {
      throw new Error("match instance collision");
    }

    const matchRoom = await this.createRoom({
      roomId: matchRoomId,
      kind: "match",
      gameId: lobby.gameId,
      gameVersionId: lobby.gameVersionId,
      slug: lobby.slug,
      mode: lobby.mode,
    });
    try {
      await matchRoom.start({
        mode: lobby.mode,
        players: opts.players,
        teams: opts.teams,
        data: opts.data,
        instanceId,
      });
    } catch (err) {
      this.rooms.delete(matchRoomId);
      try {
        await matchRoom.dispose("start_failed");
      } catch {
        /* ignore */
      }
      throw err;
    }

    setTimeout(() => {
      const r = this.rooms.get(matchRoomId);
      if (!r) return;
      const joined = opts.players.some((id) => r.getPlayer(id));
      if (!joined) {
        void r.dispose();
        this.rooms.delete(matchRoomId);
      }
    }, 60_000);

    for (const playerId of opts.players) {
      const player = lobby.getPlayer(playerId);
      if (!player) continue;
      const ticket = signTicket(
        {
          sub: playerId,
          gameId: lobby.gameId,
          gameVersionId: lobby.gameVersionId,
          slug: lobby.slug,
          kind: "match",
          mode: lobby.mode,
          instanceId,
          username: player.username,
          avatarUrl: player.avatarUrl,
        },
        TICKET_SECRET,
      );
      lobby.sendRaw(playerId, {
        type: "match_starting",
        ticket,
        instanceId,
        matchRuntimeUrl: this.opts.publicUrl,
        teams: opts.teams ?? null,
        data: opts.data ?? null,
        players: opts.players,
      });
    }

    for (const playerId of opts.players) {
      await lobby.transferOut(playerId);
    }

    logBus.publish(
      lobby.id,
      { kind: lobby.kind, gameId: lobby.gameId },
      "info",
      [`match started ${instanceId} players=${opts.players.length}`],
    );
  }

  private async onConnection(
    ws: WebSocket,
    req: IncomingMessage,
  ): Promise<void> {
    try {
      const url = new URL(req.url || "/", this.opts.publicUrl);
      const ticket = url.searchParams.get("ticket") || "";
      const payload = verifyTicket(ticket, TICKET_SECRET);
      if (!payload.slug) {
        throw new Error("ticket missing slug");
      }
      const room = await this.getOrCreateRoom({
        gameId: payload.gameId,
        gameVersionId: payload.gameVersionId,
        kind: payload.kind,
        mode: payload.mode,
        instanceId: payload.instanceId,
        lobbyShard: payload.lobbyShard,
        slug: payload.slug,
      });
      await room.join(payload.sub, payload.username, payload.avatarUrl, ws);
    } catch (err) {
      try {
        ws.close(
          4001,
          err instanceof Error ? err.message.slice(0, 60) : "bad_ticket",
        );
      } catch {
        /* ignore */
      }
    }
  }

  listLobbies(gameId: number, gameVersionId: string, mode?: string) {
    const prefix = lobbyGroupPrefix(gameId, gameVersionId, mode);
    const occupied = new Map<number, number>();
    let total = 0;
    for (const [id, room] of this.rooms) {
      if (room.kind !== "lobby" || !id.startsWith(prefix)) continue;
      const shard = normalizeLobbyShard(id.slice(prefix.length));
      const n = room.playerCount;
      occupied.set(shard, (occupied.get(shard) ?? 0) + n);
      total += n;
    }
    return buildLobbyList(occupied, total);
  }

  get roomCount(): number {
    return this.rooms.size;
  }
}
