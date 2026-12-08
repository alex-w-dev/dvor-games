import "./style.css";
import { BattleFieldView } from "./battleFieldView";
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
import { startViewportWatch } from "./viewport";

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
const CAM_SPEED = 14;
const EDGE_SCROLL_PX = 28;
const ZOOM_MIN = 0.45;
const ZOOM_MAX = 2.2;
const ZOOM_STEP = 1.12;
const app = document.querySelector("#app");
if (!app) throw new Error("#app missing");

const isEditableTarget = (t: EventTarget | null) =>
  t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement;

const blockBrowserChrome = (e: Event) => {
  if (isEditableTarget(e.target)) return;
  e.preventDefault();
};
document.addEventListener("contextmenu", blockBrowserChrome);
document.addEventListener("dragstart", blockBrowserChrome);
document.addEventListener("selectstart", blockBrowserChrome);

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
/** Рамка выделения ЛКМ (как в Warcraft III). */
let boxDrag: {
  pointerId: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  shift: boolean;
  moved: boolean;
} | null = null;
const BOX_CLICK_PX = 6;
const MAX_PORTRAITS = 12;
/** Камера в мировых пикселях (левый верх видимой области). */
let camX = 0;
let camY = 0;
let camZoom = 1;
let viewW = 1;
let viewH = 1;
const camKeys = new Set<string>();
let camPan: {
  pointerId: number;
  lastX: number;
  lastY: number;
} | null = null;
/** Курсор внутри окна матча (для edge-scroll по краю экрана). */
let pointerInMatch = false;
let pointerClientX = 0;
let pointerClientY = 0;
let reported = false;
let expectTick = 0;
let desynced = false;
let raf = 0;
let pendingBootstrap: MatchBootstrap | null = null;
let lobbyStage: "browse" | "room" | null = null;
let lastBrowseFp = "";
let lastRoomFp = "";
let stageBusy = false;
let stageWanted: "browse" | "room" | null = null;
const LOG_FRAME_EXIT_MS = 450;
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

const lobbyScreen = el("section", "screen lobby-screen");
const matchScreen = el("section", "screen match-screen hidden");
root.append(lobbyScreen, matchScreen);

lobbyScreen.innerHTML = `
  <div class="lobby-stage" id="stage-browse">
    <div class="log-frame log-frame--left">
      <div class="log-frame__body lobby-left">
        <div class="map-list" id="map-list"></div>
      </div>
    </div>
    <aside class="log-frame log-frame--right">
      <div class="log-frame__body lobby-right" id="browse-detail"></div>
    </aside>
  </div>
  <div class="lobby-stage hidden" id="stage-room">
    <div class="log-frame log-frame--left">
      <div class="log-frame__body lobby-left room-panel">
        <div class="wc3-slots" id="slot-list"></div>
        <div class="room-chat">
          <div class="chat-log" id="chat-log"></div>
          <form class="chat-form" id="chat-form">
            <input id="chat-input" maxlength="200" placeholder="Сообщение…" autocomplete="off" />
            <button type="submit" class="ghost">↵</button>
          </form>
        </div>
      </div>
    </div>
    <div class="log-frame log-frame--right">
      <div class="log-frame__body lobby-right room-side">
        <aside id="room-detail"></aside>
        <div class="room-actions-col">
          <button type="button" class="primary" id="ready-btn">Начать игру</button>
          <button type="button" class="ghost" id="leave-room">Отмена</button>
        </div>
      </div>
    </div>
  </div>
  <p class="hint-bar" id="lobby-status"></p>
`;

matchScreen.innerHTML = `
  <div class="field-wrap"><div id="field-host"></div></div>
  <header class="match-topbar">
    <div class="match-topbar__left">
      <h1 id="match-title">Матч</h1>
      <p class="lead" id="match-goal"></p>
    </div>
    <div class="match-topbar__right">
      <p class="status" id="match-status"></p>
      <p class="status" id="match-tick"></p>
    </div>
  </header>
  <footer class="wc3-console">
    <div class="wc3-panel wc3-panel--minimap">
      <canvas id="minimap" width="160" height="160"></canvas>
    </div>
    <div class="wc3-panel wc3-panel--info">
      <div class="sel-portraits" id="sel-portraits"></div>
      <div class="sel-detail" id="sel-detail">
        <div class="sel-empty" id="sel-empty">Нет выделения</div>
        <div class="sel-body hidden" id="sel-body">
          <div class="sel-name" id="sel-name"></div>
          <div class="sel-meta" id="sel-meta"></div>
        </div>
      </div>
    </div>
    <div class="wc3-panel wc3-panel--commands">
      <div class="cmd-grid" id="cmd-grid"></div>
    </div>
  </footer>
`;

