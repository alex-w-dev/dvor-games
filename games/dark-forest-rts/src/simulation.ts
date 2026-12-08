import { isPassable } from "./maps/index";
import type {
  ArmyColorId,
  MapDef,
  MatchBootstrap,
  MatchOutcome,
  MatchResultKind,
  MoveCommand,
  SimState,
  SimUnit,
  StopCommand,
  TickCommand,
  TickPacket,
} from "./types";

function unitInZone(
  unit: SimUnit,
  map: MapDef,
  zoneName: string,
): boolean {
  const z = map.zones[zoneName];
  if (!z) return false;
  return (
    unit.x >= z.x &&
    unit.x < z.x + z.w &&
    unit.y >= z.y &&
    unit.y < z.y + z.h
  );
}

function slotsReachingZone(
  state: SimState,
  zoneName: string,
): number[] {
  const found = new Set<number>();
  for (const u of state.units) {
    if (unitInZone(u, state.map, zoneName)) found.add(u.ownerSlot);
  }
  return [...found].sort((a, b) => a - b);
}

function resultsForPlayers(
  state: SimState,
  make: (slot: number) => MatchResultKind,
): Record<string, MatchResultKind> {
  const out: Record<string, MatchResultKind> = {};
  for (const [playerId, slot] of Object.entries(state.slotByPlayer)) {
    out[playerId] = make(slot);
  }
  return out;
}

function evaluateOutcome(state: SimState): MatchOutcome | null {
  const rule = state.map.outcome;
  const reaching = slotsReachingZone(state, rule.zone);

  if (rule.kind === "reach_zone_deadline") {
    if (reaching.length > 0) {
      return {
        tick: state.tick,
        results: resultsForPlayers(state, (slot) =>
          reaching.includes(slot) ? "win" : "lose",
        ),
        reason: "zone_reached",
      };
    }
    if (state.tick >= rule.deadlineTick) {
      return {
        tick: state.tick,
        results: resultsForPlayers(state, () => "lose"),
        reason: "deadline",
      };
    }
    return null;
  }

  if (rule.kind === "first_to_zone") {
    if (reaching.length === 1) {
      const winner = reaching[0];
      return {
        tick: state.tick,
        results: resultsForPlayers(state, (slot) =>
          slot === winner ? "win" : "lose",
        ),
        reason: "first_to_zone",
      };
    }
    if (reaching.length > 1) {
      return {
        tick: state.tick,
        results: resultsForPlayers(state, () => "draw"),
        reason: "simultaneous",
      };
    }
    if (state.tick >= rule.deadlineTick) {
      return {
        tick: state.tick,
        results: resultsForPlayers(state, () => "draw"),
        reason: "deadline",
      };
    }
    return null;
  }

  return null;
}

function tryStep(map: MapDef, unit: SimUnit, nx: number, ny: number): boolean {
  if (!isPassable(map, nx, ny)) return false;
  unit.x = nx;
  unit.y = ny;
  return true;
}

function moveUnitToward(map: MapDef, unit: SimUnit, speed: number): void {
  if (unit.targetX == null || unit.targetY == null) return;
  for (let i = 0; i < speed; i++) {
    if (unit.x === unit.targetX && unit.y === unit.targetY) {
      unit.targetX = null;
      unit.targetY = null;
      return;
    }
    const dx = Math.sign(unit.targetX - unit.x);
    const dy = Math.sign(unit.targetY - unit.y);
    let stepped = false;
    if (dx !== 0 && tryStep(map, unit, unit.x + dx, unit.y)) stepped = true;
    else if (dy !== 0 && tryStep(map, unit, unit.x, unit.y + dy)) stepped = true;
    else if (dx !== 0 && dy !== 0) {
      if (tryStep(map, unit, unit.x, unit.y + dy)) stepped = true;
    }
    if (!stepped) {
      unit.targetX = null;
      unit.targetY = null;
      return;
    }
  }
}

function applyMove(state: SimState, cmd: MoveCommand): void {
  const slot = state.slotByPlayer[cmd.playerId];
  if (slot == null) return;
  if (!Number.isInteger(cmd.x) || !Number.isInteger(cmd.y)) return;
  if (!isPassable(state.map, cmd.x, cmd.y)) return;
  const wanted = new Set(cmd.unitIds);
  for (const unit of state.units) {
    if (!wanted.has(unit.id)) continue;
    if (unit.ownerSlot !== slot) continue;
    unit.targetX = cmd.x;
    unit.targetY = cmd.y;
  }
}

function applyStop(state: SimState, cmd: StopCommand): void {
  const slot = state.slotByPlayer[cmd.playerId];
  if (slot == null) return;
  const wanted = new Set(cmd.unitIds);
  for (const unit of state.units) {
    if (!wanted.has(unit.id)) continue;
    if (unit.ownerSlot !== slot) continue;
    unit.targetX = null;
    unit.targetY = null;
  }
}

function applyCommand(state: SimState, cmd: TickCommand): void {
  if (cmd.type === "move") applyMove(state, cmd);
  else if (cmd.type === "stop") applyStop(state, cmd);
}

export function createSim(
  map: MapDef,
  bootstrap: MatchBootstrap,
): SimState {
  const slotByPlayer: Record<string, number> = {};
  const colorByPlayer: Record<string, ArmyColorId> = {};
  for (const s of bootstrap.slots) {
    slotByPlayer[s.playerId] = s.slot;
    colorByPlayer[s.playerId] = s.color;
  }
  const units: SimUnit[] = map.units.map((u) => ({
    id: u.id,
    type: u.type,
    ownerSlot: u.slot,
    x: u.x,
    y: u.y,
    targetX: null,
    targetY: null,
  }));
  return {
    map,
    tick: 0,
    units,
    slotByPlayer,
    colorByPlayer,
    outcome: null,
  };
}

export function applyTickPacket(state: SimState, packet: TickPacket): void {
  if (state.outcome) return;
  if (packet.n !== state.tick + 1) {
    throw new Error(`desync: expected tick ${state.tick + 1}, got ${packet.n}`);
  }
  for (const cmd of packet.cmds) applyCommand(state, cmd);
  state.tick = packet.n;

  const byId = [...state.units].sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const unit of byId) {
    const type = state.map.unitTypes[unit.type];
    const speed = type?.speed ?? 1;
    moveUnitToward(state.map, unit, speed);
  }

  state.outcome = evaluateOutcome(state);
}

export function outcomeFingerprint(outcome: MatchOutcome): string {
  const keys = Object.keys(outcome.results).sort();
  const body = keys.map((k) => `${k}:${outcome.results[k]}`).join("|");
  return `${outcome.tick}|${outcome.reason}|${body}`;
}
