import {
  HARD_TICK_BUDGET_MS,
  HEAP_CAP_MB,
  SOFT_TICK_BUDGET_MS,
} from '../constants';

export type ScriptHooks = {
  onCreate?: (ctx: unknown, options: unknown) => unknown;
  onJoin?: (ctx: unknown, player: unknown) => unknown;
  onLeave?: (ctx: unknown, player: unknown) => unknown;
  onMessage?: (
    ctx: unknown,
    player: unknown,
    type: string,
    payload: unknown,
  ) => unknown;
  onTick?: (ctx: unknown, dt: number) => unknown;
  onDispose?: (ctx: unknown) => unknown;
};

export type TickResult = {
  softOverrun: boolean;
  hardOverrun: boolean;
  durationMs: number;
  cpuMs: number;
};

/** JSON-string bridge — same surface for isolate and host fallback. */
export type ScriptBridge = {
  send(playerId: string, type: string, payloadJson: string): void;
  broadcast(type: string, payloadJson: string): void;
  log(argsJson: string): void;
  playersGet(id: string): string;
  playersKeys(): string;
  playersValues(): string;
  rosterList(): string;
  rosterGet(playerId: string): string;
  rosterSet(playerId: string, optsJson: string): boolean;
  rosterClear(playerId: string): boolean;
  syncSharedSet(json: string): void;
  syncGroupSet(groupId: string, json: string): void;
  syncGroupAdd(groupId: string, playerId: string): void;
  syncGroupRemove(groupId: string, playerId: string): void;
  matchStart(optsJson: string): void;
  matchEnd(reason: string): void;
  playerGetData(playerId: string): Promise<string>;
  playerSetData(playerId: string, dataJson: string): Promise<void>;
  gameGetData(): Promise<string>;
  gameSetData(dataJson: string): Promise<void>;
  getTeamsJson(): string;
  getMatchDataJson(): string;
  getRoomMetaJson(): string;
};

type Ivm = typeof import('isolated-vm');

let ivm: Ivm | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  ivm = require('isolated-vm') as Ivm;
} catch {
  ivm = null;
}

/* v8 ignore start -- isolate bootstrap only */
const CTX_BOOTSTRAP = `
(function () {
  function parse(s) {
    if (s == null || s === '') return null;
    try { return JSON.parse(s); } catch (e) { return null; }
  }
  function str(v) {
    if (v === undefined) return 'null';
    try { return JSON.stringify(v); } catch (e) { return 'null'; }
  }
  function makeGroup(id) {
    return {
      set: function (obj) {
        __b_syncGroupSet.applySync(undefined, [String(id), str(obj)], { arguments: { copy: true } });
      },
      add: function (playerId) {
        __b_syncGroupAdd.applySync(undefined, [String(id), String(playerId)], { arguments: { copy: true } });
      },
      remove: function (playerId) {
        __b_syncGroupRemove.applySync(undefined, [String(id), String(playerId)], { arguments: { copy: true } });
      }
    };
  }
  globalThis.__makeCtx = function () {
    var meta = parse(__b_roomMeta.applySync(undefined, [], { arguments: { copy: true } })) || {};
    return {
      players: {
        get: function (id) {
          return parse(__b_playersGet.applySync(undefined, [String(id)], { arguments: { copy: true } }));
        },
        keys: function () {
          return parse(__b_playersKeys.applySync(undefined, [], { arguments: { copy: true } })) || [];
        },
        values: function () {
          return parse(__b_playersValues.applySync(undefined, [], { arguments: { copy: true } })) || [];
        }
      },
      broadcast: function (type, payload) {
        __b_broadcast.applySync(undefined, [String(type), str(payload)], { arguments: { copy: true } });
      },
      send: function (playerId, type, payload) {
        __b_send.applySync(undefined, [String(playerId), String(type), str(payload)], { arguments: { copy: true } });
      },
      log: function () {
        var args = [];
        for (var i = 0; i < arguments.length; i++) args.push(arguments[i]);
        __b_log.applySync(undefined, [str(args)], { arguments: { copy: true } });
      },
      sync: {
        shared: {
          set: function (obj) {
            __b_syncSharedSet.applySync(undefined, [str(obj)], { arguments: { copy: true } });
          }
        },
        group: function (id) { return makeGroup(id); }
      },
      player: {
        getData: function (playerId) {
          return __b_playerGetData.apply(undefined, [String(playerId)], {
            arguments: { copy: true },
            result: { promise: true }
          }).then(function (s) { return parse(s) || {}; });
        },
        setData: function (playerId, data) {
          return __b_playerSetData.apply(undefined, [String(playerId), str(data)], {
            arguments: { copy: true },
            result: { promise: true }
          });
        }
      },
      game: {
        getData: function () {
          return __b_gameGetData.apply(undefined, [], {
            arguments: { copy: true },
            result: { promise: true }
          }).then(function (s) { return parse(s) || {}; });
        },
        setData: function (data) {
          return __b_gameSetData.apply(undefined, [str(data)], {
            arguments: { copy: true },
            result: { promise: true }
          });
        }
      },
      match: {
        start: function (opts) {
          __b_matchStart.applySync(undefined, [str(opts || {})], { arguments: { copy: true } });
        },
        end: function (reason) {
          __b_matchEnd.applySync(undefined, [reason == null ? 'ended' : String(reason)], { arguments: { copy: true } });
        }
      },
      get teams() {
        return parse(__b_teams.applySync(undefined, [], { arguments: { copy: true } }));
      },
      get matchData() {
        return parse(__b_matchData.applySync(undefined, [], { arguments: { copy: true } }));
      },
      roster: {
        list: function () {
          return parse(__b_rosterList.applySync(undefined, [], { arguments: { copy: true } })) || [];
        },
        get: function (playerId) {
          return parse(__b_rosterGet.applySync(undefined, [String(playerId)], { arguments: { copy: true } }));
        },
        set: function (playerId, opts) {
          return !!__b_rosterSet.applySync(undefined, [String(playerId), str(opts || {})], { arguments: { copy: true } });
        },
        clear: function (playerId) {
          return !!__b_rosterClear.applySync(undefined, [String(playerId)], { arguments: { copy: true } });
        }
      },
      room: meta
    };
  };
  // Build ctx inside the isolate — passing a Reference across apply() yields {}.
  globalThis.__callHook = function (name, extra) {
    var hook = globalThis.hooks && globalThis.hooks[name];
    if (typeof hook !== 'function') return;
    var ctx = globalThis.__makeCtx();
    var args = [ctx];
    if (Array.isArray(extra)) {
      for (var i = 0; i < extra.length; i++) args.push(extra[i]);
    }
    return hook.apply(undefined, args);
  };
})();
`;
/* v8 ignore stop */

