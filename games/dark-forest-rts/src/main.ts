import "./style.css";
import { ARMY_COLORS, getArmyColor, isArmyColorId } from "./colors";
import { getMap, listMaps } from "./maps/index";
import {
  applyTickPacket,
  createSim,
  outcomeFingerprint,
} from "./simulation";
import type {
  ArmyColorId,
  MapDef,
  MatchBootstrap,
  MatchSlot,
  SimState,
  TickPacket,
} from "./types";

type LobbyMapMeta = {
  id: string;
  title: string;
  description: string;
  goalText: string;
  players: number;
  minPlayersToStart: number;
  allowIncompleteStart: boolean;
};

type RoomSlotView = {
  index: number;
  playerId: string | null;
  color: string | null;
  ready: boolean;
  username: string;
};

type RoomView = {
  id: string;
  mapId: string;
  slots: RoomSlotView[];
  filled: number;
  capacity: number;
};

type Sdk = Awaited<ReturnType<typeof window.PlatformSDK.init>>;

const CELL = 28;
const app = document.querySelector("#app");
if (!app) throw new Error("#app missing");

let sdk: Sdk | null = null;
let meId = "";
let lobbyConnected = false;
let lobbyHandlersBound = false;
let catalogMaps: LobbyMapMeta[] = listMaps().map((m) => ({
  id: m.id,
  title: m.title,
  description: m.description,
  goalText: m.goalText,
  players: m.players,
  minPlayersToStart: m.minPlayersToStart,
  allowIncompleteStart: m.allowIncompleteStart,
}));
let rooms: RoomView[] = [];
let expandedMaps = new Set<string>(listMaps().map((m) => m.id));
let selectedMapId: string | null = null;
let selectedRoomId: string | null = null;
let myRoomId: string | null = null;
let joiningRoom = false;
let myColor: ArmyColorId = "red";
let myReady = false;
let sim: SimState | null = null;
let selectedUnits = new Set<string>();
let reported = false;
let expectTick = 0;
let desynced = false;
let raf = 0;
let pendingBootstrap: MatchBootstrap | null = null;
let lobbyStage: "browse" | "room" | null = null;
let lastBrowseFp = "";
let lastRoomFp = "";
let mapListBound = false;

const root = document.createElement("div");
app.appendChild(root);

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

const lobbyScreen = el("section", "screen");
const matchScreen = el("section", "screen hidden");
root.append(lobbyScreen, matchScreen);

lobbyScreen.innerHTML = `
  <header>
    <h1>Тёмный лес: RTS</h1>
    <p class="lead" id="lobby-lead">Каталог карт: кликните по комнате, чтобы войти.</p>
  </header>
  <div class="lobby-stage" id="stage-browse">
    <div class="lobby-left">
      <div class="map-list" id="map-list"></div>
    </div>
    <aside class="lobby-right" id="browse-detail"></aside>
  </div>
  <div class="lobby-stage hidden" id="stage-room">
    <div class="lobby-left room-panel">
      <div class="wc3-slots" id="slot-list"></div>
      <div class="room-chat">
        <div class="chat-log" id="chat-log"></div>
        <form class="chat-form" id="chat-form">
          <input id="chat-input" maxlength="200" placeholder="Сообщение…" autocomplete="off" />
          <button type="submit" class="ghost">↵</button>
        </form>
      </div>
      <p class="status" id="room-status"></p>
    </div>
    <div class="lobby-right room-side">
      <aside id="room-detail"></aside>
      <div class="room-actions-col">
        <button type="button" class="primary" id="ready-btn">Начать игру</button>
        <button type="button" class="ghost" id="leave-room">Отмена</button>
      </div>
    </div>
  </div>
  <p class="status" id="lobby-status"></p>
`;

matchScreen.innerHTML = `
  <div class="hud">
    <div>
      <h1 id="match-title">Матч</h1>
      <p class="lead" id="match-goal"></p>
    </div>
    <div>
      <p class="status" id="match-status"></p>
      <p class="status" id="match-tick"></p>
    </div>
  </div>
  <div class="field-wrap"><canvas id="field" width="400" height="240"></canvas></div>
  <p class="lead">ЛКМ — выбрать своих юнитов. ПКМ или второй клик по клетке — движение.</p>
`;

const overlay = el("div", "overlay hidden");
overlay.innerHTML = `<div class="overlay-card" id="overlay-card"><h2 id="overlay-title"></h2><p id="overlay-text"></p><button type="button" class="primary" id="back-lobby">В лобби</button></div>`;
root.appendChild(overlay);

