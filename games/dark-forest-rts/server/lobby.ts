import trainingYard from "../src/maps/training-yard.json";
import twoOutposts from "../src/maps/two-outposts.json";

type Ctx = {
  sync: { shared: { set(state: Record<string, unknown>): void } };
  players: {
    keys(): string[];
    get(id: string): { id: string; connected: boolean } | null | undefined;
  };
  broadcast(type: string, payload?: unknown): void;
  send(playerId: string, type: string, payload?: unknown): void;
  log(...args: unknown[]): void;
  match: {
    start(opts: {
      players: string[];
      teams?: Array<{ id: string; name?: string; playerIds: string[] }>;
      data?: Record<string, unknown>;
    }): void;
  };
};

const COLORS = [
  "red",
  "blue",
  "teal",
  "purple",
  "yellow",
  "orange",
  "green",
  "pink",
] as const;

type ColorId = (typeof COLORS)[number];

type MapMeta = {
  id: string;
  title: string;
  description: string;
  goalText: string;
  players: number;
  minPlayersToStart: number;
  allowIncompleteStart: boolean;
};

const CATALOG: MapMeta[] = [trainingYard, twoOutposts].map((m) => ({
  id: m.id,
  title: m.title,
  description: m.description,
  goalText: m.goalText,
  players: m.players,
  minPlayersToStart: m.minPlayersToStart,
  allowIncompleteStart: m.allowIncompleteStart,
}));

const BY_ID: Record<string, MapMeta> = Object.fromEntries(
  CATALOG.map((m) => [m.id, m]),
);

type RoomSlot = {
  playerId: string | null;
  color: ColorId | null;
  ready: boolean;
};

type Room = {
  id: string;
  mapId: string;
  slots: RoomSlot[];
};

type LobbyState = {
  rooms: Room[];
  nextRoomId: number;
  starting: boolean;
};

let state: LobbyState = {
  rooms: [],
  nextRoomId: 1,
  starting: false,
};

function isColor(value: unknown): value is ColorId {
  return typeof value === "string" && (COLORS as readonly string[]).includes(value);
}

function occupiedCount(room: Room): number {
  return room.slots.filter((s) => s.playerId).length;
}

function emptySlots(room: Room): RoomSlot[] {
  return room.slots.filter((s) => !s.playerId);
}

function createEmptyRoom(mapId: string): Room {
  const meta = BY_ID[mapId];
  if (!meta) throw new Error(`unknown map ${mapId}`);
  const slots: RoomSlot[] = [];
  for (let i = 0; i < meta.players; i++) {
    slots.push({ playerId: null, color: null, ready: false });
  }
  const room: Room = {
    id: `r${state.nextRoomId++}`,
    mapId,
    slots,
  };
  state.rooms.push(room);
  return room;
}

/** Для каждой карты всегда ровно одна пустая комната-заглушка (+ занятые). */
function ensureEmptyRooms() {
  for (const map of CATALOG) {
    // битые пустые комнаты с неверным числом слотов — выкидываем
    state.rooms = state.rooms.filter((r) => {
      if (r.mapId !== map.id) return true;
      if (occupiedCount(r) > 0) return true;
      return r.slots.length === map.players;
    });
    const list = state.rooms.filter((r) => r.mapId === map.id);
    const empties = list.filter((r) => occupiedCount(r) === 0);
    if (empties.length === 0) {
      createEmptyRoom(map.id);
      continue;
    }
    for (let i = 1; i < empties.length; i++) {
      const id = empties[i].id;
      state.rooms = state.rooms.filter((r) => r.id !== id);
    }
  }
}

function emptyRoomForMap(mapId: string): Room {
  ensureEmptyRooms();
  const empty = state.rooms.find(
    (r) => r.mapId === mapId && occupiedCount(r) === 0,
  );
  if (empty) return empty;
  return createEmptyRoom(mapId);
}

function findRoom(roomId: string): Room | undefined {
  return state.rooms.find((r) => r.id === roomId);
}