function buildHostCtx(bridge: ScriptBridge): Record<string, unknown> {
  const parse = (s: string) => {
    try {
      return JSON.parse(s) as unknown;
    } catch {
      return null;
    }
  };
  const str = (v: unknown) => {
    try {
      return JSON.stringify(v ?? null);
    } catch {
      return 'null';
    }
  };
  const meta = (parse(bridge.getRoomMetaJson()) || {}) as Record<
    string,
    unknown
  >;
  return {
    players: {
      get: (id: string) => parse(bridge.playersGet(String(id))),
      keys: () => (parse(bridge.playersKeys()) as string[]) || [],
      values: () => (parse(bridge.playersValues()) as unknown[]) || [],
    },
    broadcast: (type: string, payload?: unknown) => {
      bridge.broadcast(String(type), str(payload));
    },
    send: (playerId: string, type: string, payload?: unknown) => {
      bridge.send(String(playerId), String(type), str(payload));
    },
    log: (...args: unknown[]) => {
      bridge.log(str(args));
    },
    sync: {
      shared: {
        set: (obj: unknown) => {
          bridge.syncSharedSet(str(obj));
        },
      },
      group: (id: string) => ({
        set: (obj: unknown) => {
          bridge.syncGroupSet(String(id), str(obj));
        },
        add: (playerId: string) => {
          bridge.syncGroupAdd(String(id), String(playerId));
        },
        remove: (playerId: string) => {
          bridge.syncGroupRemove(String(id), String(playerId));
        },
      }),
    },
    player: {
      getData: async (playerId: string) =>
        (parse(await bridge.playerGetData(String(playerId))) as Record<
          string,
          unknown
        >) || {},
      setData: async (playerId: string, data: unknown) => {
        await bridge.playerSetData(String(playerId), str(data));
      },
    },
    game: {
      getData: async () =>
        (parse(await bridge.gameGetData()) as Record<string, unknown>) || {},
      setData: async (data: unknown) => {
        await bridge.gameSetData(str(data));
      },
    },
    match: {
      start: (opts: unknown) => {
        bridge.matchStart(str(opts || {}));
      },
      end: (reason?: string) => {
        bridge.matchEnd(reason == null ? 'ended' : String(reason));
      },
    },
    get teams() {
      return parse(bridge.getTeamsJson());
    },
    get matchData() {
      return parse(bridge.getMatchDataJson());
    },
    roster: {
      list: () => (parse(bridge.rosterList()) as unknown[]) || [],
      get: (playerId: string) => parse(bridge.rosterGet(String(playerId))),
      set: (playerId: string, opts?: unknown) =>
        bridge.rosterSet(String(playerId), str(opts || {})),
      clear: (playerId: string) => bridge.rosterClear(String(playerId)),
    },
    room: meta,
  };
}

