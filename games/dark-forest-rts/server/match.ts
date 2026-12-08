type Ctx = {
  sync: { shared: { set(state: Record<string, unknown>): void } };
  players: {
    keys(): string[];
    get(id: string): { id: string; connected: boolean } | null | undefined;
  };
  broadcast(type: string, payload?: unknown): void;
  send(playerId: string, type: string, payload?: unknown): void;
  log(...args: unknown[]): void;
  match: { end(reason?: string): void };
  matchData?: Record<string, unknown> | null;
};

type Slot = {
  slot: number;
  playerId: string;
  color: string;
};

type MoveCmd = {
  type: "move";
  playerId: string;
  unitIds: string[];
  x: number;
  y: number;
};

type StopCmd = {
  type: "stop";
  playerId: string;
  unitIds: string[];
};

type PendingCmd = MoveCmd | StopCmd;

type MatchState = {
  mapId: string;
  slots: Slot[];
  ready: Record<string, boolean>;
  started: boolean;
  ended: boolean;
  tick: number;
  pending: PendingCmd[];
  reports: Record<string, string>;
};

let state: MatchState;

function playerIds(): string[] {
  return state.slots.map((s) => s.playerId);
}

function allReady(): boolean {
  return playerIds().every((id) => state.ready[id]);
}

function pushShared(ctx: Ctx) {
  ctx.sync.shared.set({
    phase: state.ended ? "ended" : state.started ? "playing" : "waiting",
    mapId: state.mapId,
    slots: state.slots,
    tick: state.tick,
    ready: { ...state.ready },
  });
}

function parseUnitIds(payload: unknown): string[] | null {
  if (!payload || typeof payload !== "object") return null;
  const body = payload as Record<string, unknown>;
  const unitIds = body.unitIds;
  if (!Array.isArray(unitIds) || unitIds.length === 0) return null;
  const ids = unitIds.filter((u) => typeof u === "string") as string[];
  return ids.length > 0 ? ids : null;
}

function parseMove(playerId: string, payload: unknown): MoveCmd | null {
  const ids = parseUnitIds(payload);
  if (!ids) return null;
  const body = payload as Record<string, unknown>;
  if (!Number.isInteger(body.x) || !Number.isInteger(body.y)) return null;
  return {
    type: "move",
    playerId,
    unitIds: ids,
    x: body.x as number,
    y: body.y as number,
  };
}

function parseStop(playerId: string, payload: unknown): StopCmd | null {
  const ids = parseUnitIds(payload);
  if (!ids) return null;
  return { type: "stop", playerId, unitIds: ids };
}

function emitTick(ctx: Ctx) {
  if (state.ended || !state.started) return;
  state.tick += 1;
  const cmds = state.pending;
  state.pending = [];
  const packet = { n: state.tick, cmds };
  ctx.broadcast("tick", packet);
  pushShared(ctx);
}

(globalThis as unknown as { hooks: unknown }).hooks = {
  onCreate(ctx: Ctx, options: { data?: Record<string, unknown> }) {
    const data =
      (options && options.data) ||
      (ctx.matchData && typeof ctx.matchData === "object"
        ? ctx.matchData
        : {}) ||
      {};
    const mapId = typeof data.mapId === "string" ? data.mapId : "";
    const slotsRaw = Array.isArray(data.slots) ? data.slots : [];
    const slots: Slot[] = [];
    for (const raw of slotsRaw) {
      if (!raw || typeof raw !== "object") continue;
      const s = raw as Record<string, unknown>;
      if (typeof s.playerId !== "string") continue;
      if (!Number.isInteger(s.slot)) continue;
      if (typeof s.color !== "string") continue;
      slots.push({
        slot: s.slot as number,
        playerId: s.playerId,
        color: s.color,
      });
    }
    state = {
      mapId,
      slots,
      ready: {},
      started: false,
      ended: false,
      tick: 0,
      pending: [],
      reports: {},
    };
    for (const s of slots) state.ready[s.playerId] = false;
    pushShared(ctx);
    ctx.log("dark-forest-rts match created", mapId, slots.length);
  },

  onJoin(ctx: Ctx, player: { id: string }) {
    pushShared(ctx);
    ctx.send(player.id, "match_hello", {
      mapId: state.mapId,
      slots: state.slots,
      tick: state.tick,
    });
  },

  onLeave(ctx: Ctx, player: { id: string }) {
    if (state.ended) return;
    // Prototype: leave does not auto-pause; tick continues without their cmds.
    delete state.ready[player.id];
    pushShared(ctx);
  },

  onMessage(ctx: Ctx, player: { id: string }, type: string, payload: unknown) {
    if (state.ended) return;
    const isSeat = state.slots.some((s) => s.playerId === player.id);
    if (!isSeat) return;

    if (type === "ready") {
      state.ready[player.id] = true;
      pushShared(ctx);
      if (!state.started && allReady()) {
        state.started = true;
        ctx.broadcast("match_start", {
          mapId: state.mapId,
          slots: state.slots,
        });
        pushShared(ctx);
      }
      return;
    }

    if (type === "move") {
      if (!state.started) return;
      const cmd = parseMove(player.id, payload);
      if (!cmd) return;
      state.pending.push(cmd);
      return;
    }

    if (type === "stop") {
      if (!state.started) return;
      const cmd = parseStop(player.id, payload);
      if (!cmd) return;
      state.pending.push(cmd);
      return;
    }

    if (type === "result") {
      if (!payload || typeof payload !== "object") return;
      const body = payload as Record<string, unknown>;
      if (typeof body.fingerprint !== "string") return;
      if (!Number.isInteger(body.tick)) return;
      state.reports[player.id] = `${body.tick}|${body.fingerprint}`;
      const ids = playerIds();
      if (ids.every((id) => state.reports[id])) {
        const first = state.reports[ids[0]];
        const same = ids.every((id) => state.reports[id] === first);
        state.ended = true;
        pushShared(ctx);
        ctx.broadcast("match_result", {
          ok: same,
          fingerprint: first,
        });
        ctx.match.end(same ? "completed" : "desync");
      }
      return;
    }
  },

  onTick(ctx: Ctx) {
    if (state.ended) return;
    if (!state.started) {
      pushShared(ctx);
      return;
    }
    emitTick(ctx);
  },
};
