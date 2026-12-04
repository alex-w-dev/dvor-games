import trainingYard from "./training-yard.json";
import twoOutposts from "./two-outposts.json";
import type { MapCatalogEntry, MapDef } from "../types";
import { MAP_FORMAT_VERSION } from "../types";

const ALL: MapDef[] = [trainingYard as MapDef, twoOutposts as MapDef];

function assertMap(map: MapDef): void {
  if (map.formatVersion !== MAP_FORMAT_VERSION) {
    throw new Error(`unsupported map format: ${map.id}`);
  }
  if (!map.id || map.players < 1) throw new Error(`bad map ${map.id}`);
  if (
    !Number.isInteger(map.minPlayersToStart) ||
    map.minPlayersToStart < 1 ||
    map.minPlayersToStart > map.players
  ) {
    throw new Error(`bad minPlayersToStart: ${map.id}`);
  }
  if (typeof map.allowIncompleteStart !== "boolean") {
    throw new Error(`bad allowIncompleteStart: ${map.id}`);
  }
  if (map.tiles.length !== map.height) {
    throw new Error(`tiles height mismatch: ${map.id}`);
  }
  for (const row of map.tiles) {
    if (row.length !== map.width) {
      throw new Error(`tiles width mismatch: ${map.id}`);
    }
  }
  const zone = map.zones[map.outcome.zone];
  if (!zone) throw new Error(`missing outcome zone: ${map.id}`);
}

for (const map of ALL) assertMap(map);

export const MAPS: Record<string, MapDef> = Object.fromEntries(
  ALL.map((m) => [m.id, m]),
);

export function getMap(id: string): MapDef {
  const map = MAPS[id];
  if (!map) throw new Error(`unknown map: ${id}`);
  return map;
}

export function listMaps(): MapDef[] {
  return ALL.slice();
}

export function mapCatalog(): MapCatalogEntry[] {
  return ALL.map((m) => ({
    id: m.id,
    title: m.title,
    description: m.description,
    goalText: m.goalText,
    players: m.players,
    minPlayersToStart: m.minPlayersToStart,
    allowIncompleteStart: m.allowIncompleteStart,
  }));
}

export function isPassable(map: MapDef, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= map.width || y >= map.height) return false;
  const ch = map.tiles[y][x];
  return ch === ".";
}