/**
 * Loads UGC hooks inside isolated-vm (64 MB) when available.
 * Host Function fallback only if MATCH_REQUIRE_ISOLATED_VM=false (local tests).
 */
export class ScriptRunner {
  private bridge: ScriptBridge | null = null;
  private isolate: InstanceType<Ivm['Isolate']> | null = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private ivmContext: any = null;
  private hostHooks: ScriptHooks | null = null;
  private mode: 'isolate' | 'host' | null = null;
  /** Host fallback baselines (no isolate). Tracked apart so V8 GC can't mask ArrayBuffers. */
  private hostHeapBaselineHeapUsed = 0;
  private hostHeapBaselineArrayBuffers = 0;
  /** Last positive host deltas — kept across baseline ratchets after crash debris GC. */
  private hostHeapAttributedHeapUsed = 0;
  private hostHeapAttributedArrayBuffers = 0;

  constructor(private readonly source: string) {}

  setBridge(bridge: ScriptBridge) {
    this.bridge = bridge;
  }

  async init(): Promise<void> {
    if (!this.bridge) {
      throw new Error('ScriptRunner.setBridge required before init');
    }

    // Read after main.ts dotenv.config — module scope runs before env load.
    const requireIsolate = process.env.MATCH_REQUIRE_ISOLATED_VM !== 'false';

    if (ivm) {
      try {
        await this.initIsolate(ivm, this.bridge);
        this.mode = 'isolate';
        return;
      } catch (err) {
        this.dispose();
        if (requireIsolate) {
          throw err instanceof Error
            ? err
            : new Error(`isolate init failed: ${String(err)}`);
        }
      }
    } else if (requireIsolate) {
      throw new Error(
        'isolated-vm is required (set MATCH_REQUIRE_ISOLATED_VM=false only for local dev)',
      );
    }

    this.initHost();
    this.mode = 'host';
  }

  /* v8 ignore start -- isolate path needs native isolated-vm */
  private async initIsolate(mod: Ivm, bridge: ScriptBridge) {
    this.isolate = new mod.Isolate({ memoryLimit: HEAP_CAP_MB });
    this.ivmContext = await this.isolate.createContext();
    const jail = this.ivmContext.global;
    await jail.set('global', jail.derefInto());

    const ref = (fn: (...args: never[]) => unknown) =>
      new mod.Reference(fn as (...args: unknown[]) => unknown);

    await jail.set('__b_send', ref(bridge.send.bind(bridge) as never));
    await jail.set('__b_broadcast', ref(bridge.broadcast.bind(bridge) as never));
    await jail.set('__b_log', ref(bridge.log.bind(bridge) as never));
    await jail.set('__b_playersGet', ref(bridge.playersGet.bind(bridge) as never));
    await jail.set(
      '__b_playersKeys',
      ref(bridge.playersKeys.bind(bridge) as never),
    );
    await jail.set(
      '__b_playersValues',
      ref(bridge.playersValues.bind(bridge) as never),
    );
    await jail.set('__b_rosterList', ref(bridge.rosterList.bind(bridge) as never));
    await jail.set('__b_rosterGet', ref(bridge.rosterGet.bind(bridge) as never));
    await jail.set('__b_rosterSet', ref(bridge.rosterSet.bind(bridge) as never));
    await jail.set(
      '__b_rosterClear',
      ref(bridge.rosterClear.bind(bridge) as never),
    );
    await jail.set(
      '__b_syncSharedSet',
      ref(bridge.syncSharedSet.bind(bridge) as never),
    );
    await jail.set(
      '__b_syncGroupSet',
      ref(bridge.syncGroupSet.bind(bridge) as never),
    );
    await jail.set(
      '__b_syncGroupAdd',
      ref(bridge.syncGroupAdd.bind(bridge) as never),
    );
    await jail.set(
      '__b_syncGroupRemove',
      ref(bridge.syncGroupRemove.bind(bridge) as never),
    );
    await jail.set('__b_matchStart', ref(bridge.matchStart.bind(bridge) as never));
    await jail.set('__b_matchEnd', ref(bridge.matchEnd.bind(bridge) as never));
    await jail.set(
      '__b_playerGetData',
      ref(bridge.playerGetData.bind(bridge) as never),
    );
    await jail.set(
      '__b_playerSetData',
      ref(bridge.playerSetData.bind(bridge) as never),
    );
    await jail.set('__b_gameGetData', ref(bridge.gameGetData.bind(bridge) as never));
    await jail.set('__b_gameSetData', ref(bridge.gameSetData.bind(bridge) as never));
    await jail.set('__b_teams', ref(bridge.getTeamsJson.bind(bridge) as never));
    await jail.set(
      '__b_matchData',
      ref(bridge.getMatchDataJson.bind(bridge) as never),
    );
    await jail.set('__b_roomMeta', ref(bridge.getRoomMetaJson.bind(bridge) as never));

    const boot = await this.isolate.compileScript(CTX_BOOTSTRAP);
    await boot.run(this.ivmContext, { timeout: 1000 });

    const user = await this.isolate.compileScript(
      `${this.source}\n;globalThis.hooks = globalThis.hooks || {};`,
    );
    await user.run(this.ivmContext, { timeout: 2000 });
  }

