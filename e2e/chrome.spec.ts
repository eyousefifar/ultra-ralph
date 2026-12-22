import { test, expect } from "./fixtures";

const RAIL_IDS = ["graph", "timeline", "execution", "studio", "memory"] as const;

// Invisible-ink regression guard (P1 re-review rounds 2–3): a control whose ink
// disappeared — muted out, transparent, hidden, or SVG stroke dropped — must fail
// deterministically at the style layer, where paint is exactly checkable. Walks the
// host's paint nodes (leaf text + SVG stroke/fill), composites each against the
// effective background with accumulated opacity, and reports the best contrast.
test("every chrome control paints visible ink in every state and theme", async ({ app, win }) => {
  const paintInfo = (testId: string) =>
    win.evaluate((id) => {
      const host = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      if (!host) return { contrast: -1, width: 0, height: 0 };
      const parse = (s: string) => {
        const m = (s.match(/[\d.]+/g) ?? []).map(Number);
        return {
          rgb: [m[0] ?? 0, m[1] ?? 0, m[2] ?? 0],
          a: m[3] === undefined ? 1 : m[3],
        };
      };
      let bg: number[] = [255, 255, 255];
      let node: HTMLElement | null = host;
      while (node) {
        const c = parse(getComputedStyle(node).backgroundColor);
        if (c.a > 0.5) {
          bg = c.rgb;
          break;
        }
        node = node.parentElement;
      }
      const channelDelta = (rgb: number[]) =>
        Math.max(Math.abs(rgb[0] - bg[0]), Math.abs(rgb[1] - bg[1]), Math.abs(rgb[2] - bg[2]));
      let best = 0;
      const walk = (el: Element, inheritedOpacity: number) => {
        const cs = getComputedStyle(el);
        if (cs.visibility === "hidden" || cs.display === "none") return;
        const opacity = inheritedOpacity * Number(cs.opacity === "" ? 1 : cs.opacity);
        const composite = (paint: { rgb: number[]; a: number }) =>
          paint.rgb.map((v, i) => paint.a * opacity * v + (1 - paint.a * opacity) * bg[i]);
        const isSvg = el instanceof SVGElement;
        if (isSvg) {
          if (cs.stroke !== "none") best = Math.max(best, channelDelta(composite(parse(cs.stroke))));
          if (cs.fill !== "none" && cs.fill !== "currentColor") {
            best = Math.max(best, channelDelta(composite(parse(cs.fill))));
          }
        } else if (
          el.childNodes.length > 0 &&
          Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())
        ) {
          best = Math.max(best, channelDelta(composite(parse(cs.color))));
        }
        for (const child of Array.from(el.children)) walk(child, opacity);
      };
      walk(host, 1);
      const rect = host.getBoundingClientRect();
      return {
        contrast: Math.round(best),
        width: rect.width,
        height: rect.height,
      };
    }, testId);

  for (const theme of ["cupertino", "midnight"] as const) {
    // Stage size so the glyph-window coordinates match the design-shot geometry.
    await win.setViewportSize({ width: 1680, height: 1050 });
    await app.setAppearance(theme === "midnight");
    await expect(win.locator("html")).toHaveAttribute("data-theme", theme);

    // every surface must paint correctly WHILE it is the active one: active-only
    // regressions (e.g. hiding the active rail glyph) otherwise escape (round 10)
    for (const surface of RAIL_IDS) {
      await win.getByTestId(`rail-${surface}`).click();
      await expect(win.getByTestId(`rail-${surface}`)).toHaveAttribute("aria-current", "true");

      for (const id of RAIL_IDS) {
        const rail = await paintInfo(`rail-${id}`);
        expect(rail.contrast, `${theme}/${surface} rail-${id} glyph is invisible`).toBeGreaterThanOrEqual(60);
        expect(rail.width, `${theme}/${surface} rail-${id} collapsed`).toBeGreaterThanOrEqual(24);
        expect(rail.height, `${theme}/${surface} rail-${id} collapsed`).toBeGreaterThanOrEqual(24);
      }

      // the active surface must be accented differently from an inactive neighbor —
      // polled because tab colors transition over ~150ms after the click
      const accentDelta = async (activeId: string, neighborId: string) =>
        await win.evaluate(
          ([activeId2, neighborId2]) => {
            const parse = (el: HTMLElement | null) =>
              el ? (getComputedStyle(el).color.match(/\d+/g) ?? []).slice(0, 3).map(Number) : [0, 0, 0];
            const active = parse(document.querySelector(`[data-testid="rail-${activeId2}"]`));
            const inactive = parse(document.querySelector(`[data-testid="rail-${neighborId2}"]`));
            return Math.max(
              Math.abs(active[0] - inactive[0]),
              Math.abs(active[1] - inactive[1]),
              Math.abs(active[2] - inactive[2]),
            );
          },
          [activeId, neighborId],
        );
      await expect
        .poll(() => accentDelta(surface, RAIL_IDS[(RAIL_IDS.indexOf(surface) + 1) % RAIL_IDS.length]))
        .toBeGreaterThanOrEqual(40);

      // state-independent chrome is re-checked in every state: a CSS rule conditioned
      // on the active surface would otherwise evade a check that runs only once
      for (const part of ["titlebar-logo", "titlebar-name"]) {
        const span = await paintInfo(part);
        expect(span.contrast, `${theme}/${surface} ${part} ink is invisible`).toBeGreaterThanOrEqual(60);
        expect(span.width, `${theme}/${surface} ${part} collapsed`).toBeGreaterThanOrEqual(14);
        expect(span.height, `${theme}/${surface} ${part} collapsed`).toBeGreaterThanOrEqual(12);
      }

      // appearance options paint real ink while SELECTED too (P1 re-review round 13):
      // selected-only hiding of an option must fail the paint gate
      for (const part of ["theme-light", "theme-dark", "theme-system"]) {
        await win.getByTestId(part).click();
        const option = await paintInfo(part);
        expect(option.contrast, `${theme}/${surface} ${part} label is invisible while selected`).toBeGreaterThanOrEqual(
          60,
        );
        expect(option.width, `${theme}/${surface} ${part} collapsed`).toBeGreaterThanOrEqual(20);
        expect(option.height, `${theme}/${surface} ${part} collapsed`).toBeGreaterThanOrEqual(12);
      }
      const run = await paintInfo("run-button");
      expect(run.contrast, `${theme}/${surface} Run label is invisible`).toBeGreaterThanOrEqual(60);
      expect(run.width, `${theme}/${surface} Run button collapsed`).toBeGreaterThanOrEqual(40);
      expect(run.height, `${theme}/${surface} Run button collapsed`).toBeGreaterThanOrEqual(20);

      // rendered glyph geometry + occupancy in THIS active state: a state-conditional
      // `svg { transform: scale(0) }` (round 11) has a zero rect / collapsed ink here
      for (const id of RAIL_IDS) {
        const svgRect = await win.evaluate((id) => {
          const rect = document.querySelector(`[data-testid="rail-${id}"] svg`)?.getBoundingClientRect();
          return { w: rect?.width ?? 0, h: rect?.height ?? 0 };
        }, id);
        expect(svgRect.w, `${theme}/${surface} rail-${id} glyph collapsed`).toBeGreaterThanOrEqual(12);
        expect(svgRect.h, `${theme}/${surface} rail-${id} glyph collapsed`).toBeGreaterThanOrEqual(12);
      }
    }
  }
});