const lobbyLead = lobbyScreen.querySelector("#lobby-lead") as HTMLParagraphElement;
const stageBrowse = lobbyScreen.querySelector("#stage-browse") as HTMLDivElement;
const stageRoom = lobbyScreen.querySelector("#stage-room") as HTMLDivElement;
const mapListEl = lobbyScreen.querySelector("#map-list") as HTMLDivElement;
const browseDetail = lobbyScreen.querySelector("#browse-detail") as HTMLElement;
const roomDetail = lobbyScreen.querySelector("#room-detail") as HTMLElement;
const slotListEl = lobbyScreen.querySelector("#slot-list") as HTMLDivElement;
const chatLog = lobbyScreen.querySelector("#chat-log") as HTMLDivElement;
const chatForm = lobbyScreen.querySelector("#chat-form") as HTMLFormElement;
const chatInput = lobbyScreen.querySelector("#chat-input") as HTMLInputElement;
const leaveRoomBtn = lobbyScreen.querySelector("#leave-room") as HTMLButtonElement;
const readyBtn = lobbyScreen.querySelector("#ready-btn") as HTMLButtonElement;
const roomStatus = lobbyScreen.querySelector("#room-status") as HTMLParagraphElement;
const lobbyStatus = lobbyScreen.querySelector("#lobby-status") as HTMLParagraphElement;
const matchTitle = matchScreen.querySelector("#match-title") as HTMLHeadingElement;
const matchGoal = matchScreen.querySelector("#match-goal") as HTMLParagraphElement;
const matchStatus = matchScreen.querySelector("#match-status") as HTMLParagraphElement;
const matchTick = matchScreen.querySelector("#match-tick") as HTMLParagraphElement;
const canvas = matchScreen.querySelector("#field") as HTMLCanvasElement;
const ctx2d = canvas.getContext("2d");
if (!ctx2d) throw new Error("canvas unsupported");
const overlayCard = overlay.querySelector("#overlay-card") as HTMLDivElement;
const overlayTitle = overlay.querySelector("#overlay-title") as HTMLHeadingElement;
const overlayText = overlay.querySelector("#overlay-text") as HTMLParagraphElement;
const backLobbyBtn = overlay.querySelector("#back-lobby") as HTMLButtonElement;

function setLobbyStatus(text: string) {
  lobbyStatus.textContent = text;
}

function setRoomStatus(text: string) {
  roomStatus.textContent = text;
}

function setMatchStatus(text: string) {
  matchStatus.textContent = text;
}

function mapMeta(id: string): LobbyMapMeta | undefined {
  return catalogMaps.find((m) => m.id === id) || listMaps().find((m) => m.id === id);
}

function roomsForMap(mapId: string): RoomView[] {
  return rooms.filter((r) => r.mapId === mapId);
}

function mapNeed(mapId: string): number {
  const meta = mapMeta(mapId);
  if (meta && meta.players > 0) return meta.players;
  try {
    return getMap(mapId).players;
  } catch {
    return 1;
  }
}

function ingestRooms(rawRooms: unknown): void {
  if (!Array.isArray(rawRooms)) return;
  rooms = rawRooms.map((raw) => {
    const r = raw as RoomView;
    const mapId = String(r.mapId || "");
    const need = mapNeed(mapId);
    const slots = Array.isArray(r.slots)
      ? r.slots.map((s, i) => ({
          index: Number(s.index) || i,
          playerId: s.playerId ? String(s.playerId) : null,
          color: s.color ? String(s.color) : null,
          ready: s.ready === true,
          username: String(s.username || ""),
        }))
      : [];
    const filled =
      Number(r.filled) || slots.filter((s) => s.playerId).length || 0;
    const capacity = Math.max(Number(r.capacity) || 0, slots.length, need);
    return {
      id: String(r.id),
      mapId,
      filled,
      capacity,
      slots,
    };
  });
}

function selectedRoom(): RoomView | undefined {
  return rooms.find((r) => r.id === selectedRoomId);
}

function myRoom(): RoomView | undefined {
  return rooms.find((r) => r.id === myRoomId);
}

function drawMapPreview(map: MapDef, target: HTMLCanvasElement) {
  const c = target.getContext("2d");
  if (!c) return;
  const s = 10;
  target.width = map.width * s;
  target.height = map.height * s;
  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      const blocked = map.tiles[y][x] !== ".";
      c.fillStyle = blocked ? "#24301c" : "#3a4d2c";
      c.fillRect(x * s, y * s, s, s);
    }
  }
  const zone = map.zones[map.outcome.zone];
  if (zone) {
    c.fillStyle = "rgba(241, 196, 15, 0.45)";
    c.fillRect(zone.x * s, zone.y * s, zone.w * s, zone.h * s);
  }
}