  private initHost() {
    const module = { exports: {} as ScriptHooks };
    const fn = new Function(
      'module',
      'exports',
      'globalThis',
      `"use strict";\n${this.source}\n;return globalThis.hooks || module.exports;`,
    );
    const globalThisShim: { hooks?: ScriptHooks } = {};
    this.hostHooks = (fn(module, module.exports, globalThisShim) ||
      module.exports ||
      {}) as ScriptHooks;
    const mu = process.memoryUsage();
    this.hostHeapBaselineHeapUsed = mu.heapUsed;
    this.hostHeapBaselineArrayBuffers = mu.arrayBuffers;
    this.hostHeapAttributedHeapUsed = 0;
    this.hostHeapAttributedArrayBuffers = 0;
  }

  async call(
    name: keyof ScriptHooks,
    args: unknown[],
  ): Promise<TickResult | void> {
    if (!this.bridge || !this.mode) return;

    const started = Date.now();
    const cpuStart = name === 'onTick' ? process.cpuUsage() : null;
    const timeoutMs =
      name === 'onTick' ? HARD_TICK_BUDGET_MS + 20 : 5000;

    try {
      if (this.mode === 'isolate') {
        await this.callIsolate(name, args, timeoutMs);
      } else {
        await this.callHost(name, args, timeoutMs);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/memory|heap|OOM|Allocation failed/i.test(msg)) {
        const oom = new Error('heap_oom');
        (oom as Error & { code?: string }).code = 'heap_oom';
        throw oom;
      }
      // Isolate/host kill onTick past HARD+grace → same public reason as 3× hard
      // overrun (Play overlay). Do not surface opaque script_error.
      if (name === 'onTick' && /timeout|timed\s*out/i.test(msg)) {
        const budget = new Error('tick_budget');
        (budget as Error & { code?: string }).code = 'tick_budget';
        throw budget;
      }
      throw err;
    }

    // Isolate enforces memoryLimit natively; host mode must soft-cap the same budget.
    if (this.heapUsedBytes() > HEAP_CAP_MB * 1024 * 1024) {
      const oom = new Error('heap_oom');
      (oom as Error & { code?: string }).code = 'heap_oom';
      throw oom;
    }

    if (name !== 'onTick') return;
    const durationMs = Date.now() - started;
    const cpuDelta = cpuStart
      ? process.cpuUsage(cpuStart)
      : { user: 0, system: 0 };
    const cpuMs =
      Math.round(((cpuDelta.user + cpuDelta.system) / 1000) * 10) / 10;
    return {
      durationMs,
      cpuMs,
      softOverrun: durationMs > SOFT_TICK_BUDGET_MS,
      hardOverrun: durationMs > HARD_TICK_BUDGET_MS,
    };
  }

