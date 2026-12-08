export const MAP_FORMAT_VERSION = 1;

export type ArmyColorId =
  | "red"
  | "blue"
  | "teal"
  | "purple"
  | "yellow"
  | "orange"
  | "green"
  | "pink";

export type MapZone = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type UnitTypeDef = {
  name: string;
  speed: number;
};

export type MapUnitSpawn = {
  id: string;
  type: string;
  slot: number;
  x: number;
  y: number;
};

export type ReachZoneDeadline = {
  kind: "reach_zone_deadline";
  zone: string;
  deadlineTick: number;
};

export type FirstToZone = {
  kind: "first_to_zone";
  zone: string;
  deadlineTick: number;
};

export type MapOutcomeRule = ReachZoneDeadline | FirstToZone;

export type MapDef = {
  formatVersion: number;
  id: string;
  title: string;
  description: string;
  goalText: string;
  /** Максимум игроков / слотов в наборе. */
  players: number;
  /** Минимум занятых слотов для старта (по умолчанию = players). */
  minPlayersToStart: number;
  /** Можно начать, когда набралось ≥ minPlayersToStart, но меньше players. */
  allowIncompleteStart: boolean;
  width: number;
  height: number;
  tiles: string[];
  zones: Record<string, MapZone>;
  unitTypes: Record<string, UnitTypeDef>;
  units: MapUnitSpawn[];
  outcome: MapOutcomeRule;
};

export type MapCatalogEntry = {
  id: string;
  title: string;
  description: string;
  goalText: string;
  players: number;
  minPlayersToStart: number;
  allowIncompleteStart: boolean;
};

export type SimUnit = {
  id: string;
  type: string;
  ownerSlot: number;
  x: number;
  y: number;
  targetX: number | null;
  targetY: number | null;
};

export type MatchSlot = {
  slot: number;
  playerId: string;
  color: ArmyColorId;
};

export type MatchBootstrap = {
  mapId: string;
  slots: MatchSlot[];
};

export type MoveCommand = {
  type: "move";
  playerId: string;
  unitIds: string[];
  x: number;
  y: number;
};

export type StopCommand = {
  type: "stop";
  playerId: string;
  unitIds: string[];
};

export type TickCommand = MoveCommand | StopCommand;

export type TickPacket = {
  n: number;
  cmds: TickCommand[];
};

export type MatchResultKind = "win" | "lose" | "draw";

export type MatchOutcome = {
  tick: number;
  results: Record<string, MatchResultKind>;
  reason: string;
};

export type SimState = {
  map: MapDef;
  tick: number;
  units: SimUnit[];
  slotByPlayer: Record<string, number>;
  colorByPlayer: Record<string, ArmyColorId>;
  outcome: MatchOutcome | null;
};