function renderDetail(target: HTMLElement, mapId: string | null) {
  target.innerHTML = "";
  if (!mapId) {
    target.append(el("p", "lead pick-hint", "Выберите карту"));
    return;
  }
  const meta = mapMeta(mapId);
  const full = getMap(mapId);
  if (!meta) {
    target.append(el("p", "lead pick-hint", "Выберите карту"));
    return;
  }
  const preview = el("canvas", "detail-preview");
  drawMapPreview(full, preview);
  target.append(
    preview,
    el("h2", undefined, meta.title),
    el("p", "meta-line", `${meta.players === 1 ? "1 игрок" : `${meta.players} игрока`}`),
    el("p", undefined, meta.description),
    el("p", "goal", meta.goalText),
  );
  if (meta.allowIncompleteStart) {
    target.append(
      el(
        "p",
        "meta-line",
        `Можно начать от ${meta.minPlayersToStart} из ${meta.players}, если все нажмут «В бой».`,
      ),
    );
  } else {
    target.append(
      el("p", "meta-line", `Старт при полном составе ${meta.players}/${meta.players} и готовности всех.`),
    );
  }
  if (!myRoomId) {
    target.append(el("p", "meta-line", "Кликните по комнате слева, чтобы войти."));
  }
}

function ensureLocalRoomStub(mapId: string, roomId: string): RoomView {
  const need = mapNeed(mapId);
  let room = rooms.find((r) => r.id === roomId);
  if (!room) {
    room = {
      id: roomId,
      mapId,
      filled: 1,
      capacity: need,
      slots: Array.from({ length: need }, (_, index) => ({
        index,
        playerId: index === 0 ? meId || "me" : null,
        color: index === 0 ? myColor : null,
        ready: false,
        username: index === 0 ? "Вы" : "",
      })),
    };
    rooms = [...rooms.filter((r) => r.mapId !== mapId || r.filled > 0), room];
  } else if (meId && !room.slots.some((s) => s.playerId === meId)) {
    const slot = room.slots.find((s) => !s.playerId);
    if (slot) {
      slot.playerId = meId;
      slot.color = myColor;
      slot.username = "Вы";
      room.filled = room.slots.filter((s) => s.playerId).length;
    }
  }
  return room;
}

function joinSelectedRoom(mapId: string, roomId: string) {
  if (!sdk) {
    setLobbyStatus("SDK не готов");
    return;
  }
  if (myRoomId && !joiningRoom) {
    setLobbyStatus("Вы уже в комнате");
    syncLobbyStage();
    return;
  }
  const realId = roomId.startsWith("__pending:") ? `local:${mapId}` : roomId;
  selectedMapId = mapId;
  selectedRoomId = realId;
  myRoomId = realId;
  joiningRoom = true;
  ensureLocalRoomStub(mapId, realId);
  setLobbyStatus("Вход в комнату…");
  lastRoomFp = "";
  showRoomStage(true);
  // mapId всегда — сервер найдёт пустую заглушку, если roomId устарел
  sdk.lobby.send("join_room", {
    roomId: roomId.startsWith("__pending:") ? "" : roomId,
    mapId,
  });
}

function roomsFingerprint(): string {
  return rooms
    .map((r) => {
      const slots = r.slots
        .map((s) => `${s.playerId ?? ""}:${s.color ?? ""}:${s.ready ? 1 : 0}`)
        .join(",");
      return `${r.id}:${r.mapId}:${r.filled}/${r.capacity}:{${slots}}`;
    })
    .join("|");
}

function browseFingerprint(): string {
  return [
    roomsFingerprint(),
    catalogMaps.map((m) => m.id).join(","),
    [...expandedMaps].sort().join(","),
    selectedMapId ?? "",
    myRoomId ?? "",
  ].join("::");
}

