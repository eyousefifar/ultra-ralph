export const NODE_W = 176;
export const NODE_H = 112;

/** Card-side anchors copied from design/ui/app.js. A leftward target leaves the left edge. */
export function anchors(
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  tx: number,
  ty: number,
  tw: number,
  th: number,
): [number, number, number, number] {
  if (Math.abs(tx - sx) >= sw * 0.4) {
    if (tx >= sx) return [sx + sw, sy + sh / 2, tx, ty + th / 2];
    return [sx, sy + sh / 2, tx + tw, ty + th / 2];
  }
  if (ty >= sy) return [sx + sw / 2, sy + sh, tx + tw / 2, ty];
  return [sx + sw / 2, sy, tx + tw / 2, ty + th];
}

interface Cubic {
  x1: number;
  y1: number;
  c1x: number;
  c1y: number;
  c2x: number;
  c2y: number;
  x2: number;
  y2: number;
}

function cubicOf(x1: number, y1: number, x2: number, y2: number): Cubic {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const vertical = Math.abs(dy) > Math.abs(dx);
  const span = Math.abs(vertical ? dy : dx);
  const c = Math.max(12, span / 2);
  const dir = vertical ? (dy >= 0 ? 1 : -1) : dx >= 0 ? 1 : -1;
  const bow = !vertical && span > NODE_W + 40 ? -Math.max(96, span / 5) : 0;
  if (vertical)
    return {
      x1,
      y1,
      c1x: x1,
      c1y: y1 + dir * c,
      c2x: x2,
      c2y: y2 - dir * c,
      x2,
      y2,
    };
  return {
    x1,
    y1,
    c1x: x1 + dir * c,
    c1y: y1 + bow,
    c2x: x2 - dir * c,
    c2y: y2 + bow,
    x2,
    y2,
  };
}

/** Prototype curve(). A long horizontal span bows upward by max(96, span / 5). */
export function curve(x1: number, y1: number, x2: number, y2: number): string {
  const p = cubicOf(x1, y1, x2, y2);
  return `M ${p.x1} ${p.y1} C ${p.c1x} ${p.c1y}, ${p.c2x} ${p.c2y}, ${p.x2} ${p.y2}`;
}

/** Center of the curve's geometry. A flat arrow's stroke has no box of its own. */
export function curveHit(x1: number, y1: number, x2: number, y2: number): { x: number; y: number } {
  const p = cubicOf(x1, y1, x2, y2);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i <= 16; i += 1) {
    const t = i / 16;
    const u = 1 - t;
    const x = u * u * u * p.x1 + 3 * u * u * t * p.c1x + 3 * u * t * t * p.c2x + t * t * t * p.x2;
    const y = u * u * u * p.y1 + 3 * u * u * t * p.c1y + 3 * u * t * t * p.c2y + t * t * t * p.y2;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}
