import {
  LOBBY_SCALE_HEADROOM,
  MAX_LOBBY_PLAYERS,
} from './constants';

export type LobbyListEntry = {
  id: number;
  players: number;
  capacity: number;
};

/** How many lobby shards should exist for this total occupancy. */
export function desiredLobbyCount(totalPlayers: number): number {
  const openAt = MAX_LOBBY_PLAYERS - LOBBY_SCALE_HEADROOM;
  if (totalPlayers < openAt) return 1;
  return 2 + Math.floor((totalPlayers - openAt) / MAX_LOBBY_PLAYERS);
}

export function lobbyGroupPrefix(
  gameId: number,
  gameVersionId: string,
  mode?: string,
): string {
  return `lobby:${gameId}:${gameVersionId}:${mode || 'default'}:`;
}

export function normalizeLobbyShard(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.floor(n);
}

export function buildLobbyList(
  occupied: Map<number, number>,
  totalPlayers: number,
): { lobbies: LobbyListEntry[]; capacity: number } {
  const desired = desiredLobbyCount(totalPlayers);
  const ids = new Set<number>();
  for (let s = 1; s <= desired; s++) ids.add(s);
  for (const [s, n] of occupied) {
    if (n > 0) ids.add(s);
  }
  const lobbies = [...ids]
    .sort((a, b) => a - b)
    .map((id) => ({
      id,
      players: occupied.get(id) ?? 0,
      capacity: MAX_LOBBY_PLAYERS,
    }));
  return { lobbies, capacity: MAX_LOBBY_PLAYERS };
}
