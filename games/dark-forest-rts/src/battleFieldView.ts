import { Application, Container, Graphics } from "pixi.js";
import { getArmyColor } from "./colors";
import type { SimState } from "./types";

export type BoxDragView = {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  moved: boolean;
} | null;

export class BattleFieldView {
  private readonly cell: number;
  private app: Application | null = null;
  private host: HTMLElement | null = null;
  private readonly world = new Container();
  private readonly terrain = new Graphics();
  private readonly zoneLayer = new Graphics();
  private readonly unitsLayer = new Container();
  private readonly overlay = new Graphics();
  private readonly unitGfx = new Map<string, Graphics>();
  private camX = 0;
  private camY = 0;
  private zoom = 1;
  private viewW = 1;
  private viewH = 1;
  private terrainKey = "";
  private mapFingerprint = "";

  constructor(cell: number) {
    this.cell = cell;
    this.world.addChild(this.terrain);
    this.world.addChild(this.zoneLayer);
    this.world.addChild(this.unitsLayer);
    this.world.addChild(this.overlay);
  }

  get canvas(): HTMLCanvasElement | null {
    return this.app ? (this.app.canvas as HTMLCanvasElement) : null;
  }

  get size(): { w: number; h: number } {
    return { w: this.viewW, h: this.viewH };
  }

  async mount(host: HTMLElement): Promise<void> {
    if (this.app && this.host === host) {
      this.resize();
      return;
    }
    await this.destroy();
    this.host = host;
    const app = new Application();
    await app.init({
      background: "#0c100a",
      antialias: true,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      preference: "webgl",
    });
    const canvas = app.canvas as HTMLCanvasElement;
    canvas.style.display = "block";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.touchAction = "none";
    host.replaceChildren(canvas);
    app.stage.addChild(this.world);
    this.app = app;
    this.resize();
  }

  async destroy(): Promise<void> {
    for (const g of this.unitGfx.values()) g.destroy();
    this.unitGfx.clear();
    this.terrain.clear();
    this.zoneLayer.clear();
    this.overlay.clear();
    this.terrainKey = "";
    this.mapFingerprint = "";
    if (this.world.parent) this.world.parent.removeChild(this.world);
    if (this.app) {
      this.app.destroy(true, { children: false });
      this.app = null;
    }
    if (this.host) {
      this.host.replaceChildren();
      this.host = null;
    }
  }

  resize(): void {
    if (!this.app || !this.host) return;
    const w = Math.max(1, Math.floor(this.host.clientWidth));
    const h = Math.max(1, Math.floor(this.host.clientHeight));
    this.viewW = w;
    this.viewH = h;
    this.app.renderer.resize(w, h);
  }

  setCamera(camX: number, camY: number, zoom: number): void {
    this.camX = camX;
    this.camY = camY;
    this.zoom = zoom;
    this.world.scale.set(zoom);
    this.world.position.set(-camX * zoom, -camY * zoom);
  }

  worldFromClient(clientX: number, clientY: number): { x: number; y: number } | null {
    const canvas = this.canvas;
    if (!canvas || this.viewW <= 0 || this.viewH <= 0) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const sx = ((clientX - rect.left) / rect.width) * this.viewW;
    const sy = ((clientY - rect.top) / rect.height) * this.viewH;
    return {
      x: this.camX + sx / this.zoom,
      y: this.camY + sy / this.zoom,
    };
  }

  sync(
    sim: SimState | null,
    selectedIds: ReadonlySet<string>,
    boxDrag: BoxDragView,
  ): void {
    if (!this.app) return;
    if (!sim) {
      this.terrain.clear();
      this.zoneLayer.clear();
      this.overlay.clear();
      for (const g of this.unitGfx.values()) g.visible = false;
      this.terrainKey = "";
      this.mapFingerprint = "";
      return;
    }

    const map = sim.map;
    const fp = `${map.id}:${map.width}x${map.height}`;
    if (fp !== this.mapFingerprint) {
      this.mapFingerprint = fp;
      this.terrainKey = "";
    }

    const visW = this.viewW / this.zoom;
    const visH = this.viewH / this.zoom;
    const x0 = Math.max(0, Math.floor(this.camX / this.cell));
    const y0 = Math.max(0, Math.floor(this.camY / this.cell));
    const x1 = Math.min(map.width - 1, Math.floor((this.camX + visW) / this.cell));
    const y1 = Math.min(map.height - 1, Math.floor((this.camY + visH) / this.cell));
    const key = `${x0},${y0},${x1},${y1}`;
    if (key !== this.terrainKey) {
      this.terrainKey = key;
      this.rebuildTerrain(map.tiles, x0, y0, x1, y1);
    }

    this.zoneLayer.clear();
    const zone = map.zones[map.outcome.zone];
    if (zone) {
      this.zoneLayer
        .rect(zone.x * this.cell, zone.y * this.cell, zone.w * this.cell, zone.h * this.cell)
        .fill({ color: 0xf1c40f, alpha: 0.28 });
    }

    const seen = new Set<string>();
    const r = this.cell * 0.32;
    for (const unit of sim.units) {
      seen.add(unit.id);
      let g = this.unitGfx.get(unit.id);
      if (!g) {
        g = new Graphics();
        this.unitGfx.set(unit.id, g);
        this.unitsLayer.addChild(g);
      }
      g.visible = true;
      g.position.set(unit.x * this.cell + this.cell / 2, unit.y * this.cell + this.cell / 2);
      const ownerId =
        Object.entries(sim.slotByPlayer).find(([, slot]) => slot === unit.ownerSlot)?.[0] ||
        "";
      const fill = getArmyColor(sim.colorByPlayer[ownerId] || "red").fill;
      const selected = selectedIds.has(unit.id);
      g.clear();
      g.circle(0, 0, r).fill(fill);
      g.circle(0, 0, r).stroke({
        width: selected ? 3 / this.zoom : 1 / this.zoom,
        color: selected ? 0xffffff : 0x000000,
      });
    }
    for (const [id, g] of this.unitGfx) {
      if (!seen.has(id)) {
        g.destroy();
        this.unitGfx.delete(id);
      }
    }

    this.overlay.clear();
    if (boxDrag?.moved) {
      const x = Math.min(boxDrag.startX, boxDrag.endX);
      const y = Math.min(boxDrag.startY, boxDrag.endY);
      const w = Math.abs(boxDrag.endX - boxDrag.startX);
      const h = Math.abs(boxDrag.endY - boxDrag.startY);
      this.overlay.rect(x, y, w, h).fill({ color: 0x20c848, alpha: 0.12 });
      this.overlay.rect(x, y, w, h).stroke({
        width: 1 / this.zoom,
        color: 0x78ff8c,
        alpha: 0.95,
      });
    }
  }

  private rebuildTerrain(
    tiles: string[],
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): void {
    this.terrain.clear();
    const c = this.cell;
    for (let y = y0; y <= y1; y++) {
      const row = tiles[y];
      for (let x = x0; x <= x1; x++) {
        const blocked = row[x] !== ".";
        this.terrain.rect(x * c, y * c, c, c).fill(blocked ? 0x1a2214 : 0x314226);
        this.terrain.rect(x * c, y * c, c, c).stroke({
          width: 1,
          color: 0x000000,
          alpha: 0.18,
        });
      }
    }
  }
}
