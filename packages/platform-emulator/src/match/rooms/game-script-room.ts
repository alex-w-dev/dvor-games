import { WebSocket } from 'ws';
import {
  DEFAULT_TICK_RATE,
  HARD_OVERRUNS_TO_KILL,
  HEAP_CAP_MB,
  MAX_CLIENT_MSGS_PER_SEC,
  MAX_LOBBY_PLAYERS,
  MAX_MATCH_DURATION_MS,
  MAX_MATCH_PLAYERS,
  MAX_STATE_BYTES,
  MAX_WS_MESSAGE_BYTES,
  RECONNECT_GRACE_MS,
} from '../constants';
import { logBus } from '../log-bus';
import { ScriptRunner, type ScriptBridge } from '../sandbox/script-runner';
import { SyncChannelStore } from '../sandbox/sync-channels';

export type RoomKind = 'lobby' | 'match';

export type RoomPlayer = {
  id: string;
  username?: string;
  avatarUrl?: string;
  connected: boolean;
  ws: WebSocket | null;
  reservedUntil: number | null;
  msgWindow: { count: number; start: number };
};

export type PlatformTeam = {
  id: string;
  name?: string;
  playerIds: string[];
};

export type RosterSlot = {
  playerId: string;
  teamId?: string;
  slot?: number;
};

export type StartMatchOpts = {
  players: string[];
  teams?: PlatformTeam[];
  data?: Record<string, unknown>;
};

export type MatchCreateOptions = {
  mode?: string;
  players?: string[];
  teams?: PlatformTeam[];
  data?: Record<string, unknown>;
  instanceId?: string;
};

export type RoomOptions = {
  id: string;
  kind: RoomKind;
  gameId: number;
  gameVersionId: string;
  slug?: string;
  mode?: string;
  tickRate?: number;
  scriptSource: string;
  mainApiBase: string;
  internalSecret: string;
  onEmpty: (roomId: string) => void;
  onEnd?: (roomId: string, reason: string) => void;
  onStartMatch?: (
    lobby: GameScriptRoom,
    opts: StartMatchOpts,
  ) => void | Promise<void>;
};

export class GameScriptRoom {
  readonly id: string;
  readonly kind: RoomKind;
  readonly gameId: number;
  readonly gameVersionId: string;
  readonly slug: string;
  readonly mode: string | undefined;
  readonly tickRate: number;
  private readonly players = new Map<string, RoomPlayer>();
  private readonly runner: ScriptRunner;
  private readonly sync = new SyncChannelStore();
  private frozenTeams: PlatformTeam[] | undefined;
  private frozenData: Record<string, unknown> | undefined;
  private readonly roster = new Map<string, RosterSlot>();
  private startMatchBusy = false;
  private tickTimer: NodeJS.Timeout | null = null;
  private hardOverruns = 0;
  private createdAt = Date.now();
  private disposed = false;
  private started = false;
  private tickMsAvg = 0;
  private cpuMsAvg = 0;

  constructor(private readonly opts: RoomOptions) {
    this.id = opts.id;
    this.kind = opts.kind;
    this.gameId = opts.gameId;
    this.gameVersionId = opts.gameVersionId;
    this.slug = opts.slug || '';
    this.mode = opts.mode;
    this.tickRate = Math.min(
      30,
      Math.max(5, opts.tickRate ?? DEFAULT_TICK_RATE),
    );
    this.runner = new ScriptRunner(opts.scriptSource);
    this.runner.setBridge(this.buildBridge());
  }

  get isDisposed() {
    return this.disposed;
  }

  /** False until start() finishes onCreate — half-failed rooms must not be reused. */
  get isStarted() {
    return this.started && !this.disposed;
  }

  getPlayer(playerId: string): RoomPlayer | undefined {
    return this.players.get(playerId);
  }

  get playerCount(): number {
    return this.players.size;
  }

  get connectionCount(): number {
    let n = 0;
    for (const p of this.players.values()) {
      if (p.connected && p.ws && p.ws.readyState === WebSocket.OPEN) n += 1;
    }
    return n;
  }

  get tickMs(): number {
    return Math.round(this.tickMsAvg * 10) / 10;
  }

  get cpuMs(): number {
    return Math.round(this.cpuMsAvg * 10) / 10;
  }

  /** Sum of serialized sync channels (shared + groups). */
  get stateUsedBytes(): number {
    return this.sync.totalBytes();
  }