function bindMapListOnce() {
  if (mapListBound) return;
  mapListBound = true;
  // pointerdown: onState с платформы идёт каждый тик и иначе срывает click
  mapListEl.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    const target = ev.target;
    if (!(target instanceof Element)) return;
    const head = target.closest(".map-head");
    if (head instanceof HTMLElement && mapListEl.contains(head)) {
      ev.preventDefault();
      const mapId = head.dataset.mapId;
      if (!mapId) return;
      if (expandedMaps.has(mapId)) expandedMaps.delete(mapId);
      else expandedMaps.add(mapId);
      selectedMapId = mapId;
      selectedRoomId = null;
      lastBrowseFp = "";
      renderBrowse();
      return;
    }
    const row = target.closest(".room-row");
    if (row instanceof HTMLButtonElement && mapListEl.contains(row)) {
      if (row.disabled) return;
      ev.preventDefault();
      const mapId = row.dataset.mapId;
      const roomId = row.dataset.roomId;
      if (!mapId || !roomId) return;
      joinSelectedRoom(mapId, roomId);
    }
  });
}

function renderBrowse() {
  bindMapListOnce();
  const fp = browseFingerprint();
  if (fp === lastBrowseFp && mapListEl.childElementCount > 0) {
    renderDetail(browseDetail, selectedMapId);
    return;
  }
  lastBrowseFp = fp;
  mapListEl.innerHTML = "";
  for (const map of catalogMaps) {
    const need = mapNeed(map.id);
    let mapRooms = roomsForMap(map.id);
    if (mapRooms.length === 0) {
      mapRooms = [
        {
          id: `__pending:${map.id}`,
          mapId: map.id,
          filled: 0,
          capacity: need,
          slots: [],
        },
      ];
    }
    const totalFilled = mapRooms.reduce((sum, r) => sum + r.filled, 0);
    const block = el("div", "map-block");
    const head = el("button", "map-head");
    head.type = "button";
    head.dataset.mapId = map.id;
    const open = expandedMaps.has(map.id);
    head.append(
      el("span", "chev", open ? "^" : ">"),
      el("span", "map-title", `${map.title} (${totalFilled} / ${need})`),
    );
    block.appendChild(head);

    if (open) {
      const list = el("div", "room-rows");
      mapRooms.forEach((room, index) => {
        const full = room.filled >= need;
        const row = el("button", `room-row${full ? " full" : ""}`);
        row.type = "button";
        row.disabled = full;
        row.dataset.mapId = map.id;
        row.dataset.roomId = room.id;
        row.textContent = `комната ${index + 1} (${room.filled} / ${need})`;
        list.appendChild(row);
      });
      block.appendChild(list);
    }
    mapListEl.appendChild(block);
  }
  renderDetail(browseDetail, selectedMapId);
}

function takenColorsInRoom(room: RoomView): Set<ArmyColorId> {
  const set = new Set<ArmyColorId>();
  for (const s of room.slots) {
    if (!s.playerId || s.playerId === meId) continue;
    if (isArmyColorId(s.color)) set.add(s.color);
  }
  return set;
}

function closeColorMenus() {
  for (const node of slotListEl.querySelectorAll(".color-menu.open")) {
    node.classList.remove("open");
  }
}

