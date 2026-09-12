import { PNG } from 'pngjs'
import { inkOccupancy } from './visual-metrics'
import { test, expect } from './fixtures'

const TAB_IDS = ['graph', 'timeline', 'forge', 'studio', 'memory'] as const

// Invisible-ink regression guard (P1 re-review rounds 2–3): a control whose ink
// disappeared — muted out, transparent, hidden, or SVG stroke dropped — must fail
// deterministically at the style layer, where paint is exactly checkable. Walks the
// host's paint nodes (leaf text + SVG stroke/fill), composites each against the
// effective background with accumulated opacity, and reports the best contrast.
test('every chrome control paints visible ink in every state and theme', async ({ app, win }) => {
  // Baseline rendered-ink occupancy per rail item, measured in the default (Graph)
  // state; every other active state must retain ≥ 60% of it in a bar-excluded window
  // (x 6..56 — the accent bar at x 0..4 must not mask glyph loss).
  const glyphBaseline = new Map<string, number>()
  const glyphWindowOccupancy = async (itemId: (typeof TAB_IDS)[number]) => {
    const shot = PNG.sync.read(await win.screenshot({ animations: 'disabled' }))
    const scale = shot.width / 1680
    const center = 87 + TAB_IDS.indexOf(itemId) * 50
    const x = Math.round(6 * scale)
    const y = Math.round((center - 25) * scale)
    const w = Math.round(50 * scale)
    const h = Math.round(50 * scale)
    const crop = new PNG({ width: w, height: h })
    PNG.bitblt(shot, crop, x, y, w, h, 0, 0)
    return inkOccupancy(crop)
  }

  const paintInfo = (testId: string) =>
    win.evaluate((id) => {
      const host = document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
      if (!host) return { contrast: -1, width: 0, height: 0 }
      const parse = (s: string) => {
        const m = (s.match(/[\d.]+/g) ?? []).map(Number)
        return { rgb: [m[0] ?? 0, m[1] ?? 0, m[2] ?? 0], a: m[3] === undefined ? 1 : m[3] }
      }
      let bg: number[] = [255, 255, 255]
      let node: HTMLElement | null = host
      while (node) {
        const c = parse(getComputedStyle(node).backgroundColor)
        if (c.a > 0.5) {
          bg = c.rgb
          break
        }
        node = node.parentElement
      }
      const channelDelta = (rgb: number[]) =>
        Math.max(Math.abs(rgb[0] - bg[0]), Math.abs(rgb[1] - bg[1]), Math.abs(rgb[2] - bg[2]))
      let best = 0
      const walk = (el: Element, inheritedOpacity: number) => {
        const cs = getComputedStyle(el)
        if (cs.visibility === 'hidden' || cs.display === 'none') return
        const opacity = inheritedOpacity * Number(cs.opacity === '' ? 1 : cs.opacity)
        const composite = (paint: { rgb: number[]; a: number }) =>
          paint.rgb.map((v, i) => paint.a * opacity * v + (1 - paint.a * opacity) * bg[i])
        const isSvg = el instanceof SVGElement
        if (isSvg) {
          if (cs.stroke !== 'none') best = Math.max(best, channelDelta(composite(parse(cs.stroke))))
          if (cs.fill !== 'none' && cs.fill !== 'currentColor') {
            best = Math.max(best, channelDelta(composite(parse(cs.fill))))
          }
        } else if (el.childNodes.length > 0 && Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())) {
          best = Math.max(best, channelDelta(composite(parse(cs.color))))
        }
        for (const child of Array.from(el.children)) walk(child, opacity)
      }
      walk(host, 1)
      const rect = host.getBoundingClientRect()
      return { contrast: Math.round(best), width: rect.width, height: rect.height }
    }, testId)

  for (const theme of ['cupertino', 'midnight'] as const) {
    // Stage size so the glyph-window coordinates match the design-shot geometry.
    await win.setViewportSize({ width: 1680, height: 1050 })
    await app.evaluate(({ nativeTheme }, src) => {
      nativeTheme.themeSource = src
    }, theme === 'midnight' ? ('dark' as const) : ('light' as const))
    await expect(win.locator('html')).toHaveAttribute('data-theme', theme)

    // every surface must paint correctly WHILE it is the active one: active-only
    // regressions (e.g. hiding the active rail glyph) otherwise escape (round 10)
    for (const surface of TAB_IDS) {
      await win.getByTestId(`tab-${surface}`).click()
      await expect(win.getByTestId(`tab-${surface}`)).toHaveAttribute('aria-selected', 'true')

      for (const id of TAB_IDS) {
        const tab = await paintInfo(`tab-${id}`)
        expect(tab.contrast, `${theme}/${surface} tab-${id} ink is invisible`).toBeGreaterThanOrEqual(60)
        expect(tab.width, `${theme}/${surface} tab-${id} collapsed`).toBeGreaterThanOrEqual(20)
        expect(tab.height, `${theme}/${surface} tab-${id} collapsed`).toBeGreaterThanOrEqual(14)
        const rail = await paintInfo(`rail-${id}`)
        expect(rail.contrast, `${theme}/${surface} rail-${id} glyph is invisible`).toBeGreaterThanOrEqual(60)
        expect(rail.width, `${theme}/${surface} rail-${id} collapsed`).toBeGreaterThanOrEqual(24)
        expect(rail.height, `${theme}/${surface} rail-${id} collapsed`).toBeGreaterThanOrEqual(24)
      }

      // the active surface must be accented differently from an inactive neighbor —
      // polled because tab colors transition over ~150ms after the click
      const accentDelta = async (activeId: string, neighborId: string) =>
        await win.evaluate(([activeId2, neighborId2]) => {
          const parse = (el: HTMLElement | null) => (el ? (getComputedStyle(el).color.match(/\d+/g) ?? []).slice(0, 3).map(Number) : [0, 0, 0])
          const active = parse(document.querySelector(`[data-testid="tab-${activeId2}"]`))
          const inactive = parse(document.querySelector(`[data-testid="tab-${neighborId2}"]`))
          return Math.max(Math.abs(active[0] - inactive[0]), Math.abs(active[1] - inactive[1]), Math.abs(active[2] - inactive[2]))
        }, [activeId, neighborId])
      await expect
        .poll(() => accentDelta(surface, TAB_IDS[(TAB_IDS.indexOf(surface) + 1) % TAB_IDS.length]))
        .toBeGreaterThanOrEqual(40)

      // state-independent chrome is re-checked in every state: a CSS rule conditioned
      // on the active surface would otherwise evade a check that runs only once
      // (P1 re-review rounds 10–12)
      const readout = await paintInfo('readout')
      expect(readout.contrast, `${theme}/${surface} readout ink is invisible`).toBeGreaterThanOrEqual(60)
      expect(readout.width, `${theme}/${surface} readout collapsed`).toBeGreaterThanOrEqual(40)
      for (const part of ['readout-tokens', 'readout-sep', 'readout-cost', 'titlebar-logo', 'titlebar-name', 'titlebar-filename']) {
        const span = await paintInfo(part)
        expect(span.contrast, `${theme}/${surface} ${part} ink is invisible`).toBeGreaterThanOrEqual(60)
        if (part !== 'readout-sep') {
          expect(span.width, `${theme}/${surface} ${part} collapsed`).toBeGreaterThanOrEqual(14)
          expect(span.height, `${theme}/${surface} ${part} collapsed`).toBeGreaterThanOrEqual(12)
        }
      }
      // sibling occlusion guard: token readout sits left of the cost readout, no overlap
      const spanRects = await win.evaluate(() =>
        ['readout-tokens', 'readout-cost'].map((id) => {
          const rect = document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect()
          return { x: rect?.x ?? 0, right: rect?.right ?? 0 }
        }),
      )
      expect(spanRects[1].x, `${theme}/${surface} readout spans overlap or are out of order`).toBeGreaterThanOrEqual(spanRects[0].right - 1)

      // appearance options paint real ink while SELECTED too (P1 re-review round 13):
      // selected-only hiding of an option must fail the paint gate
      for (const part of ['theme-light', 'theme-dark', 'theme-system']) {
        await win.getByTestId(part).click()
        const option = await paintInfo(part)
        expect(option.contrast, `${theme}/${surface} ${part} label is invisible while selected`).toBeGreaterThanOrEqual(60)
        expect(option.width, `${theme}/${surface} ${part} collapsed`).toBeGreaterThanOrEqual(20)
        expect(option.height, `${theme}/${surface} ${part} collapsed`).toBeGreaterThanOrEqual(12)
      }
      const run = await paintInfo('run-button')
      expect(run.contrast, `${theme}/${surface} Run label is invisible`).toBeGreaterThanOrEqual(60)
      expect(run.width, `${theme}/${surface} Run button collapsed`).toBeGreaterThanOrEqual(40)
      expect(run.height, `${theme}/${surface} Run button collapsed`).toBeGreaterThanOrEqual(20)

      // rendered glyph geometry + occupancy in THIS active state: a state-conditional
      // `svg { transform: scale(0) }` (round 11) has a zero rect / collapsed ink here
      for (const id of TAB_IDS) {
        const svgRect = await win.evaluate((id) => {
          const rect = document.querySelector(`[data-testid="rail-${id}"] svg`)?.getBoundingClientRect()
          return { w: rect?.width ?? 0, h: rect?.height ?? 0 }
        }, id)
        expect(svgRect.w, `${theme}/${surface} rail-${id} glyph collapsed`).toBeGreaterThanOrEqual(12)
        expect(svgRect.h, `${theme}/${surface} rail-${id} glyph collapsed`).toBeGreaterThanOrEqual(12)
      }
      const occupancy = await glyphWindowOccupancy(surface)
      if (surface === 'graph') {
        // default pass: record every item's rendered-ink baseline (all glyphs visible)
        for (const id of TAB_IDS) glyphBaseline.set(id, await glyphWindowOccupancy(id))
      } else {
        const baseline = glyphBaseline.get(surface) ?? 0
        expect(
          occupancy,
          `${theme}/${surface}: active glyph rendered ink collapsed`,
        ).toBeGreaterThanOrEqual(baseline * 0.6)
      }
    }
  }
})