  get stateCapBytes(): number {
    return MAX_STATE_BYTES;
  }

  get heapUsedBytes(): number {
    return this.runner.heapUsedBytes();
  }

  get heapCapBytes(): number {
    return HEAP_CAP_MB * 1024 * 1024;
  }

  async start(createOptions: MatchCreateOptions = {}) {
    if (this.kind === 'match') {
      this.frozenTeams = createOptions.teams;
      this.frozenData =
        createOptions.data && typeof createOptions.data === 'object'
          ? createOptions.data
          : undefined;
    }
    this.runner.setBridge(this.buildBridge());
    await this.runner.init();
    await this.runner.call('onCreate', [null, createOptions]);
    this.pushSync();
    const interval = Math.floor(1000 / this.tickRate);
    this.tickTimer = setInterval(() => {
      void this.tick(interval / 1000);
    }, interval);
    this.started = true;
  }

  private buildBridge(): ScriptBridge {
    const self = this;
    const j = (v: unknown) => JSON.stringify(v ?? null);
    return {
      send(playerId, type, payloadJson) {
        const p = self.players.get(playerId);
        if (p?.ws && p.ws.readyState === WebSocket.OPEN) {
          let payload: unknown = null;
          try {
            payload = JSON.parse(payloadJson);
          } catch {
            payload = null;
          }
          p.ws.send(JSON.stringify({ type: 'message', name: type, payload }));
        }
      },
      broadcast(type, payloadJson) {
        let payload: unknown = null;
        try {
          payload = JSON.parse(payloadJson);
        } catch {
          payload = null;
        }
        self.broadcast({ type: 'message', name: type, payload });
      },
      log(argsJson) {
        let args: unknown[] = [];
        try {
          const parsed = JSON.parse(argsJson) as unknown;
          args = Array.isArray(parsed) ? parsed : [parsed];
        } catch {
          args = [argsJson];
        }
        logBus.publish(
          self.id,
          { kind: self.kind, gameId: self.gameId },
          'info',
          args,
        );
      },
      playersGet(id) {
        const p = self.players.get(id);
        if (!p) return 'null';
        return j({
          id: p.id,
          username: p.username,
          avatarUrl: p.avatarUrl,
          connected: p.connected,
        });
      },
      playersKeys() {
        return j([...self.players.keys()]);
      },
      playersValues() {
        return j(
          [...self.players.values()].map((p) => ({
            id: p.id,
            username: p.username,
            avatarUrl: p.avatarUrl,
            connected: p.connected,
          })),
        );
      },
      rosterList() {
        return j(self.rosterList());
      },
      rosterGet(playerId) {
        const slot = self.roster.get(playerId);
        return slot ? j(slot) : 'null';
      },
      rosterSet(playerId, optsJson) {
        let opts: { teamId?: string; slot?: number } | undefined;
        try {
          opts = JSON.parse(optsJson) as typeof opts;
        } catch {
          opts = undefined;
        }
        if (self.kind !== 'lobby') return false;
        if (!self.players.has(playerId)) return false;
        return self.assignRoster(playerId, opts);
      },
      rosterClear(playerId) {
        if (self.kind !== 'lobby') return false;
        return self.clearRoster(playerId);
      },
      syncSharedSet(json) {
        try {
          self.sync.setShared(JSON.parse(json));
        } catch {
          self.sync.setShared({});
        }
      },
      syncGroupSet(groupId, json) {
        try {
          self.sync.setGroup(groupId, JSON.parse(json));
        } catch {
          self.sync.setGroup(groupId, {});
        }
      },
      syncGroupAdd(groupId, playerId) {
        self.sync.addMember(groupId, playerId);
      },
      syncGroupRemove(groupId, playerId) {
        self.sync.removeMember(groupId, playerId);
      },
      matchStart(optsJson) {
        let opts: StartMatchOpts = { players: [] };
        try {
          opts = JSON.parse(optsJson) as StartMatchOpts;
        } catch {
          opts = { players: [] };
        }
        void self.requestStartMatch(opts);
      },
      matchEnd(reason) {
        self.end(reason || 'ended');
      },
      async playerGetData(playerId) {
        const res = await fetch(
          `${self.opts.mainApiBase}/internal/runtime/games/${self.gameId}/saves/${encodeURIComponent(playerId)}`,
          {
            headers: {
              'x-match-runtime-secret': self.opts.internalSecret,
            },
          },
        );
        if (!res.ok) return '{}';
        const body = (await res.json()) as { data?: Record<string, unknown> };
        return j(body.data ?? {});
      },
      async playerSetData(playerId, dataJson) {
        let data: Record<string, unknown> = {};
        try {
          data = JSON.parse(dataJson) as Record<string, unknown>;
        } catch {
          data = {};
        }
        await fetch(
          `${self.opts.mainApiBase}/internal/runtime/games/${self.gameId}/saves/${encodeURIComponent(playerId)}`,
          {
            method: 'PUT',
            headers: {
              'content-type': 'application/json',
              'x-match-runtime-secret': self.opts.internalSecret,
            },
            body: JSON.stringify({ data }),
          },
        );
      },
      async gameGetData() {
        const res = await fetch(
          `${self.opts.mainApiBase}/internal/runtime/games/${self.gameId}/shared`,
          {
            headers: {
              'x-match-runtime-secret': self.opts.internalSecret,
            },
          },
        );
        if (!res.ok) return '{}';
        const body = (await res.json()) as { data?: Record<string, unknown> };
        return j(body.data ?? {});
      },
      async gameSetData(dataJson) {
        let data: Record<string, unknown> = {};
        try {
          data = JSON.parse(dataJson) as Record<string, unknown>;
        } catch {
          data = {};
        }
        const base = `${self.opts.mainApiBase}/internal/runtime/games/${self.gameId}/shared`;
        const headers = {
          'content-type': 'application/json',
          'x-match-runtime-secret': self.opts.internalSecret,
        };
        for (let attempt = 0; attempt < 3; attempt++) {
          const curRes = await fetch(base, { headers });
          let version = 0;
          if (curRes.ok) {
            const cur = (await curRes.json()) as { version?: number };
            version = cur.version ?? 0;
          }
          const putRes = await fetch(base, {
            method: 'PUT',
            headers,
            body: JSON.stringify({ data, expectedVersion: version }),
          });
          if (putRes.ok) return;
          if (putRes.status !== 409) {
            throw new Error(`shared setData failed: HTTP ${putRes.status}`);
          }
        }
        throw new Error('shared setData: version conflict after retries');
      },
      getTeamsJson() {
        return j(self.frozenTeams ?? null);
      },
      getMatchDataJson() {
        return j(self.frozenData ?? null);
      },
      getRoomMetaJson() {
        return j({
          id: self.id,
          kind: self.kind,
          gameId: self.gameId,
          gameVersionId: self.gameVersionId,
          tickRate: self.tickRate,
        });
      },
    };
  }