function renderRoomStage() {
  const room = myRoom();
  if (!room) {
    slotListEl.innerHTML = "";
    slotListEl.append(el("p", "lead", joiningRoom ? "Подключение…" : "Ожидание комнаты…"));
    renderDetail(roomDetail, selectedMapId);
    return;
  }
  selectedMapId = room.mapId;
  selectedRoomId = room.id;
  const meta = mapMeta(room.mapId);
  const taken = takenColorsInRoom(room);
  slotListEl.innerHTML = "";

  const head = el("div", "wc3-slot-head");
  head.append(
    el("span", undefined, "Игрок"),
    el("span", undefined, "Команда"),
    el("span", undefined, "Цвет"),
  );
  slotListEl.appendChild(head);

  for (const slot of room.slots) {
    const mine = slot.playerId === meId;
    const row = el("div", `wc3-slot-row${mine ? " mine" : ""}`);

    const playerSelect = document.createElement("select");
    playerSelect.className = "wc3-dd wc3-dd-player";
    playerSelect.disabled = true;
    const playerOpt = document.createElement("option");
    if (slot.playerId) {
      playerOpt.textContent =
        (slot.username || slot.playerId.slice(0, 8)) + (slot.ready ? " ✓" : "");
    } else {
      playerOpt.textContent = "Открытый слот";
    }
    playerSelect.appendChild(playerOpt);

    const teamSelect = document.createElement("select");
    teamSelect.className = "wc3-dd wc3-dd-team";
    teamSelect.disabled = !mine;
    const teamCount = Math.max(meta?.players ?? 2, 2);
    for (let t = 1; t <= teamCount; t++) {
      const opt = document.createElement("option");
      opt.value = String(t);
      opt.textContent = `Команда ${t}`;
      if (t === slot.index + 1) opt.selected = true;
      teamSelect.appendChild(opt);
    }
    teamSelect.title = "Смена команды — заглушка";

    const colorWrap = el("div", "color-dd");
    const colorBtn = el("button", "color-dd-btn") as HTMLButtonElement;
    colorBtn.type = "button";
    colorBtn.disabled = !mine || !slot.playerId;
    const fill =
      slot.color && isArmyColorId(slot.color)
        ? getArmyColor(slot.color).fill
        : "transparent";
    colorBtn.style.background = fill;
    colorBtn.title =
      slot.color && isArmyColorId(slot.color)
        ? getArmyColor(slot.color).label
        : "Цвет";
    const menu = el("div", "color-menu");
    for (const color of ARMY_COLORS) {
      const opt = el("button", "color-menu-item") as HTMLButtonElement;
      opt.type = "button";
      opt.style.background = color.fill;
      opt.title = color.label;
      opt.disabled = taken.has(color.id) && color.id !== slot.color;
      opt.addEventListener("pointerdown", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (opt.disabled || !sdk || !mine) return;
        closeColorMenus();
        sdk.lobby.send("set_color", { color: color.id });
      });
      menu.appendChild(opt);
    }
    colorBtn.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (colorBtn.disabled) return;
      const open = menu.classList.contains("open");
      closeColorMenus();
      if (!open) menu.classList.add("open");
    });
    colorWrap.append(colorBtn, menu);

    row.append(playerSelect, teamSelect, colorWrap);
    slotListEl.appendChild(row);
  }

  renderDetail(roomDetail, room.mapId);
  readyBtn.textContent = myReady ? "Отменить готовность" : "Начать игру";
  readyBtn.classList.toggle("ready-on", myReady);
  if (meta) {
    const need = meta.allowIncompleteStart
      ? `≥${meta.minPlayersToStart}`
      : `${meta.players}`;
    setRoomStatus(
      myReady
        ? `Готовы. Старт при ${need}/${meta.players} и готовности всех.`
        : `Когда будете готовы — «Начать игру» (${room.filled}/${meta.players}).`,
    );
  }
}

function showBrowseStage(force = false) {
  if (lobbyStage !== "browse") {
    stageBrowse.classList.remove("hidden");
    stageRoom.classList.add("hidden");
    lobbyLead.textContent = "Каталог карт: кликните по комнате, чтобы войти.";
    lobbyStage = "browse";
    lastBrowseFp = "";
  }
  if (force) lastBrowseFp = "";
  renderBrowse();
}

function showRoomStage(force = false) {
  if (lobbyStage !== "room") {
    stageBrowse.classList.add("hidden");
    stageRoom.classList.remove("hidden");
  lobbyLead.textContent = "Комната: цвет, команда (заглушка) и старт.";
    lobbyStage = "room";
    lastRoomFp = "";
  }
  const fp = `${roomsFingerprint()}::${myRoomId}::${myColor}::${myReady ? 1 : 0}::${joiningRoom ? 1 : 0}`;
  if (!force && fp === lastRoomFp) return;
  lastRoomFp = fp;
  renderRoomStage();
}

function syncLobbyStage() {
  if (myRoomId || joiningRoom) showRoomStage();
  else showBrowseStage();
}

function appendChat(username: string, text: string) {
  const line = el("div", "chat-line");
  line.append(el("strong", undefined, `${username}: `), document.createTextNode(text));
  chatLog.appendChild(line);
  chatLog.scrollTop = chatLog.scrollHeight;
}

function showLobby() {
  myRoomId = null;
  joiningRoom = false;
  myReady = false;
  lobbyStage = null;
  lastBrowseFp = "";
  lastRoomFp = "";
  chatLog.innerHTML = "";
  lobbyScreen.classList.remove("hidden");
  matchScreen.classList.add("hidden");
  overlay.classList.add("hidden");
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  syncLobbyStage();
}

function showMatch() {
  lobbyScreen.classList.add("hidden");
  matchScreen.classList.remove("hidden");
  overlay.classList.add("hidden");
}

function playerColor(playerId: string): string {
  if (!sim) return "#888";
  return getArmyColor(sim.colorByPlayer[playerId] || "red").fill;
}