test('titlebar carries the five tabs, the token readout slot, and the Run button', async ({ win }) => {
  const titlebar = win.getByTestId('titlebar')
  await expect(titlebar).toBeVisible()
  for (const id of TAB_IDS) {
    await expect(win.getByTestId(`tab-${id}`)).toBeVisible()
  }
  await expect(win.getByTestId('readout')).toHaveText('0 tok · $0.00')
  await expect(win.getByTestId('run-button')).toHaveText('Run ▶')
  // enabled in mock/test mode: the harness drives the scripted graph (P2)
  await expect(win.getByTestId('run-button')).toBeEnabled()

  // ~52px bar per design/themes.md; the bar drags the window, controls opt out.
  const box = await titlebar.boundingBox()
  expect(box?.height).toBeGreaterThanOrEqual(50)
  expect(box?.height).toBeLessThanOrEqual(54)
  const appRegion = (testId: string) =>
    win.evaluate((id) => {
      const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
      return el ? getComputedStyle(el).getPropertyValue('-webkit-app-region') : 'missing'
    }, testId)
  // Chromium computes app-region as 'drag' | 'none'
  expect(await appRegion('titlebar')).toBe('drag')
  expect(await appRegion('run-button')).toBe('none')
})

test('icon rail mirrors the active surface', async ({ win }) => {
  await expect(win.getByTestId('icon-rail')).toBeVisible()
  const railBox = await win.getByTestId('icon-rail').boundingBox()
  expect(railBox?.width).toBeGreaterThanOrEqual(54)
  expect(railBox?.width).toBeLessThanOrEqual(58)

  for (const id of TAB_IDS) {
    await expect(win.getByTestId(`rail-${id}`)).toBeVisible()
  }

  await win.getByTestId('rail-forge').click()
  await expect(win.getByTestId('rail-forge')).toHaveAttribute('aria-current', 'true')
  await expect(win.getByTestId('tab-forge')).toHaveAttribute('aria-selected', 'true')
  await expect(win.getByTestId('tab-panel')).toContainText('Forge')
})

test('theme control offers explicit light, dark, and system', async ({ app, win }) => {
  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'dark'
  })
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'midnight')

  // system choice keeps following the appearance set above
  await win.getByTestId('theme-system').click()
  await expect(win.getByTestId('theme-system')).toHaveAttribute('aria-checked', 'true')
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'midnight')
  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'light'
  })
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'cupertino')

  // explicit overrides win over the system appearance
  await win.getByTestId('theme-dark').click()
  await expect(win.getByTestId('theme-dark')).toHaveAttribute('aria-checked', 'true')
  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'dark'
  })
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'midnight')
  await win.getByTestId('theme-light').click()
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'cupertino')
})

test('the native window background follows the active theme', async ({ app, win }) => {
  // Assert the real native paint, not a mirror variable (P1 review finding 4).
  const nativeBackground = () =>
    app.evaluate(({ BrowserWindow }) => (BrowserWindow.getAllWindows()[0]?.getBackgroundColor() ?? '').toLowerCase())

  await win.getByTestId('theme-dark').click()
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'midnight')
  await expect.poll(nativeBackground).toBe('#0d1220')

  await win.getByTestId('theme-light').click()
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'cupertino')
  await expect.poll(nativeBackground).toBe('#f5f5f7')
})