const overlay = el("div", "overlay hidden");
overlay.innerHTML = `<div class="overlay-card" id="overlay-card"><h2 id="overlay-title"></h2><p id="overlay-text"></p><button type="button" class="primary" id="back-lobby">В лобби</button></div>`;
root.appendChild(overlay);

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
const lobbyStatus = lobbyScreen.querySelector("#lobby-status") as HTMLParagraphElement;
const matchTitle = matchScreen.querySelector("#match-title") as HTMLHeadingElement;
const matchGoal = matchScreen.querySelector("#match-goal") as HTMLParagraphElement;
const matchStatus = matchScreen.querySelector("#match-status") as HTMLParagraphElement;
const matchTick = matchScreen.querySelector("#match-tick") as HTMLParagraphElement;
const fieldHost = matchScreen.querySelector("#field-host") as HTMLDivElement;
const battleView = new BattleFieldView(CELL);
let fieldUnbind: (() => void) | null = null;
const fieldCanvas = () => battleView.canvas;
const minimap = matchScreen.querySelector("#minimap") as HTMLCanvasElement;
const minimapCtx = minimap.getContext("2d");
if (!minimapCtx) throw new Error("minimap unsupported");
const selPortraits = matchScreen.querySelector("#sel-portraits") as HTMLDivElement;
const selEmpty = matchScreen.querySelector("#sel-empty") as HTMLDivElement;
const selBody = matchScreen.querySelector("#sel-body") as HTMLDivElement;
const selName = matchScreen.querySelector("#sel-name") as HTMLDivElement;
const selMeta = matchScreen.querySelector("#sel-meta") as HTMLDivElement;
const cmdGrid = matchScreen.querySelector("#cmd-grid") as HTMLDivElement;
const overlayCard = overlay.querySelector("#overlay-card") as HTMLDivElement;
const overlayTitle = overlay.querySelector("#overlay-title") as HTMLHeadingElement;
const overlayText = overlay.querySelector("#overlay-text") as HTMLParagraphElement;
const backLobbyBtn = overlay.querySelector("#back-lobby") as HTMLButtonElement;

type PendingOrder = "move" | null;
let pendingOrder: PendingOrder = null;

type CmdDef = {
  id: "move" | "stop";
  label: string;
  hotkey: string;
  icon: string;
};

const UNIT_COMMANDS: CmdDef[] = [
  {
    id: "move",
    label: "Движение",
    hotkey: "M",
    icon: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 3l6 6h-4v5h-4V9H6l6-6zm-5 14h10v2H7v-2z"/></svg>`,
  },
  {
    id: "stop",
    label: "Стоп",
    hotkey: "S",
    icon: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1" fill="currentColor"/></svg>`,
  },
];
const CMD_SLOTS = 12;

function setLobbyStatus(text: string) {
  lobbyStatus.textContent = text;
}

function setMatchStatus(text: string) {
  matchStatus.textContent = text;
}

function setPendingOrder(next: PendingOrder) {
  pendingOrder = next;
  matchScreen.classList.toggle("order-move", next === "move");
  syncCommandUi();
}

function selectedUnitList() {
  if (!sim) return [];
  return sim.units.filter((u) => selectedUnits.has(u.id));
}

function syncSelectionUi() {
  if (!sim) {
    selPortraits.replaceChildren();
    selEmpty.classList.remove("hidden");
    selBody.classList.add("hidden");
    syncCommandUi();
    return;
  }
  const units = selectedUnitList();
  selPortraits.replaceChildren();
  for (const unit of units.slice(0, MAX_PORTRAITS)) {
    const ownerId =
      Object.entries(sim.slotByPlayer).find(([, slot]) => slot === unit.ownerSlot)?.[0] ||
      "";
    const typeName = sim.map.unitTypes[unit.type]?.name ?? unit.type;
    const btn = el("button", "sel-portrait");
    btn.type = "button";
    btn.title = typeName;
    btn.style.setProperty("--army", playerColor(ownerId));
    btn.innerHTML = `<span class="sel-portrait__glyph">${typeName.slice(0, 1)}</span>`;
    btn.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.shiftKey) {
        if (selectedUnits.has(unit.id) && selectedUnits.size > 1) {
          selectedUnits.delete(unit.id);
        } else {
          selectedUnits.add(unit.id);
        }
      } else {
        selectedUnits.clear();
        selectedUnits.add(unit.id);
      }
      syncSelectionUi();
    });
    selPortraits.appendChild(btn);
  }

  if (units.length === 0) {
    selEmpty.classList.remove("hidden");
    selBody.classList.add("hidden");
  } else {
    selEmpty.classList.add("hidden");
    selBody.classList.remove("hidden");
    if (units.length === 1) {
      const u = units[0];
      const type = sim.map.unitTypes[u.type];
      selName.textContent = type?.name ?? u.type;
      selMeta.textContent = `Скорость ${type?.speed ?? "—"} · клетка ${u.x},${u.y}`;
    } else {
      const types = new Map<string, number>();
      for (const u of units) {
        const name = sim.map.unitTypes[u.type]?.name ?? u.type;
        types.set(name, (types.get(name) ?? 0) + 1);
      }
      selName.textContent = `Отряд · ${units.length}`;
      selMeta.textContent = [...types.entries()]
        .map(([name, n]) => `${name} ×${n}`)
        .join(" · ");
    }
  }
  syncCommandUi();
}