function drawField() {
  if (!sim || !ctx2d) return;
  const map = sim.map;
  canvas.width = map.width * CELL;
  canvas.height = map.height * CELL;
  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      const blocked = map.tiles[y][x] !== ".";
      ctx2d.fillStyle = blocked ? "#1a2214" : "#314226";
      ctx2d.fillRect(x * CELL, y * CELL, CELL, CELL);
      ctx2d.strokeStyle = "rgba(0,0,0,0.2)";
      ctx2d.strokeRect(x * CELL, y * CELL, CELL, CELL);
    }
  }
  const zone = map.zones[map.outcome.zone];
  if (zone) {
    ctx2d.fillStyle = "rgba(241, 196, 15, 0.28)";
    ctx2d.fillRect(zone.x * CELL, zone.y * CELL, zone.w * CELL, zone.h * CELL);
  }
  for (const unit of sim.units) {
    const ownerId =
      Object.entries(sim.slotByPlayer).find(([, slot]) => slot === unit.ownerSlot)?.[0] ||
      "";
    const fill = playerColor(ownerId);
    const cx = unit.x * CELL + CELL / 2;
    const cy = unit.y * CELL + CELL / 2;
    ctx2d.beginPath();
    ctx2d.arc(cx, cy, CELL * 0.32, 0, Math.PI * 2);
    ctx2d.fillStyle = fill;
    ctx2d.fill();
    ctx2d.lineWidth = selectedUnits.has(unit.id) ? 3 : 1;
    ctx2d.strokeStyle = selectedUnits.has(unit.id) ? "#fff" : "#000";
    ctx2d.stroke();
  }
}

function loop() {
  drawField();
  raf = requestAnimationFrame(loop);
}

function cellFromEvent(ev: MouseEvent): { x: number; y: number } | null {
  if (!sim) return null;
  const rect = canvas.getBoundingClientRect();
  const x = Math.floor(((ev.clientX - rect.left) / rect.width) * sim.map.width);
  const y = Math.floor(((ev.clientY - rect.top) / rect.height) * sim.map.height);
  if (x < 0 || y < 0 || x >= sim.map.width || y >= sim.map.height) return null;
  return { x, y };
}

function mySlot(): number | null {
  if (!sim) return null;
  return sim.slotByPlayer[meId] ?? null;
}

function startSim(bootstrap: MatchBootstrap) {
  const map = getMap(bootstrap.mapId);
  sim = createSim(map, bootstrap);
  expectTick = 0;
  reported = false;
  desynced = false;
  selectedUnits.clear();
  matchTitle.textContent = map.title;
  matchGoal.textContent = map.goalText;
  setMatchStatus("Ожидание готовности…");
  matchTick.textContent = "";
  showMatch();
  if (raf) cancelAnimationFrame(raf);
  loop();
  pendingBootstrap = null;
  sdk?.match.send("ready", {});
}

function showResult(kind: "win" | "lose" | "draw" | "desync", text: string) {
  overlay.classList.remove("hidden");
  overlayCard.className = `overlay-card ${kind === "win" ? "win" : kind === "lose" ? "lose" : ""}`;
  overlayTitle.textContent =
    kind === "win"
      ? "Победа"
      : kind === "lose"
        ? "Поражение"
        : kind === "draw"
          ? "Ничья"
          : "Рассинхрон";
  overlayText.textContent = text;
}

function handleOutcome() {
  if (!sim?.outcome || reported) return;
  reported = true;
  const mine = sim.outcome.results[meId] || "draw";
  const reason = sim.outcome.reason;
  const text =
    reason === "deadline"
      ? "Время вышло."
      : reason === "zone_reached"
        ? "Финишная зона достигнута."
        : reason === "first_to_zone"
          ? "Центральная зона занята."
          : reason === "simultaneous"
            ? "Обе стороны достигли цели одновременно."
            : reason;
  showResult(mine, text);
  sdk?.match.send("result", {
    tick: sim.outcome.tick,
    fingerprint: outcomeFingerprint(sim.outcome),
  });
}

function onTickPacket(packet: TickPacket) {
  if (!sim || desynced) return;
  if (packet.n !== expectTick + 1) {
    desynced = true;
    setMatchStatus("Потеря синхронизации");
    showResult("desync", `Ожидали тик ${expectTick + 1}, получили ${packet.n}`);
    return;
  }
  try {
    applyTickPacket(sim, packet);
    expectTick = packet.n;
    matchTick.textContent = `Тик ${sim.tick} / ${sim.map.outcome.deadlineTick}`;
    setMatchStatus("Идёт бой");
    handleOutcome();
  } catch (err) {
    desynced = true;
    setMatchStatus("Потеря синхронизации");
    showResult("desync", err instanceof Error ? err.message : String(err));
  }
}