function findPlayerRoom(playerId: string): Room | undefined {
  return state.rooms.find((r) => r.slots.some((s) => s.playerId === playerId));
}

function findPlayerSlot(room: Room, playerId: string): RoomSlot | undefined {
  return room.slots.find((s) => s.playerId === playerId);
}

function occupiedColors(room: Room, exceptPlayerId?: string): Set<ColorId> {
  const set = new Set<ColorId>();
  for (const s of room.slots) {
    if (!s.playerId || !s.color) continue;
    if (exceptPlayerId && s.playerId === exceptPlayerId) continue;
    set.add(s.color);
  }
  return set;
}

function firstFreeColor(room: Room): ColorId {
  const taken = occupiedColors(room);
  for (const c of COLORS) {
    if (!taken.has(c)) return c;
  }
  return COLORS[0];
}

function playerLabel(ctx: Ctx, playerId: string): string {
  const p = ctx.players.get(playerId);
  if (p && "username" in p) {
    const name = String((p as { username?: string }).username || "");
    if (name) return name;
  }
  return playerId.slice(0, 8);
}

function roomSnapshot(ctx: Ctx) {
  return state.rooms.map((room) => ({
    id: room.id,
    mapId: room.mapId,
    slots: room.slots.map((s, index) => ({
      index,
      playerId: s.playerId,
      color: s.color,
      ready: s.ready,
      username: s.playerId ? playerLabel(ctx, s.playerId) : "",
    })),
    filled: occupiedCount(room),
    capacity: room.slots.length,
  }));
}

function pushShared(ctx: Ctx) {
  ctx.sync.shared.set({
    phase: "lobby",
    maps: CATALOG,
    colors: COLORS.slice(),
    rooms: roomSnapshot(ctx),
  });
}

function leaveRoom(playerId: string) {
  const room = findPlayerRoom(playerId);
  if (!room) return;
  for (const s of room.slots) {
    if (s.playerId !== playerId) continue;
    s.playerId = null;
    s.color = null;
    s.ready = false;
  }
}

function sendToRoom(ctx: Ctx, room: Room, type: string, payload: unknown) {
  for (const s of room.slots) {
    if (!s.playerId) continue;
    const p = ctx.players.get(s.playerId);
    if (!p || !p.connected) continue;
    ctx.send(s.playerId, type, payload);
  }
}

function tryStartRoom(ctx: Ctx, room: Room) {
  if (state.starting) return;
  const meta = BY_ID[room.mapId];
  if (!meta) return;

  const seated = room.slots
    .map((s, index) => ({ s, index }))
    .filter(({ s }) => {
      if (!s.playerId || !s.color) return false;
      const p = ctx.players.get(s.playerId);
      return !!(p && p.connected);
    });

  if (seated.length < meta.minPlayersToStart) return;
  if (!meta.allowIncompleteStart && seated.length < meta.players) return;
  if (!seated.every(({ s }) => s.ready)) return;

  state.starting = true;
  const players = seated.map(({ s }) => s.playerId as string);
  const slots = seated.map(({ s, index }) => ({
    slot: index,
    playerId: s.playerId as string,
    color: s.color as ColorId,
  }));
  const teams = seated.map(({ index, s }) => ({
    id: `slot-${index}`,
    name: `Слот ${index + 1}`,
    playerIds: [s.playerId as string],
  }));

  ctx.log("start match", room.mapId, room.id, players.join(","));
  state.rooms = state.rooms.filter((r) => r.id !== room.id);
  ensureEmptyRooms();

  ctx.match.start({
    players,
    teams,
    data: {
      mapId: room.mapId,
      slots,
    },
  });
  state.starting = false;
  pushShared(ctx);
}