function syncCommandUi() {
  const hasSel = selectedUnits.size > 0;
  for (const btn of cmdGrid.querySelectorAll<HTMLButtonElement>(".cmd-btn[data-cmd]")) {
    const id = btn.dataset.cmd;
    btn.disabled = !hasSel;
    btn.classList.toggle("active", hasSel && id === pendingOrder);
  }
}

function bindCommandGrid() {
  cmdGrid.replaceChildren();
  for (let i = 0; i < CMD_SLOTS; i++) {
    const def = UNIT_COMMANDS[i];
    const btn = el("button", def ? "cmd-btn" : "cmd-btn cmd-btn--empty");
    btn.type = "button";
    if (!def) {
      btn.disabled = true;
      cmdGrid.appendChild(btn);
      continue;
    }
    btn.dataset.cmd = def.id;
    btn.title = `${def.label} (${def.hotkey})`;
    btn.innerHTML = `<span class="cmd-btn__icon">${def.icon}</span><span class="cmd-btn__key">${def.hotkey}</span>`;
    btn.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (btn.disabled || selectedUnits.size === 0) return;
      if (def.id === "move") {
        setPendingOrder(pendingOrder === "move" ? null : "move");
        return;
      }
      if (def.id === "stop") {
        setPendingOrder(null);
        issueStop();
      }
    });
    cmdGrid.appendChild(btn);
  }
  syncCommandUi();
}

function worldSize() {
  if (!sim) return { w: 1, h: 1 };
  return { w: sim.map.width * CELL, h: sim.map.height * CELL };
}

function visibleWorldSize() {
  return { w: viewW / camZoom, h: viewH / camZoom };
}

function clampCamera() {
  const { w, h } = worldSize();
  const vis = visibleWorldSize();
  const maxX = Math.max(0, w - vis.w);
  const maxY = Math.max(0, h - vis.h);
  camX = Math.min(maxX, Math.max(0, camX));
  camY = Math.min(maxY, Math.max(0, camY));
}

function centerCameraOn(worldX: number, worldY: number) {
  const vis = visibleWorldSize();
  camX = worldX - vis.w / 2;
  camY = worldY - vis.h / 2;
  clampCamera();
}

function setCamZoom(next: number, anchorScreenX?: number, anchorScreenY?: number) {
  const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
  if (z === camZoom) {
    clampCamera();
    return;
  }
  const canvas = fieldCanvas();
  const rect = canvas?.getBoundingClientRect();
  const sx =
    !rect || anchorScreenX == null || rect.width <= 0
      ? viewW / 2
      : ((anchorScreenX - rect.left) / rect.width) * viewW;
  const sy =
    !rect || anchorScreenY == null || rect.height <= 0
      ? viewH / 2
      : ((anchorScreenY - rect.top) / rect.height) * viewH;
  const worldX = camX + sx / camZoom;
  const worldY = camY + sy / camZoom;
  camZoom = z;
  camX = worldX - sx / camZoom;
  camY = worldY - sy / camZoom;
  clampCamera();
}

function focusCameraOnOwnUnits() {
  if (!sim) return;
  const slot = mySlot();
  const units =
    slot == null ? sim.units : sim.units.filter((u) => u.ownerSlot === slot);
  if (units.length === 0) {
    camX = 0;
    camY = 0;
    clampCamera();
    return;
  }
  let sx = 0;
  let sy = 0;
  for (const u of units) {
    sx += u.x * CELL + CELL / 2;
    sy += u.y * CELL + CELL / 2;
  }
  centerCameraOn(sx / units.length, sy / units.length);
}

function resizeFieldCanvas() {
  battleView.resize();
  const size = battleView.size;
  viewW = size.w;
  viewH = size.h;
  clampCamera();
}

function updateCamera() {
  if (!sim) return;
  let dx = 0;
  let dy = 0;
  if (camKeys.has("arrowleft")) dx -= 1;
  if (camKeys.has("arrowright")) dx += 1;
  if (camKeys.has("arrowup")) dy -= 1;
  if (camKeys.has("arrowdown")) dy += 1;
  // Как в WC3: край экрана, а не край «поля карты» под UI.
  if (pointerInMatch && !boxDrag && !camPan && !pendingOrder) {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (pointerClientX <= EDGE_SCROLL_PX) dx -= 1;
    if (pointerClientX >= w - EDGE_SCROLL_PX) dx += 1;
    if (pointerClientY <= EDGE_SCROLL_PX) dy -= 1;
    if (pointerClientY >= h - EDGE_SCROLL_PX) dy += 1;
  }
  if (dx !== 0 || dy !== 0) {
    const len = Math.hypot(dx, dy) || 1;
    const step = CAM_SPEED / camZoom;
    camX += (dx / len) * step;
    camY += (dy / len) * step;
    clampCamera();
  }
}

