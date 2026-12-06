import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

type SaveBlob = { data: Record<string, unknown>; version: number };

type GameStore = {
  players: Record<string, SaveBlob>;
  shared: SaveBlob;
};

const memory = new Map<string, GameStore>();

function emptyStore(): GameStore {
  return {
    players: {},
    shared: { data: {}, version: 0 },
  };
}

export class CloudStore {
  constructor(private readonly dataDir: string | null) {
    if (dataDir && !existsSync(dataDir)) {
      mkdirSync(dataDir, { recursive: true });
    }
  }

  private filePath(gameId: number): string | null {
    if (!this.dataDir) return null;
    return path.join(this.dataDir, `game-${gameId}.json`);
  }

  private load(gameId: number): GameStore {
    const key = String(gameId);
    const cached = memory.get(key);
    if (cached) return cached;
    const fp = this.filePath(gameId);
    if (fp && existsSync(fp)) {
      try {
        const parsed = JSON.parse(readFileSync(fp, "utf8")) as GameStore;
        memory.set(key, parsed);
        return parsed;
      } catch {
        /* fall through */
      }
    }
    const store = emptyStore();
    memory.set(key, store);
    return store;
  }

  private persist(gameId: number, store: GameStore): void {
    memory.set(String(gameId), store);
    const fp = this.filePath(gameId);
    if (!fp) return;
    writeFileSync(fp, JSON.stringify(store, null, 2), "utf8");
  }

  getPlayer(gameId: number, playerId: string): Record<string, unknown> {
    return this.load(gameId).players[playerId]?.data ?? {};
  }

  setPlayer(gameId: number, playerId: string, data: Record<string, unknown>): void {
    const store = this.load(gameId);
    const prev = store.players[playerId];
    store.players[playerId] = {
      data,
      version: (prev?.version ?? 0) + 1,
    };
    this.persist(gameId, store);
  }

  getShared(gameId: number): { data: Record<string, unknown>; version: number } {
    const shared = this.load(gameId).shared;
    return { data: shared.data, version: shared.version };
  }

  setShared(
    gameId: number,
    data: Record<string, unknown>,
    expectedVersion?: number,
  ): { ok: true; version: number } | { ok: false; version: number } {
    const store = this.load(gameId);
    if (
      expectedVersion != null &&
      expectedVersion !== store.shared.version
    ) {
      return { ok: false, version: store.shared.version };
    }
    store.shared = {
      data,
      version: store.shared.version + 1,
    };
    this.persist(gameId, store);
    return { ok: true, version: store.shared.version };
  }
}