test("titlebar is 52px, drags, and offers Search, theme, and Run", async ({ win }) => {
  const titlebar = win.getByTestId("titlebar");
  await expect(titlebar).toBeVisible();
  await expect(win.getByTestId("titlebar-filename")).toHaveCount(0);
  await expect(win.getByTestId("search-button")).toBeVisible();
  await expect(win.getByRole("tablist")).toHaveCount(0);
  await expect(win.getByTestId("readout")).toHaveCount(0);
  await expect(win.getByTestId("run-button")).toHaveText("Run");
  // enabled in mock/test mode once the canvas has an agent
  await win.evaluate(() => {
    (window as unknown as { __ultraTest?: { loadGateGraph(): void } }).__ultraTest?.loadGateGraph();
  });
  await expect(win.getByTestId("run-button")).toBeEnabled();

  // ~52px bar per design/themes.md; the bar drags the window, controls opt out.
  const box = await titlebar.boundingBox();
  expect(box?.height).toBeGreaterThanOrEqual(50);
  expect(box?.height).toBeLessThanOrEqual(54);
  const appRegion = (testId: string) =>
    win.evaluate((id) => {
      const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      return el ? getComputedStyle(el).getPropertyValue("-webkit-app-region") : "missing";
    }, testId);
  // Browser Chromium computes the opt-out as 'no-drag' (Electron computed 'none').
  expect(await appRegion("titlebar")).toBe("drag");
  expect(await appRegion("run-button")).toMatch(/^(none|no-drag)$/);
});

test("icon rail mirrors the active surface", async ({ win }) => {
  await expect(win.getByTestId("icon-rail")).toBeVisible();
  const railBox = await win.getByTestId("icon-rail").boundingBox();
  expect(railBox?.width).toBeGreaterThanOrEqual(62);
  expect(railBox?.width).toBeLessThanOrEqual(66);

  for (const id of RAIL_IDS) {
    await expect(win.getByTestId(`rail-${id}`)).toBeVisible();
  }
  await expect(win.getByTestId("rail-forge")).toHaveCount(0);
  await expect(win.getByTestId("rail-system")).toHaveCount(0);

  await win.getByTestId("rail-studio").click();
  await expect(win.getByTestId("rail-studio")).toHaveAttribute("aria-current", "true");
  await expect(win.getByTestId("tab-panel")).toBeVisible();
});

test("theme control offers explicit light, dark, and system", async ({ app, win }) => {
  await app.setAppearance(true);
  await expect(win.locator("html")).toHaveAttribute("data-theme", "midnight");

  // system choice keeps following the appearance set above
  await win.getByTestId("theme-system").click();
  await expect(win.getByTestId("theme-system")).toHaveAttribute("aria-checked", "true");
  await expect(win.locator("html")).toHaveAttribute("data-theme", "midnight");
  await app.setAppearance(false);
  await expect(win.locator("html")).toHaveAttribute("data-theme", "cupertino");

  // explicit overrides win over the system appearance
  await win.getByTestId("theme-dark").click();
  await expect(win.getByTestId("theme-dark")).toHaveAttribute("aria-checked", "true");
  await app.setAppearance(true);
  await expect(win.locator("html")).toHaveAttribute("data-theme", "midnight");
  await win.getByTestId("theme-light").click();
  await expect(win.locator("html")).toHaveAttribute("data-theme", "cupertino");
});

test("the native window background follows the active theme", async ({ app, win }) => {
  // Assert the real native paint, not a mirror variable (P1 review finding 4).
  const nativeBackground = () => app.windowBackground().toLowerCase();

  await win.getByTestId("theme-dark").click();
  await expect(win.locator("html")).toHaveAttribute("data-theme", "midnight");
  await expect.poll(nativeBackground).toBe("#0b1120");

  await win.getByTestId("theme-light").click();
  await expect(win.locator("html")).toHaveAttribute("data-theme", "cupertino");
  await expect.poll(nativeBackground).toBe("#f3f4f7");
});
