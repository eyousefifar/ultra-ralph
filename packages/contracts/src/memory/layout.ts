export const MEM_W = 168;
export const MEM_H = 78;
export const MEM_GAP_X = 88;
export const MEM_GAP_Y = 36;
export const MEM_PER_COL = 8;
export const ZOOM_MIN = 0.2;
export const ZOOM_MAX = 2.5;

export interface MemPoint {
  x: number;
  y: number;
}

/** Columns by hop, 8 cards per column. */
export function layoutMemory(layers: readonly (readonly string[])[]): Record<string, MemPoint> {
  const positions: Record<string, MemPoint> = {};
  let col = 0;
  for (const ids of layers) {
    ids.forEach((id, index) => {
      const down = index % MEM_PER_COL;
      const across = Math.floor(index / MEM_PER_COL);
      positions[id] = {
        x: 36 + (col + across) * (MEM_W + MEM_GAP_X),
        y: 28 + down * (MEM_H + MEM_GAP_Y),
      };
    });
    col += Math.max(1, Math.ceil(ids.length / MEM_PER_COL));
  }
  return positions;
}

export function clampZoom(value: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value));
}

export function wheelStrength(deltaMode: number): number {
  return deltaMode === 1 ? 0.04 : 0.0016;
}

export function zoomFromWheel(zoom: number, deltaY: number, deltaMode: number): number {
  return clampZoom(zoom * Math.exp(-deltaY * wheelStrength(deltaMode)));
}

export function zoomAbout(
  zoom: number,
  factor: number,
  anchor: { sx: number; sy: number },
  pan: { x: number; y: number },
): { zoom: number; panX: number; panY: number } {
  const prev = zoom || 1;
  const next = clampZoom(prev * factor);
  const wx = (anchor.sx - pan.x) / prev;
  const wy = (anchor.sy - pan.y) / prev;
  return {
    zoom: next,
    panX: anchor.sx - wx * next,
    panY: anchor.sy - wy * next,
  };
}

/** Null when the canvas has no client size — Fit returns early. */
export function fitMemory(
  canvas: { w: number; h: number },
  world: { w: number; h: number },
): { zoom: number; panX: number; panY: number } | null {
  if (!canvas.w || !canvas.h) return null;
  const width = world.w || 1;
  const height = world.h || 1;
  const zoom = clampZoom(Math.min(canvas.w / width, canvas.h / height) * 0.92);
  return {
    zoom,
    panX: (canvas.w - width * zoom) / 2,
    panY: (canvas.h - height * zoom) / 2,
  };
}

/** Cubic along the dominant axis. Anchors sit on the card sides. */
export function memoryCubic(source: MemPoint, target: MemPoint): string {
  const vertical = Math.abs(target.y - source.y) > Math.abs(target.x - source.x);
  let x1: number;
  let y1: number;
  let x2: number;
  let y2: number;
  if (!vertical && target.x >= source.x) {
    x1 = source.x + MEM_W;
    y1 = source.y + MEM_H / 2;
    x2 = target.x;
    y2 = target.y + MEM_H / 2;
  } else if (!vertical) {
    x1 = source.x;
    y1 = source.y + MEM_H / 2;
    x2 = target.x + MEM_W;
    y2 = target.y + MEM_H / 2;
  } else if (target.y >= source.y) {
    x1 = source.x + MEM_W / 2;
    y1 = source.y + MEM_H;
    x2 = target.x + MEM_W / 2;
    y2 = target.y;
  } else {
    x1 = source.x + MEM_W / 2;
    y1 = source.y;
    x2 = target.x + MEM_W / 2;
    y2 = target.y + MEM_H;
  }
  const dx = x2 - x1;
  const dy = y2 - y1;
  const pull = Math.max(24, Math.abs(vertical ? dy : dx) / 2);
  const dir = vertical ? (dy >= 0 ? 1 : -1) : dx >= 0 ? 1 : -1;
  return vertical
    ? `M ${x1} ${y1} C ${x1} ${y1 + dir * pull}, ${x2} ${y2 - dir * pull}, ${x2} ${y2}`
    : `M ${x1} ${y1} C ${x1 + dir * pull} ${y1}, ${x2 - dir * pull} ${y2}, ${x2} ${y2}`;
}

export function graphNote(shown: number, focus: string, clipped: boolean): string {
  const head = `${shown} memories around ${focus}. Depth 2.`;
  return clipped ? `${head} The rest stay in the lists.` : head;
}