  private rosterList(): RosterSlot[] {
    return [...this.roster.values()].sort((a, b) => {
      const ta = a.teamId || '';
      const tb = b.teamId || '';
      if (ta !== tb) return ta.localeCompare(tb);
      return (a.slot ?? 0) - (b.slot ?? 0);
    });
  }

  private pushRoster() {
    if (this.kind !== 'lobby') return;
    this.broadcast({ type: 'roster', slots: this.rosterList() });
  }

  private assignRoster(
    playerId: string,
    opts?: { teamId?: string; slot?: number },
  ): boolean {
    const teamId =
      opts && typeof opts.teamId === 'string' && opts.teamId
        ? opts.teamId.slice(0, 64)
        : undefined;
    let slot =
      opts && typeof opts.slot === 'number' && Number.isFinite(opts.slot)
        ? Math.floor(opts.slot)
        : undefined;
    if (slot !== undefined && (slot < 0 || slot > 256)) slot = undefined;

    if (teamId !== undefined && slot !== undefined) {
      for (const [pid, entry] of this.roster) {
        if (
          pid !== playerId &&
          entry.teamId === teamId &&
          entry.slot === slot
        ) {
          return false;
        }
      }
    }

    this.roster.set(playerId, { playerId, teamId, slot });
    this.pushRoster();
    return true;
  }

  private clearRoster(playerId: string): boolean {
    if (!this.roster.has(playerId)) return false;
    this.roster.delete(playerId);
    this.pushRoster();
    return true;
  }

