export type ViewportSize = {
  width: number;
  height: number;
};

/** Доля экрана под основные UI-рамки лобби. */
export const UI_FILL = 0.95;

let current: ViewportSize = { width: 1, height: 1 };
const listeners = new Set<(size: ViewportSize) => void>();

export function getViewport(): ViewportSize {
  return current;
}

/** Ширина/высота рабочей области UI (95% экрана). */
export function getUiSize(): ViewportSize {
  return {
    width: Math.max(1, Math.floor(current.width * UI_FILL)),
    height: Math.max(1, Math.floor(current.height * UI_FILL)),
  };
}

export function onViewportChange(handler: (size: ViewportSize) => void): () => void {
  listeners.add(handler);
  handler(current);
  return () => {
    listeners.delete(handler);
  };
}

function measure(): ViewportSize {
  return {
    width: Math.max(1, Math.floor(window.innerWidth)),
    height: Math.max(1, Math.floor(window.innerHeight)),
  };
}

/** Пишет CSS-переменные `--vp-*` / `--ui-*` и уведомляет подписчиков. */
export function applyViewport(root: HTMLElement = document.documentElement): ViewportSize {
  current = measure();
  const ui = getUiSize();
  root.style.setProperty("--vp-w", `${current.width}px`);
  root.style.setProperty("--vp-h", `${current.height}px`);
  root.style.setProperty("--ui-w", `${ui.width}px`);
  root.style.setProperty("--ui-h", `${ui.height}px`);
  for (const handler of listeners) handler(current);
  return current;
}

let watching = false;

export function startViewportWatch(
  root: HTMLElement = document.documentElement,
): void {
  applyViewport(root);
  if (watching) return;
  watching = true;
  window.addEventListener("resize", () => applyViewport(root));
}