  private async callIsolate(
    name: keyof ScriptHooks,
    args: unknown[],
    timeoutMs: number,
  ) {
    if (!this.isolate || !this.ivmContext || !ivm) return;
    const jail = this.ivmContext.global;
    const callHook = await jail.get('__callHook', { reference: true });
    if (!callHook) throw new Error('__callHook missing');

    let extra: unknown[] = [];
    if (name === 'onCreate') {
      extra = [args[1] ?? {}];
    } else if (name === 'onJoin' || name === 'onLeave') {
      extra = [args[1] ?? {}];
    } else if (name === 'onMessage') {
      extra = [args[1] ?? {}, args[2] ?? '', args[3] ?? null];
    } else if (name === 'onTick') {
      extra = [args[1] as number];
    }

    const result = callHook.apply(
      undefined,
      [
        name,
        new ivm.ExternalCopy(extra).copyInto({ release: true }),
      ],
      {
        timeout: timeoutMs,
        result: { promise: true },
      },
    );
    await Promise.resolve(result);
  }
  /* v8 ignore stop */

  private async callHost(
    name: keyof ScriptHooks,
    args: unknown[],
    timeoutMs: number,
  ) {
    if (!this.hostHooks || !this.bridge) return;
    const hook = this.hostHooks[name];
    if (!hook) return;
    const ctx = buildHostCtx(this.bridge);
    const invoke = (): unknown => {
      switch (name) {
        case 'onCreate':
          return this.hostHooks!.onCreate?.(ctx, args[1]);
        case 'onJoin':
          return this.hostHooks!.onJoin?.(ctx, args[1]);
        case 'onLeave':
          return this.hostHooks!.onLeave?.(ctx, args[1]);
        case 'onMessage':
          return this.hostHooks!.onMessage?.(
            ctx,
            args[1],
            args[2] as string,
            args[3],
          );
        case 'onTick':
          return this.hostHooks!.onTick?.(ctx, args[1] as number);
        case 'onDispose':
          return this.hostHooks!.onDispose?.(ctx);
        default:
          return undefined;
      }
    };
    await Promise.race([
      Promise.resolve(invoke()),
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error(`hook ${name} timeout`)), timeoutMs);
      }),
    ]);
  }

  get sandboxMode(): 'isolate' | 'host' | null {
    return this.mode;
  }

  heapUsedBytes(): number {
    // Host first: process.memoryUsage() is the only signal without isolate stats.
    if (this.mode === 'host') {
      const mu = process.memoryUsage();
      // When process GC frees pre-room debris (typical after heap_oom dispose),
      // shrink baseline but keep previously attributed room bytes — otherwise
      // the room's own ArrayBuffers get folded into the new baseline (admin
      // shows ~0–1 MB after crash while Stress Lab still holds tens of MB).
      if (mu.heapUsed < this.hostHeapBaselineHeapUsed) {
        this.hostHeapBaselineHeapUsed = Math.max(
          0,
          mu.heapUsed - this.hostHeapAttributedHeapUsed,
        );
      }
      if (mu.arrayBuffers < this.hostHeapBaselineArrayBuffers) {
        this.hostHeapBaselineArrayBuffers = Math.max(
          0,
          mu.arrayBuffers - this.hostHeapAttributedArrayBuffers,
        );
      }
      this.hostHeapAttributedHeapUsed = Math.max(
        0,
        mu.heapUsed - this.hostHeapBaselineHeapUsed,
      );
      this.hostHeapAttributedArrayBuffers = Math.max(
        0,
        mu.arrayBuffers - this.hostHeapBaselineArrayBuffers,
      );
      return (
        this.hostHeapAttributedHeapUsed + this.hostHeapAttributedArrayBuffers
      );
    }
    if (this.isolate) {
      try {
        // getHeapStatistics() is async (Promise); sync variant for admin polls.
        // ArrayBuffers count toward memoryLimit via external_memory, not only
        // used_heap_size — Stress Lab Uint8Array slider relies on this.
        const stats = (
          this.isolate as {
            getHeapStatisticsSync?: () => {
              used_heap_size?: number;
              external_memory?: number;
            };
          }
        ).getHeapStatisticsSync?.();
        const used =
          typeof stats?.used_heap_size === 'number' ? stats.used_heap_size : 0;
        const external =
          typeof stats?.external_memory === 'number' ? stats.external_memory : 0;
        return used + external;
      } catch {
        return 0;
      }
    }
    return 0;
  }

  dispose() {
    try {
      this.isolate?.dispose();
    } catch {
      /* ignore */
    }
    this.isolate = null;
    this.ivmContext = null;
    this.hostHooks = null;
    this.mode = null;
  }
}