(globalThis as unknown as { hooks: unknown }).hooks = {
  onCreate(ctx: Ctx) {
    state = { rooms: [], nextRoomId: 1, starting: false };
    ensureEmptyRooms();
    pushShared(ctx);
    ctx.log("dark-forest-rts lobby created");
  },

  onJoin(ctx: Ctx, player: { id: string }) {
    ensureEmptyRooms();
    pushShared(ctx);
    const room = findPlayerRoom(player.id);
    ctx.send(player.id, "lobby_hello", {
      colors: COLORS.slice(),
      maps: CATALOG,
      rooms: roomSnapshot(ctx),
      roomId: room?.id ?? null,
    });
  },

  onLeave(ctx: Ctx, player: { id: string }) {
    leaveRoom(player.id);
    ensureEmptyRooms();
    pushShared(ctx);
  },

  onMessage(ctx: Ctx, player: { id: string }, type: string, payload: unknown) {
    const body =
      payload && typeof payload === "object"
        ? (payload as Record<string, unknown>)
        : {};

    if (type === "join_room" || type === "join_map") {
      if (findPlayerRoom(player.id)) {
        ctx.send(player.id, "join_err", { message: "Вы уже в наборе" });
        return;
      }
      const roomId = typeof body.roomId === "string" ? body.roomId : "";
      const mapId = typeof body.mapId === "string" ? body.mapId : "";
      let room = roomId ? findRoom(roomId) : undefined;
      if (!room && mapId && BY_ID[mapId]) {
        room = emptyRoomForMap(mapId);
      }
      if (!room) {
        ctx.send(player.id, "join_err", { message: "Комната не найдена" });
        return;
      }
      const free = emptySlots(room)[0];
      if (!free) {
        // если указанная заполнена — пробуем свежую заглушку этой карты
        if (BY_ID[room.mapId]) {
          room = emptyRoomForMap(room.mapId);
        }
      }
      const seat = room ? emptySlots(room)[0] : undefined;
      if (!room || !seat) {
        ctx.send(player.id, "join_err", { message: "Комната заполнена" });
        return;
      }
      seat.playerId = player.id;
      seat.color = firstFreeColor(room);
      seat.ready = false;
      ensureEmptyRooms();
      pushShared(ctx);
      ctx.send(player.id, "join_ok", {
        roomId: room.id,
        mapId: room.mapId,
        color: seat.color,
      });
      return;
    }

    if (type === "leave_room") {
      leaveRoom(player.id);
      ensureEmptyRooms();
      pushShared(ctx);
      ctx.send(player.id, "leave_ok", {});
      return;
    }

    if (type === "set_color") {
      const room = findPlayerRoom(player.id);
      if (!room) {
        ctx.send(player.id, "color_err", { message: "Сначала присоединитесь к набору" });
        return;
      }
      const color = body.color;
      if (!isColor(color)) {
        ctx.send(player.id, "color_err", { message: "Неизвестный цвет" });
        return;
      }
      const taken = occupiedColors(room, player.id);
      if (taken.has(color)) {
        ctx.send(player.id, "color_err", {
          message: "Цвет занят, выберите другой",
          taken: [...taken],
        });
        return;
      }
      const slot = findPlayerSlot(room, player.id);
      if (!slot) return;
      slot.color = color;
      slot.ready = false;
      pushShared(ctx);
      ctx.send(player.id, "color_ok", { color });
      return;
    }

    if (type === "set_ready") {
      const room = findPlayerRoom(player.id);
      if (!room) {
        ctx.send(player.id, "ready_err", { message: "Сначала присоединитесь к набору" });
        return;
      }
      const slot = findPlayerSlot(room, player.id);
      if (!slot || !slot.color) return;
      slot.ready = body.ready === true;
      pushShared(ctx);
      tryStartRoom(ctx, room);
      return;
    }

    if (type === "chat") {
      const room = findPlayerRoom(player.id);
      if (!room) return;
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text || text.length > 200) return;
      sendToRoom(ctx, room, "room_chat", {
        playerId: player.id,
        username: playerLabel(ctx, player.id),
        text,
      });
      return;
    }
  },

  onTick(ctx: Ctx) {
    const before = state.rooms.length;
    ensureEmptyRooms();
    if (state.rooms.length !== before) pushShared(ctx);
    for (const room of state.rooms.slice()) tryStartRoom(ctx, room);
  },
};