  private async requestStartMatch(opts: StartMatchOpts) {
    if (this.kind !== 'lobby') {
      logBus.publish(
        this.id,
        { kind: this.kind, gameId: this.gameId },
        'warn',
        ['ctx.match.start is only available in lobby'],
      );
      return;
    }
    if (this.startMatchBusy) return;
    if (!this.opts.onStartMatch) {
      logBus.publish(
        this.id,
        { kind: this.kind, gameId: this.gameId },
        'error',
        ['ctx.match.start: runtime handler missing'],
      );
      return;
    }

    const rawPlayers = Array.isArray(opts?.players) ? opts.players : [];
    const players = [
      ...new Set(
        rawPlayers.filter((id): id is string => typeof id === 'string' && !!id),
      ),
    ];
    if (players.length === 0) {
      logBus.publish(
        this.id,
        { kind: this.kind, gameId: this.gameId },
        'warn',
        ['ctx.match.start: empty players'],
      );
      return;
    }
    if (players.length > MAX_MATCH_PLAYERS) {
      logBus.publish(
        this.id,
        { kind: this.kind, gameId: this.gameId },
        'warn',
        [`ctx.match.start: max ${MAX_MATCH_PLAYERS} players`],
      );
      return;
    }
    for (const id of players) {
      if (!this.players.has(id)) {
        logBus.publish(
          this.id,
          { kind: this.kind, gameId: this.gameId },
          'warn',
          [`ctx.match.start: player not in lobby ${id}`],
        );
        return;
      }
    }

    let teams: PlatformTeam[] | undefined;
    if (Array.isArray(opts.teams)) {
      teams = opts.teams
        .filter((t) => t && typeof t === 'object' && typeof t.id === 'string')
        .map((t) => ({
          id: t.id,
          name: typeof t.name === 'string' ? t.name : undefined,
          playerIds: Array.isArray(t.playerIds)
            ? t.playerIds.filter((id): id is string => typeof id === 'string')
            : [],
        }));
    }
    const data =
      opts.data && typeof opts.data === 'object' && !Array.isArray(opts.data)
        ? (opts.data as Record<string, unknown>)
        : undefined;
    if (data) {
      const serialized = JSON.stringify(data);
      if (Buffer.byteLength(serialized, 'utf8') > MAX_STATE_BYTES) {
        logBus.publish(
          this.id,
          { kind: this.kind, gameId: this.gameId },
          'warn',
          ['ctx.match.start: data too large'],
        );
        return;
      }
    }

    this.startMatchBusy = true;
    try {
      await this.opts.onStartMatch(this, { players, teams, data });
    } catch (err) {
      logBus.publish(
        this.id,
        { kind: this.kind, gameId: this.gameId },
        'error',
        [
          'ctx.match.start failed',
          err instanceof Error ? err.message : String(err),
        ],
      );
    } finally {
      this.startMatchBusy = false;
    }
  }

  async transferOut(playerId: string) {
    const player = this.players.get(playerId);
    if (!player) return;
    this.roster.delete(playerId);
    this.sync.removePlayerFromAll(playerId);
    player.connected = false;
    player.ws = null;
    player.reservedUntil = null;
    this.players.delete(playerId);
    try {
      await this.runner.call('onLeave', [
        null,
        {
          id: player.id,
          username: player.username,
          avatarUrl: player.avatarUrl,
          connected: false,
        },
      ]);
    } catch {
      /* ignore */
    }
    this.pushRoster();
    this.pushSync();
    if (this.players.size === 0) {
      this.opts.onEmpty(this.id);
    }
  }

  sendRaw(playerId: string, msg: unknown) {
    const p = this.players.get(playerId);
    if (p?.ws && p.ws.readyState === WebSocket.OPEN) {
      p.ws.send(JSON.stringify(msg));
    }
  }

  private broadcast(msg: unknown) {
    const raw = JSON.stringify(msg);
    for (const p of this.players.values()) {
      if (p.connected && p.ws && p.ws.readyState === WebSocket.OPEN) {
        p.ws.send(raw);
      }
    }
  }

  private pushSync() {
    const budget = this.sync.checkBudget();
    if (budget !== 'ok') {
      this.abort(budget);
      return;
    }
    this.broadcast({
      type: 'state',
      channel: 'shared',
      state: this.sync.shared,
    });
    for (const [groupId, g] of this.sync.groups) {
      const raw = JSON.stringify({
        type: 'state',
        channel: 'group',
        groupId,
        state: g.state,
      });
      for (const playerId of g.members) {
        const p = this.players.get(playerId);
        if (p?.connected && p.ws && p.ws.readyState === WebSocket.OPEN) {
          p.ws.send(raw);
        }
      }
    }
  }

  private maxPlayers() {
    return this.kind === 'lobby' ? MAX_LOBBY_PLAYERS : MAX_MATCH_PLAYERS;
  }