function drawMinimap() {
  if (!sim || !minimapCtx) return;
  const map = sim.map;
  const pad = 2;
  const cell = Math.max(
    1,
    Math.floor(
      Math.min(
        (minimap.clientWidth - pad * 2) / map.width,
        (minimap.clientHeight - pad * 2) / map.height,
      ),
    ),
  );
  const w = map.width * cell;
  const h = map.height * cell;
  if (minimap.width !== w || minimap.height !== h) {
    minimap.width = w;
    minimap.height = h;
  }
  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      const blocked = map.tiles[y][x] !== ".";
      minimapCtx.fillStyle = blocked ? "#1a2214" : "#3a4d2c";
      minimapCtx.fillRect(x * cell, y * cell, cell, cell);
    }
  }
  const zone = map.zones[map.outcome.zone];
  if (zone) {
    minimapCtx.fillStyle = "rgba(241, 196, 15, 0.4)";
    minimapCtx.fillRect(zone.x * cell, zone.y * cell, zone.w * cell, zone.h * cell);
  }
  for (const unit of sim.units) {
    const ownerId =
      Object.entries(sim.slotByPlayer).find(([, slot]) => slot === unit.ownerSlot)?.[0] ||
      "";
    const cx = unit.x * cell + cell / 2;
    const cy = unit.y * cell + cell / 2;
    const r = Math.max(1.5, cell * 0.35);
    minimapCtx.beginPath();
    minimapCtx.arc(cx, cy, r, 0, Math.PI * 2);
    minimapCtx.fillStyle = playerColor(ownerId);
    minimapCtx.fill();
    if (selectedUnits.has(unit.id)) {
      minimapCtx.lineWidth = 1.5;
      minimapCtx.strokeStyle = "#fff";
      minimapCtx.stroke();
    }
  }
  const scaleX = w / (map.width * CELL);
  const scaleY = h / (map.height * CELL);
  const vis = visibleWorldSize();
  minimapCtx.strokeStyle = "rgba(255, 255, 255, 0.85)";
  minimapCtx.lineWidth = 1;
  minimapCtx.strokeRect(
    camX * scaleX + 0.5,
    camY * scaleY + 0.5,
    Math.max(2, vis.w * scaleX - 1),
    Math.max(2, vis.h * scaleY - 1),
  );
}

/** CSS-бокс миникарты квадратный, bitmap карты — с letterbox (object-fit: contain). */
function minimapContentRect(): {
  left: number;
  top: number;
  width: number;
  height: number;
} | null {
  const rect = minimap.getBoundingClientRect();
  const bw = minimap.width;
  const bh = minimap.height;
  if (rect.width <= 0 || rect.height <= 0 || bw <= 0 || bh <= 0) return null;
  const scale = Math.min(rect.width / bw, rect.height / bh);
  const width = bw * scale;
  const height = bh * scale;
  return {
    left: rect.left + (rect.width - width) / 2,
    top: rect.top + (rect.height - height) / 2,
    width,
    height,
  };
}

function minimapCellFromEvent(
  ev: PointerEvent,
  opts?: { clamp?: boolean },
): { x: number; y: number } | null {
  if (!sim) return null;
  const content = minimapContentRect();
  if (!content) return null;
  let nx = (ev.clientX - content.left) / content.width;
  let ny = (ev.clientY - content.top) / content.height;
  if (opts?.clamp) {
    nx = Math.min(1, Math.max(0, nx));
    ny = Math.min(1, Math.max(0, ny));
  } else if (nx < 0 || ny < 0 || nx > 1 || ny > 1) {
    return null;
  }
  const x = Math.min(sim.map.width - 1, Math.max(0, Math.floor(nx * sim.map.width)));
  const y = Math.min(sim.map.height - 1, Math.max(0, Math.floor(ny * sim.map.height)));
  return { x, y };
}

function centerCameraFromMinimap(ev: PointerEvent, clamp = false) {
  const cell = minimapCellFromEvent(ev, { clamp });
  if (!cell) return false;
  centerCameraOn(cell.x * CELL + CELL / 2, cell.y * CELL + CELL / 2);
  return true;
}

let minimapCamDrag = false;