function bindCanvas() {
  canvas.addEventListener("contextmenu", (ev) => ev.preventDefault());
  canvas.addEventListener("mousedown", (ev) => {
    if (!sim || sim.outcome || desynced || !sdk) return;
    const cell = cellFromEvent(ev);
    if (!cell) return;
    const slot = mySlot();
    if (slot == null) return;

    if (ev.button === 0) {
      const hit = sim.units.find(
        (u) => u.x === cell.x && u.y === cell.y && u.ownerSlot === slot,
      );
      if (hit) {
        if (!ev.shiftKey) selectedUnits.clear();
        selectedUnits.add(hit.id);
        drawField();
        return;
      }
      if (selectedUnits.size > 0) {
        sdk.match.send("move", {
          unitIds: [...selectedUnits],
          x: cell.x,
          y: cell.y,
        });
      }
      return;
    }

    if (ev.button === 2 && selectedUnits.size > 0) {
      sdk.match.send("move", {
        unitIds: [...selectedUnits],
        x: cell.x,
        y: cell.y,
      });
    }
  });
}

function applyLobbyState(raw: unknown) {
  if (!raw || typeof raw !== "object") return;
  const state = raw as {
    maps?: LobbyMapMeta[];
    rooms?: RoomView[];
  };
  if (Array.isArray(state.maps) && state.maps.length) {
    catalogMaps = state.maps;
  }
  ingestRooms(state.rooms);

  const mine = rooms.find((r) => r.slots.some((s) => s.playerId === meId));
  if (mine) {
    myRoomId = mine.id;
    joiningRoom = false;
    selectedRoomId = mine.id;
    selectedMapId = mine.mapId;
    const slot = mine.slots.find((s) => s.playerId === meId);
    if (slot && isArmyColorId(slot.color)) myColor = slot.color;
    myReady = slot?.ready === true;
  } else if (!joiningRoom) {
    myRoomId = null;
    myReady = false;
  }

  if (
    selectedRoomId &&
    !selectedRoomId.startsWith("local:") &&
    !rooms.some((r) => r.id === selectedRoomId) &&
    !joiningRoom
  ) {
    selectedRoomId = null;
  }

  syncLobbyStage();
}

async function ensureLobby() {
  if (!sdk) throw new Error("SDK unavailable");
  if (!lobbyConnected) {
    await sdk.lobby.join();
    lobbyConnected = true;
  }
  if (lobbyHandlersBound) {
    const initial = sdk.lobby.getState?.();
    if (initial) applyLobbyState(initial);
    return;
  }
  lobbyHandlersBound = true;
  sdk.lobby.onState((state) => applyLobbyState(state));
  const initial = sdk.lobby.getState?.();
  if (initial) applyLobbyState(initial);
  sdk.lobby.onMessage((type, payload) => {
    const body =
      payload && typeof payload === "object"
        ? (payload as Record<string, unknown>)
        : {};
    if (type === "lobby_hello") {
      if (Array.isArray(body.maps)) catalogMaps = body.maps as LobbyMapMeta[];
      ingestRooms(body.rooms);
      if (typeof body.roomId === "string") myRoomId = body.roomId;
      syncLobbyStage();
      return;
    }
    if (type === "join_ok") {
      joiningRoom = false;
      const roomId = typeof body.roomId === "string" ? body.roomId : null;
      const mapId = typeof body.mapId === "string" ? body.mapId : selectedMapId;
      myRoomId = roomId;
      selectedRoomId = roomId;
      if (mapId) selectedMapId = mapId;
      if (isArmyColorId(body.color)) myColor = body.color;
      myReady = false;
      if (roomId && mapId) ensureLocalRoomStub(mapId, roomId);
      chatLog.innerHTML = "";
      setLobbyStatus("Вы в комнате");
      syncLobbyStage();
      return;
    }
    if (type === "join_err") {
      joiningRoom = false;
      myRoomId = null;
      selectedRoomId = null;
      setLobbyStatus(String(body.message || "Не удалось войти в комнату"));
      syncLobbyStage();
      return;
    }
    if (type === "leave_ok") {
      joiningRoom = false;
      myRoomId = null;
      myReady = false;
      chatLog.innerHTML = "";
      setLobbyStatus("Вы вышли из комнаты");
      syncLobbyStage();
      return;
    }
    if (type === "color_ok" && isArmyColorId(body.color)) {
      myColor = body.color;
      myReady = false;
      syncLobbyStage();
      return;
    }
    if (type === "color_err") {
      setRoomStatus(String(body.message || "Цвет недоступен"));
      syncLobbyStage();
      return;
    }
    if (type === "ready_err") {
      setRoomStatus(String(body.message || "Не удалось изменить готовность"));
      return;
    }
    if (type === "room_chat") {
      const name = String(body.username || body.playerId || "?");
      const text = String(body.text || "");
      if (text) appendChat(name, text);
    }
  });
  sdk.lobby.onMatchStarting((info) => {
    myRoomId = null;
    joiningRoom = false;
    myReady = false;
    const data =
      info && typeof info === "object" && "data" in info
        ? ((info as { data?: Record<string, unknown> }).data ?? null)
        : null;
    pendingBootstrap =
      readBootstrap(data) || readBootstrap(sdk?.match.getMatchData());
    bindMatch();
    showMatch();
    matchTitle.textContent = pendingBootstrap
      ? getMap(pendingBootstrap.mapId).title
      : "Матч";
    matchGoal.textContent = pendingBootstrap
      ? getMap(pendingBootstrap.mapId).goalText
      : "";
    setMatchStatus("Подключение к матчу…");
    return undefined;
  });
}