  async join(
    playerId: string,
    username: string | undefined,
    avatarUrl: string | undefined,
    ws: WebSocket,
  ) {
    if (this.disposed) {
      ws.close(4000, 'room_gone');
      return;
    }
    let player = this.players.get(playerId);
    if (player?.reservedUntil && player.reservedUntil > Date.now()) {
      player.ws = ws;
      player.connected = true;
      player.reservedUntil = null;
      this.wireSocket(player);
      this.broadcast({ type: 'phase', phase: this.kind });
      this.pushSyncTo(ws, playerId);
      return;
    }

    if (!player && this.players.size >= this.maxPlayers()) {
      ws.close(4003, 'room_full');
      return;
    }

    if (!player) {
      player = {
        id: playerId,
        username,
        avatarUrl,
        connected: true,
        ws,
        reservedUntil: null,
        msgWindow: { count: 0, start: Date.now() },
      };
      this.players.set(playerId, player);
      this.wireSocket(player);
      await this.runner.call('onJoin', [
        null,
        { id: playerId, username, avatarUrl, connected: true },
      ]);
      this.pushSync();
    } else {
      player.ws = ws;
      player.connected = true;
      player.username = username ?? player.username;
      player.avatarUrl = avatarUrl ?? player.avatarUrl;
      this.wireSocket(player);
    }

    ws.send(JSON.stringify({ type: 'phase', phase: this.kind }));
    if (this.kind === 'match') {
      ws.send(
        JSON.stringify({
          type: 'match_meta',
          teams: this.frozenTeams ?? null,
          data: this.frozenData ?? null,
        }),
      );
    }
    if (this.kind === 'lobby') {
      ws.send(JSON.stringify({ type: 'roster', slots: this.rosterList() }));
    }
    this.pushSyncTo(ws, playerId);
  }