function bindMinimap() {
  minimap.addEventListener("contextmenu", (ev) => ev.preventDefault());
  minimap.addEventListener("pointerdown", (ev) => {
    if (!sim || sim.outcome || desynced) return;
    if (ev.button === 0) {
      if (!centerCameraFromMinimap(ev)) return;
      minimapCamDrag = true;
      minimap.setPointerCapture(ev.pointerId);
      return;
    }
    if (ev.button === 2) {
      const cell = minimapCellFromEvent(ev);
      if (!cell || !sdk || selectedUnits.size === 0) return;
      setPendingOrder(null);
      issueMove(cell.x, cell.y);
    }
  });
  minimap.addEventListener("pointermove", (ev) => {
    if (!minimapCamDrag) return;
    centerCameraFromMinimap(ev, true);
  });
  const endMinimapDrag = (ev: PointerEvent) => {
    if (!minimapCamDrag) return;
    if (ev.button != null && ev.button !== 0 && ev.type === "pointerup") return;
    minimapCamDrag = false;
    if (minimap.hasPointerCapture(ev.pointerId)) {
      minimap.releasePointerCapture(ev.pointerId);
    }
  };
  minimap.addEventListener("pointerup", endMinimapDrag);
  minimap.addEventListener("pointercancel", endMinimapDrag);
  minimap.addEventListener("lostpointercapture", () => {
    minimapCamDrag = false;
  });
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
  if (!mapId) return;
  const meta = mapMeta(mapId);
  const full = getMap(mapId);
  if (!meta) return;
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
  if (myRoomId) return;

  const room =
    selectedRoomId && selectedMapId === mapId
      ? rooms.find((r) => r.id === selectedRoomId)
      : undefined;
  const pickingRoom = Boolean(selectedRoomId && selectedMapId === mapId);
  if (!pickingRoom) return;
  const need = mapNeed(mapId);
  const filled = room?.filled ?? 0;
  const roomFull = filled >= need;
  const mapRooms = roomsForMap(mapId);
  const roomIndex = mapRooms.findIndex((r) => r.id === selectedRoomId);
  const roomLabel =
    roomIndex >= 0 ? `Комната ${roomIndex + 1}` : "Комната";
  target.append(
    el("p", "meta-line", `${roomLabel}: ${filled} / ${need}`),
  );
  if (room) {
    for (const slot of room.slots) {
      if (!slot.playerId) continue;
      target.append(
        el(
          "p",
          "meta-line",
          slot.username || slot.playerId.slice(0, 8),
        ),
      );
    }
  } else {
    target.append(el("p", "meta-line", "Пока никого нет."));
  }
  const joinBtn = el("button", "primary join-btn") as HTMLButtonElement;
  joinBtn.type = "button";
  joinBtn.textContent = "Присоединиться";
  joinBtn.disabled = roomFull;
  joinBtn.addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
    if (!selectedMapId || !selectedRoomId || joinBtn.disabled) return;
    joinSelectedRoom(selectedMapId, selectedRoomId);
  });
  target.append(joinBtn);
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
  setLobbyStatus("");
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
    selectedRoomId ?? "",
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
    const joinBtn = target.closest(".room-join-btn");
    if (joinBtn instanceof HTMLButtonElement && mapListEl.contains(joinBtn)) {
      if (joinBtn.disabled) return;
      ev.preventDefault();
      const row = joinBtn.closest(".room-row");
      if (!(row instanceof HTMLElement)) return;
      const mapId = row.dataset.mapId;
      const roomId = row.dataset.roomId;
      if (!mapId || !roomId) return;
      selectedMapId = mapId;
      selectedRoomId = roomId;
      joinSelectedRoom(mapId, roomId);
      return;
    }
    const row = target.closest(".room-row");
    if (row instanceof HTMLElement && mapListEl.contains(row)) {
      ev.preventDefault();
      const mapId = row.dataset.mapId;
      const roomId = row.dataset.roomId;
      if (!mapId || !roomId) return;
      selectedMapId = mapId;
      selectedRoomId = roomId;
      lastBrowseFp = "";
      renderBrowse();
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
        const selected = room.id === selectedRoomId;
        const row = el(
          "div",
          `room-row${full ? " full" : ""}${selected ? " selected" : ""}`,
        );
        row.dataset.mapId = map.id;
        row.dataset.roomId = room.id;
        row.append(
          el(
            "span",
            "room-label",
            `комната ${index + 1} (${room.filled} / ${need})`,
          ),
        );
        const joinBtn = el("button", "room-join-btn") as HTMLButtonElement;
        joinBtn.type = "button";
        joinBtn.textContent = "Присоединиться";
        joinBtn.disabled = full;
        row.appendChild(joinBtn);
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

function closeSlotMenus() {
  for (const node of slotListEl.querySelectorAll(".color-menu.open, .team-menu.open")) {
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

    const teamWrap = el("div", "team-dd");
    const teamBtn = el("button", "wc3-dd team-dd-btn") as HTMLButtonElement;
    teamBtn.type = "button";
    teamBtn.disabled = !mine;
    teamBtn.title = "Смена команды — заглушка";
    const currentTeam = slot.index + 1;
    teamBtn.textContent = `Команда ${currentTeam}`;
    const teamMenu = el("div", "team-menu");
    const teamCount = Math.max(meta?.players ?? 2, 2);
    for (let t = 1; t <= teamCount; t++) {
      const opt = el("button", "team-menu-item") as HTMLButtonElement;
      opt.type = "button";
      opt.textContent = `Команда ${t}`;
      if (t === currentTeam) opt.classList.add("current");
      opt.addEventListener("pointerdown", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (!mine) return;
        closeSlotMenus();
        teamBtn.textContent = `Команда ${t}`;
        for (const item of teamMenu.querySelectorAll(".team-menu-item")) {
          item.classList.toggle("current", item === opt);
        }
      });
      teamMenu.appendChild(opt);
    }
    teamBtn.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (teamBtn.disabled) return;
      const open = teamMenu.classList.contains("open");
      closeSlotMenus();
      if (!open) teamMenu.classList.add("open");
    });
    teamWrap.append(teamBtn, teamMenu);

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
        closeSlotMenus();
        sdk.lobby.send("set_color", { color: color.id });
      });
      menu.appendChild(opt);
    }
    colorBtn.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (colorBtn.disabled) return;
      const open = menu.classList.contains("open");
      closeSlotMenus();
      if (!open) menu.classList.add("open");
    });
    colorWrap.append(colorBtn, menu);

    row.append(playerSelect, teamWrap, colorWrap);
    slotListEl.appendChild(row);
  }

  renderDetail(roomDetail, room.mapId);
  readyBtn.textContent = myReady ? "Отменить готовность" : "Начать игру";
  readyBtn.classList.toggle("ready-on", myReady);
}