function readBootstrap(data: Record<string, unknown> | null | undefined): MatchBootstrap | null {
  if (!data) return null;
  const mapId = typeof data.mapId === "string" ? data.mapId : "";
  if (!mapId) return null;
  const slotsRaw = Array.isArray(data.slots) ? data.slots : [];
  const slots: MatchSlot[] = [];
  for (const raw of slotsRaw) {
    if (!raw || typeof raw !== "object") continue;
    const s = raw as Record<string, unknown>;
    if (typeof s.playerId !== "string") continue;
    if (!Number.isInteger(s.slot)) continue;
    if (!isArmyColorId(s.color)) continue;
    slots.push({
      playerId: s.playerId,
      slot: s.slot as number,
      color: s.color,
    });
  }
  if (!slots.length) return null;
  return { mapId, slots };
}

let matchBound = false;
function bindMatch() {
  if (!sdk || matchBound) return;
  matchBound = true;
  sdk.match.onMessage((type, payload) => {
    if (type === "tick" && payload && typeof payload === "object") {
      onTickPacket(payload as TickPacket);
      return;
    }
    if (type === "match_start") {
      setMatchStatus("Идёт бой");
      return;
    }
    if (type === "match_hello" && !sim) {
      const fromHello = readBootstrap(
        payload && typeof payload === "object"
          ? (payload as Record<string, unknown>)
          : null,
      );
      const bootstrap =
        fromHello ||
        pendingBootstrap ||
        readBootstrap(sdk?.match.getMatchData());
      if (bootstrap) startSim(bootstrap);
      else setMatchStatus("Нет данных матча");
    }
  });
  sdk.match.onEnded((reason) => {
    if (!reported) {
      showResult("desync", `Матч завершён: ${reason}`);
    }
  });
}

leaveRoomBtn.addEventListener("click", () => {
  sdk?.lobby.send("leave_room", {});
});

readyBtn.addEventListener("click", () => {
  if (!sdk || !myRoomId) return;
  sdk.lobby.send("set_ready", { ready: !myReady });
});

chatForm.addEventListener("submit", (ev) => {
  ev.preventDefault();
  const text = chatInput.value.trim();
  if (!text || !sdk) return;
  sdk.lobby.send("chat", { text });
  chatInput.value = "";
});

backLobbyBtn.addEventListener("click", async () => {
  try {
    await sdk?.match.leave();
  } catch {
    /* ignore */
  }
  sim = null;
  expectTick = 0;
  reported = false;
  desynced = false;
  pendingBootstrap = null;
  selectedUnits.clear();
  lobbyConnected = false;
  showLobby();
  setLobbyStatus("Снова в лобби");
  try {
    await ensureLobby();
  } catch (err) {
    setLobbyStatus(err instanceof Error ? err.message : String(err));
  }
});

document.addEventListener("pointerdown", (ev) => {
  const t = ev.target;
  if (t instanceof Element && t.closest(".color-dd")) return;
  closeColorMenus();
});

bindCanvas();
showLobby();

async function boot() {
  if (!window.PlatformSDK) {
    setLobbyStatus("SDK платформы недоступен");
    return;
  }
  try {
    sdk = await window.PlatformSDK.init();
    const me = await sdk.getPlayer();
    meId = me.id;
    await ensureLobby();
    setLobbyStatus("Выберите набор карты");
  } catch (err) {
    setLobbyStatus(err instanceof Error ? err.message : String(err));
  }
}

void boot();
