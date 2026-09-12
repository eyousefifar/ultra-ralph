import { PNG } from 'pngjs'

export interface DriftMetrics {
  /** Design foreground the app failed to reproduce (0 = perfect, 1 = controls missing/wrong). */
  miss: number
  /** App ink where the design has background (misplaced or extra content). */
  extra: number
  /** Max channel delta between the strips' modal backgrounds (theme-not-applied detector). */
  backgroundDelta: number
}

export interface DriftOptions {
  /**
   * Foreground pixels count as reproduced when a matching app pixel exists within
   * this Chebyshev radius — small layout displacement is tolerated; gross moves
   * and missing controls are not (the self-test in visual.spec pins both ends).
   */
  radius?: number
  /** Design pixels to skip entirely (documented phase deltas, e.g. native lights). */
  exclude?: (x: number, y: number) => boolean
}

// 80 (not 48): the design mockup's Run pill is a lighter gradient fill than the flat
// token green the app must use per design/themes.md — the token wins, so hit-matching
// tolerates mockup color drift while still separating ink from background (the
// self-test in visual.spec pins both). Theme correctness is backgroundDelta's job.
// Two DIFFERENT thresholds (P1 re-review 2026-09-03: a shared Δ80 left the mask blind
// to low-contrast chrome — muted #AEAEB2 glyphs sit only 76 from the light background,
// so erasing them went undetected).
// FG_THRESHOLD (mask): anything perceptibly off-background is foreground, including
//   muted ink. MATCH_THRESHOLD (hit test) = 65, chosen to sit strictly BETWEEN the two
//   gaps that matter (P1 re-review 2026-09-03): the design mockup's Run-pill gradient
//   drifts from the token green by ≤ 62 (token wins, must still hit), while muted
//   chrome ink sits ≥ 76 from its background (erasure must NOT hit). Theme
//   correctness is backgroundDelta's job.
const FG_THRESHOLD = 20
const MATCH_THRESHOLD = 65

function far(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): boolean {
  return Math.abs(r1 - r2) > MATCH_THRESHOLD || Math.abs(g1 - g2) > MATCH_THRESHOLD || Math.abs(b1 - b2) > MATCH_THRESHOLD
}

function offBackground(r: number, g: number, b: number, bg: [number, number, number]): boolean {
  return Math.abs(r - bg[0]) > FG_THRESHOLD || Math.abs(g - bg[1]) > FG_THRESHOLD || Math.abs(b - bg[2]) > FG_THRESHOLD
}

function modalBackground(png: PNG): [number, number, number] {
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>()
  for (let i = 0; i < png.data.length; i += 4) {
    const r = png.data[i]
    const g = png.data[i + 1]
    const b = png.data[i + 2]
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
    const bucket = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 }
    bucket.n++
    bucket.r += r
    bucket.g += g
    bucket.b += b
    buckets.set(key, bucket)
  }
  let best = { n: 0, r: 0, g: 0, b: 0 }
  for (const bucket of buckets.values()) if (bucket.n > best.n) best = bucket
  return [best.r / best.n, best.g / best.n, best.b / best.n]
}

// Foreground-masked drift: "foreground" is design ink far from the design strip's
// modal background. miss = foreground pixels with no matching app pixel nearby;
// extra = app ink on design background (misplaced/added content). A flat background
// cannot pass, and the tolerance is bounded (review 2026-09-03, P1 finding 1).
export function chromeDrift(design: PNG, app: PNG, options: DriftOptions = {}): DriftMetrics {
  if (app.width !== design.width || app.height !== design.height) {
    throw new Error(`size mismatch: design ${design.width}x${design.height} vs app ${app.width}x${app.height}`)
  }
  const radius = options.radius ?? 5
  const exclude = options.exclude
  const [bgr, bgg, bgb] = modalBackground(design)
  const [abr, abg, abb] = modalBackground(app)
  const backgroundDelta = Math.max(Math.abs(bgr - abr), Math.abs(bgg - abg), Math.abs(bgb - abb))
  let fgCount = 0
  let missCount = 0
  let bgCount = 0
  let extraCount = 0
  for (let y = 0; y < design.height; y++) {
    for (let x = 0; x < design.width; x++) {
      if (exclude?.(x, y)) continue
      const i = (y * design.width + x) * 4
      const dr = design.data[i]
      const dg = design.data[i + 1]
      const db = design.data[i + 2]
      const inForeground = offBackground(dr, dg, db, [bgr, bgg, bgb])
      if (!inForeground) {
        bgCount++
        if (far(dr, dg, db, app.data[i], app.data[i + 1], app.data[i + 2])) extraCount++
        continue
      }
      fgCount++
      let hit = false
      for (let dy = -radius; dy <= radius && !hit; dy++) {
        const ay = y + dy
        if (ay < 0 || ay >= design.height) continue
        for (let dx = -radius; dx <= radius; dx++) {
          const ax = x + dx
          if (ax < 0 || ax >= design.width) continue
          const aj = (ay * design.width + ax) * 4
          if (!far(dr, dg, db, app.data[aj], app.data[aj + 1], app.data[aj + 2])) {
            hit = true
            break
          }
        }
      }
      if (!hit) missCount++
    }
  }
  return {
    miss: fgCount === 0 ? 0 : missCount / fgCount,
    extra: bgCount === 0 ? 0 : extraCount / bgCount,
    backgroundDelta,
  }
}

// Rendered-ink occupancy: lit pixels (Δ48 from the crop's modal background) in the
// APP capture. Unlike chromeDrift (design-vs-app matching), this is photo truth about
// the app alone: any render-level disappearance — scale(0), clip, mask, occlusion,
// transparent ink — collapses occupancy, while computed-style checks cannot see it
// (P1 re-review round 4). Floors are set per segment from measured healthy values.
export function inkOccupancy(png: PNG): number {
  const [bgr, bgg, bgb] = modalBackground(png)
  let n = 0
  for (let i = 0; i < png.data.length; i += 4) {
    if (Math.abs(png.data[i] - bgr) > 48 || Math.abs(png.data[i + 1] - bgg) > 48 || Math.abs(png.data[i + 2] - bgb) > 48) n++
  }
  return n
}

export function solidPng(width: number, height: number, [r, g, b]: [number, number, number]): PNG {
  const png = new PNG({ width, height })
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r
    png.data[i + 1] = g
    png.data[i + 2] = b
    png.data[i + 3] = 255
  }
  return png
}

export function fillRect(png: PNG, x: number, y: number, w: number, h: number, [r, g, b]: [number, number, number]): void {
  for (let dy = 0; dy < h; dy++) {
    for (let dx = 0; dx < w; dx++) {
      const i = ((y + dy) * png.width + (x + dx)) * 4
      png.data[i] = r
      png.data[i + 1] = g
      png.data[i + 2] = b
      png.data[i + 3] = 255
    }
  }
}