function playLogFrameEnter(stageEl: HTMLElement) {
  for (const node of stageEl.querySelectorAll(".log-frame")) {
    if (!(node instanceof HTMLElement)) continue;
    node.classList.remove("log-frame--enter", "log-frame--exit");
    void node.offsetWidth;
    node.classList.add("log-frame--enter");
  }
}

function playLogFrameExit(stageEl: HTMLElement): Promise<void> {
  const frames = [...stageEl.querySelectorAll(".log-frame")].filter(
    (node): node is HTMLElement => node instanceof HTMLElement,
  );
  if (frames.length === 0) return Promise.resolve();

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      for (const node of frames) node.classList.remove("log-frame--exit");
      resolve();
    };

    let left = frames.length;
    for (const node of frames) {
      node.classList.remove("log-frame--enter", "log-frame--exit");
      void node.offsetWidth;
      const onEnd = (ev: AnimationEvent) => {
        if (ev.target !== node) return;
        node.removeEventListener("animationend", onEnd);
        left -= 1;
        if (left <= 0) finish();
      };
      node.addEventListener("animationend", onEnd);
      node.classList.add("log-frame--exit");
    }
    window.setTimeout(finish, LOG_FRAME_EXIT_MS + 80);
  });
}

function stageEl(stage: "browse" | "room"): HTMLElement {
  return stage === "browse" ? stageBrowse : stageRoom;
}

function paintLobbyStage(stage: "browse" | "room", force = false) {
  if (stage === "browse") {
    if (force) lastBrowseFp = "";
    renderBrowse();
    return;
  }
  const fp = `${roomsFingerprint()}::${myRoomId}::${myColor}::${myReady ? 1 : 0}::${joiningRoom ? 1 : 0}`;
  if (!force && fp === lastRoomFp) return;
  lastRoomFp = fp;
  renderRoomStage();
}

async function transitionLobbyStage(next: "browse" | "room", force = false) {
  if (lobbyStage === next) {
    paintLobbyStage(next, force);
    return;
  }

  stageWanted = next;
  if (stageBusy) return;
  stageBusy = true;

  try {
    while (stageWanted !== null && stageWanted !== lobbyStage) {
      const target = stageWanted;
      stageWanted = null;

      if (lobbyStage !== null) {
        await playLogFrameExit(stageEl(lobbyStage));
        stageEl(lobbyStage).classList.add("hidden");
      }

      const incoming = stageEl(target);
      incoming.classList.remove("hidden");
      lobbyStage = target;
      if (target === "browse") lastBrowseFp = "";
      else lastRoomFp = "";
      playLogFrameEnter(incoming);
      paintLobbyStage(target, true);
    }
  } finally {
    stageBusy = false;
    if (stageWanted !== null && stageWanted !== lobbyStage) {
      void transitionLobbyStage(stageWanted, true);
    }
  }
}

function showBrowseStage(force = false) {
  void transitionLobbyStage("browse", force);
}