  private pushSyncTo(ws: WebSocket, playerId: string) {
    const budget = this.sync.checkBudget();
    if (budget !== 'ok') {
      this.abort(budget);
      return;
    }
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'state',
          channel: 'shared',
          state: this.sync.shared,
        }),
      );
      for (const [groupId, g] of this.sync.groups) {
        if (!g.members.has(playerId)) continue;
        ws.send(
          JSON.stringify({
            type: 'state',
            channel: 'group',
            groupId,
            state: g.state,
          }),
        );
      }
    }
  }

  private wireSocket(player: RoomPlayer) {
    const ws = player.ws;
    if (!ws) return;
    ws.on('message', (data) => {
      void this.onSocketMessage(player, data);
    });
    ws.on('close', () => {
      this.onDisconnect(player.id);
    });
  }

  private async onSocketMessage(
    player: RoomPlayer,
    data: Buffer | ArrayBuffer | Buffer[] | string,
  ) {
    if (!player.connected) return;
    const raw =
      typeof data === 'string'
        ? data
        : Buffer.isBuffer(data)
          ? data.toString('utf8')
          : Buffer.from(data as ArrayBuffer).toString('utf8');
    if (Buffer.byteLength(raw, 'utf8') > MAX_WS_MESSAGE_BYTES) return;

    const now = Date.now();
    if (now - player.msgWindow.start > 1000) {
      player.msgWindow = { count: 0, start: now };
    }
    player.msgWindow.count += 1;
    if (player.msgWindow.count > MAX_CLIENT_MSGS_PER_SEC) return;

    let msg: {
      type?: string;
      name?: string;
      payload?: unknown;
      teamId?: string;
      slot?: number;
    };
    try {
      msg = JSON.parse(raw) as typeof msg;
    } catch {
      return;
    }

    if (this.kind === 'lobby' && msg.type === 'roster_join') {
      const ok = this.assignRoster(player.id, {
        teamId: msg.teamId,
        slot: msg.slot,
      });
      if (player.ws && player.ws.readyState === WebSocket.OPEN) {
        player.ws.send(
          JSON.stringify({
            type: 'roster_ack',
            ok,
            action: 'join',
            slots: this.rosterList(),
          }),
        );
      }
      return;
    }
    if (this.kind === 'lobby' && msg.type === 'roster_leave') {
      const ok = this.clearRoster(player.id);
      if (player.ws && player.ws.readyState === WebSocket.OPEN) {
        player.ws.send(
          JSON.stringify({
            type: 'roster_ack',
            ok,
            action: 'leave',
            slots: this.rosterList(),
          }),
        );
      }
      return;
    }

    if (msg.type !== 'message' || !msg.name) return;
    try {
      await this.runner.call('onMessage', [
        null,
        {
          id: player.id,
          username: player.username,
          avatarUrl: player.avatarUrl,
          connected: player.connected,
        },
        msg.name,
        msg.payload,
      ]);
      this.pushSync();
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: string }).code)
          : '';
      if (code === 'heap_oom' || /heap_oom/i.test(String(err))) {
        this.abort('heap_oom');
        return;
      }
      logBus.publish(
        this.id,
        { kind: this.kind, gameId: this.gameId },
        'error',
        [err instanceof Error ? err.message : String(err)],
      );
      this.abort('script_error');
    }
  }

  onDisconnect(playerId: string) {
    const player = this.players.get(playerId);
    if (!player) return;
    player.connected = false;
    player.ws = null;
    player.reservedUntil = Date.now() + RECONNECT_GRACE_MS;
    setTimeout(() => {
      const p = this.players.get(playerId);
      if (!p || p.connected) return;
      if (p.reservedUntil && p.reservedUntil <= Date.now()) {
        void this.leave(playerId);
      }
    }, RECONNECT_GRACE_MS + 50);
  }

  private async leave(playerId: string) {
    const player = this.players.get(playerId);
    if (!player) return;
    const hadRoster = this.roster.delete(playerId);
    this.sync.removePlayerFromAll(playerId);
    this.players.delete(playerId);
    try {
      await this.runner.call('onLeave', [
        null,
        {
          id: player.id,
          username: player.username,
          avatarUrl: player.avatarUrl,
          connected: false,
        },
      ]);
    } catch {
      /* ignore */
    }
    if (hadRoster) this.pushRoster();
    this.pushSync();
    if (this.players.size === 0) {
      this.opts.onEmpty(this.id);
    }
  }

  private async tick(dt: number) {
    if (this.disposed) return;
    if (
      this.kind === 'match' &&
      Date.now() - this.createdAt > MAX_MATCH_DURATION_MS
    ) {
      this.end('duration_cap');
      return;
    }
    try {
      const result = await this.runner.call('onTick', [null, dt]);
      if (result && 'hardOverrun' in result) {
        this.tickMsAvg =
          this.tickMsAvg === 0
            ? result.durationMs
            : this.tickMsAvg * 0.8 + result.durationMs * 0.2;
        this.cpuMsAvg =
          this.cpuMsAvg === 0
            ? result.cpuMs
            : this.cpuMsAvg * 0.8 + result.cpuMs * 0.2;
        if (result.softOverrun) {
          logBus.publish(
            this.id,
            { kind: this.kind, gameId: this.gameId },
            'warn',
            [`onTick soft overrun ${result.durationMs}ms`],
          );
        }
        if (result.hardOverrun) {
          this.hardOverruns += 1;
          if (this.hardOverruns >= HARD_OVERRUNS_TO_KILL) {
            this.abort('tick_budget');
            return;
          }
        } else {
          this.hardOverruns = 0;
        }
      }
      this.pushSync();
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: string }).code)
          : '';
      if (code === 'heap_oom' || /heap_oom/i.test(String(err))) {
        this.abort('heap_oom');
        return;
      }
      if (
        code === 'tick_budget' ||
        /tick_budget|timeout|timed\s*out/i.test(String(err))
      ) {
        this.abort('tick_budget');
        return;
      }
      logBus.publish(
        this.id,
        { kind: this.kind, gameId: this.gameId },
        'error',
        [err instanceof Error ? err.message : String(err)],
      );
      this.abort('script_error');
    }
  }

  end(reason: string) {
    try {
      this.broadcast({ type: 'ended', reason });
    } catch {
      /* ignore */
    }
    void this.dispose(reason);
  }

  abort(reason: string) {
    try {
      this.broadcast({ type: 'ended', reason, abort: true });
    } catch {
      /* ignore */
    }
    void this.dispose(reason);
  }

  async dispose(reason = 'disposed') {
    if (this.disposed) return;
    this.disposed = true;
    this.opts.onEnd?.(this.id, reason);
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
    try {
      await this.runner.call('onDispose', [null]);
    } catch {
      /* ignore */
    }
    this.runner.dispose();
    for (const p of this.players.values()) {
      try {
        p.ws?.close();
      } catch {
        /* ignore */
      }
    }
    this.players.clear();
  }
}