function showRoomStage(force = false) {
  void transitionLobbyStage("room", force);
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
  stageBusy = false;
  stageWanted = null;
  lastBrowseFp = "";
  lastRoomFp = "";
  stageBrowse.classList.add("hidden");
  stageRoom.classList.add("hidden");
  chatLog.innerHTML = "";
  lobbyScreen.classList.remove("hidden");
  matchScreen.classList.add("hidden");
  overlay.classList.add("hidden");
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  fieldUnbind?.();
  fieldUnbind = null;
  void battleView.destroy();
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

function loop() {
  updateCamera();
  resizeFieldCanvas();
  battleView.setCamera(camX, camY, camZoom);
  battleView.sync(sim, selectedUnits, boxDrag);
  drawMinimap();
  if (selectedUnits.size > 0) {
    const units = selectedUnitList();
    if (units.length === 1) {
      const u = units[0];
      const type = sim?.map.unitTypes[u.type];
      selMeta.textContent = `Скорость ${type?.speed ?? "—"} · клетка ${u.x},${u.y}`;
    }
  }
  raf = requestAnimationFrame(loop);
}

/** Экран → мировые пиксели. */
function canvasPosFromEvent(ev: MouseEvent | PointerEvent): { x: number; y: number } | null {
  if (!sim) return null;
  return battleView.worldFromClient(ev.clientX, ev.clientY);
}

function cellFromCanvas(px: number, py: number): { x: number; y: number } | null {
  if (!sim) return null;
  const x = Math.floor(px / CELL);
  const y = Math.floor(py / CELL);
  if (x < 0 || y < 0 || x >= sim.map.width || y >= sim.map.height) return null;
  return { x, y };
}

function cellFromEvent(ev: MouseEvent | PointerEvent): { x: number; y: number } | null {
  const pos = canvasPosFromEvent(ev);
  if (!pos) return null;
  return cellFromCanvas(pos.x, pos.y);
}

function ownUnitAtCell(cellX: number, cellY: number, slot: number) {
  if (!sim) return null;
  return (
    sim.units.find(
      (u) => u.x === cellX && u.y === cellY && u.ownerSlot === slot,
    ) ?? null
  );
}

function ownUnitsInBox(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  slot: number,
) {
  if (!sim) return [];
  const left = Math.min(x0, x1);
  const right = Math.max(x0, x1);
  const top = Math.min(y0, y1);
  const bottom = Math.max(y0, y1);
  return sim.units.filter((u) => {
    if (u.ownerSlot !== slot) return false;
    const cx = u.x * CELL + CELL / 2;
    const cy = u.y * CELL + CELL / 2;
    return cx >= left && cx <= right && cy >= top && cy <= bottom;
  });
}

function issueMove(cellX: number, cellY: number) {
  if (!sdk || selectedUnits.size === 0) return;
  sdk.match.send("move", {
    unitIds: [...selectedUnits],
    x: cellX,
    y: cellY,
  });
  setPendingOrder(null);
}

function issueStop() {
  if (!sdk || selectedUnits.size === 0) return;
  sdk.match.send("stop", {
    unitIds: [...selectedUnits],
  });
}

function mySlot(): number | null {
  if (!sim) return null;
  return sim.slotByPlayer[meId] ?? null;
}

async function startSim(bootstrap: MatchBootstrap) {
  const map = getMap(bootstrap.mapId);
  sim = createSim(map, bootstrap);
  expectTick = 0;
  reported = false;
  desynced = false;
  selectedUnits.clear();
  boxDrag = null;
  camPan = null;
  camZoom = 1;
  setPendingOrder(null);
  matchTitle.textContent = map.title;
  matchGoal.textContent = map.goalText;
  setMatchStatus("Ожидание готовности…");
  matchTick.textContent = "";
  syncSelectionUi();
  showMatch();
  await battleView.mount(fieldHost);
  bindFieldCanvas();
  resizeFieldCanvas();
  focusCameraOnOwnUnits();
  battleView.setCamera(camX, camY, camZoom);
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

function bindFieldCanvas() {
  const canvas = fieldCanvas();
  if (!canvas) return;
  fieldUnbind?.();
  const ac = new AbortController();
  fieldUnbind = () => ac.abort();
  const opts: AddEventListenerOptions = { signal: ac.signal };

  canvas.addEventListener("contextmenu", (ev) => ev.preventDefault(), opts);

  canvas.addEventListener(
    "pointerdown",
    (ev) => {
      if (!sim || sim.outcome || desynced) return;
      pointerInMatch = true;
      pointerClientX = ev.clientX;
      pointerClientY = ev.clientY;

      if (ev.button === 1) {
        camPan = { pointerId: ev.pointerId, lastX: ev.clientX, lastY: ev.clientY };
        canvas.setPointerCapture(ev.pointerId);
        return;
      }

      if (!sdk) return;
      const slot = mySlot();
      if (slot == null) return;

      if (ev.button === 2) {
        if (pendingOrder) {
          setPendingOrder(null);
          return;
        }
        const cell = cellFromEvent(ev);
        if (cell) issueMove(cell.x, cell.y);
        return;
      }

      if (ev.button !== 0) return;

      if (pendingOrder === "move") {
        const cell = cellFromEvent(ev);
        if (cell) issueMove(cell.x, cell.y);
        return;
      }

      const pos = canvasPosFromEvent(ev);
      if (!pos) return;
      boxDrag = {
        pointerId: ev.pointerId,
        startX: pos.x,
        startY: pos.y,
        endX: pos.x,
        endY: pos.y,
        shift: ev.shiftKey,
        moved: false,
      };
      canvas.setPointerCapture(ev.pointerId);
    },
    opts,
  );

  canvas.addEventListener(
    "pointermove",
    (ev) => {
      pointerClientX = ev.clientX;
      pointerClientY = ev.clientY;
      if (camPan && camPan.pointerId === ev.pointerId) {
        camX -= (ev.clientX - camPan.lastX) / camZoom;
        camY -= (ev.clientY - camPan.lastY) / camZoom;
        camPan.lastX = ev.clientX;
        camPan.lastY = ev.clientY;
        clampCamera();
        return;
      }
      if (!boxDrag || boxDrag.pointerId !== ev.pointerId) return;
      const pos = canvasPosFromEvent(ev);
      if (!pos) return;
      boxDrag.endX = pos.x;
      boxDrag.endY = pos.y;
      const dx = boxDrag.endX - boxDrag.startX;
      const dy = boxDrag.endY - boxDrag.startY;
      const clickWorld = BOX_CLICK_PX / camZoom;
      if (!boxDrag.moved && dx * dx + dy * dy >= clickWorld * clickWorld) {
        boxDrag.moved = true;
      }
    },
    opts,
  );

  canvas.addEventListener(
    "wheel",
    (ev) => {
      if (!sim || sim.outcome || desynced) return;
      ev.preventDefault();
      const factor = ev.deltaY > 0 ? 1 / ZOOM_STEP : ZOOM_STEP;
      setCamZoom(camZoom * factor, ev.clientX, ev.clientY);
    },
    { passive: false, signal: ac.signal },
  );

  const finishPointer = (ev: PointerEvent) => {
    if (camPan && camPan.pointerId === ev.pointerId) {
      camPan = null;
      if (canvas.hasPointerCapture(ev.pointerId)) {
        canvas.releasePointerCapture(ev.pointerId);
      }
      return;
    }
    if (!boxDrag || boxDrag.pointerId !== ev.pointerId) return;
    const drag = boxDrag;
    boxDrag = null;
    if (canvas.hasPointerCapture(ev.pointerId)) {
      canvas.releasePointerCapture(ev.pointerId);
    }
    if (!sim || sim.outcome || desynced) return;
    const slot = mySlot();
    if (slot == null) return;

    if (drag.moved) {
      const hits = ownUnitsInBox(
        drag.startX,
        drag.startY,
        drag.endX,
        drag.endY,
        slot,
      );
      if (!drag.shift) selectedUnits.clear();
      for (const u of hits) selectedUnits.add(u.id);
      syncSelectionUi();
      return;
    }

    const cell = cellFromCanvas(drag.startX, drag.startY);
    if (!cell) {
      if (!drag.shift) selectedUnits.clear();
      syncSelectionUi();
      return;
    }
    const hit = ownUnitAtCell(cell.x, cell.y, slot);
    if (hit) {
      if (!drag.shift) selectedUnits.clear();
      selectedUnits.add(hit.id);
      syncSelectionUi();
      return;
    }
    if (!drag.shift) selectedUnits.clear();
    syncSelectionUi();
  };

  canvas.addEventListener("pointerup", finishPointer, opts);
  canvas.addEventListener("pointercancel", finishPointer, opts);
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
      setLobbyStatus("");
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
      setLobbyStatus("");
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
      setLobbyStatus(String(body.message || "Цвет недоступен"));
      syncLobbyStage();
      return;
    }
    if (type === "ready_err") {
      setLobbyStatus(String(body.message || "Не удалось изменить готовность"));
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
      if (bootstrap) void startSim(bootstrap);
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
  boxDrag = null;
  setPendingOrder(null);
  syncSelectionUi();
  lobbyConnected = false;
  showLobby();
  setLobbyStatus("");
  try {
    await ensureLobby();
  } catch (err) {
    setLobbyStatus(err instanceof Error ? err.message : String(err));
  }
});

document.addEventListener("pointerdown", (ev) => {
  const t = ev.target;
  if (t instanceof Element && t.closest(".color-dd, .team-dd")) return;
  closeSlotMenus();
});

startViewportWatch();
bindCommandGrid();
bindMinimap();
syncSelectionUi();
showLobby();

document.addEventListener("pointermove", (ev) => {
  pointerClientX = ev.clientX;
  pointerClientY = ev.clientY;
  pointerInMatch = !matchScreen.classList.contains("hidden");
});
document.addEventListener("pointerleave", () => {
  pointerInMatch = false;
});
window.addEventListener("blur", () => {
  pointerInMatch = false;
  camKeys.clear();
});

document.addEventListener("keydown", (ev) => {
  if (isEditableTarget(ev.target)) return;
  if (!sim || sim.outcome || desynced) return;
  const key = ev.key.toLowerCase();
  if (
    key === "arrowleft" ||
    key === "arrowright" ||
    key === "arrowup" ||
    key === "arrowdown"
  ) {
    camKeys.add(key);
    ev.preventDefault();
    return;
  }
  if (key === "escape") {
    setPendingOrder(null);
    return;
  }
  if (selectedUnits.size === 0) return;
  if (key === "m") {
    setPendingOrder(pendingOrder === "move" ? null : "move");
    return;
  }
  if (key === "s") {
    setPendingOrder(null);
    issueStop();
  }
});

document.addEventListener("keyup", (ev) => {
  camKeys.delete(ev.key.toLowerCase());
});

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
    setLobbyStatus("");
  } catch (err) {
    setLobbyStatus(err instanceof Error ? err.message : String(err));
  }
}

void boot();
