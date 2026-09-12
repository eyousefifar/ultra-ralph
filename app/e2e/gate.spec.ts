import { test, expect } from './fixtures'

type Stats = Record<string, number> & { finished?: boolean; currentRunId?: string | null }
const stats = (win: import('@playwright/test').Page) =>
  win.evaluate(() => (window as unknown as { __ultraTest?: { stats(): Stats } }).__ultraTest?.stats())

const startFixture = (win: import('@playwright/test').Page, fixture: string) =>
  win.evaluate((f) =>
    (window as unknown as { __ultraTest?: { startFixture(f: string): void } }).__ultraTest?.startFixture(f),
    fixture,
  )

// P5: eval gate, refine loop, replay and attempt comparison (inventory rows
// 5, 6, 9, 10). The gate story: the Checker scores the payload 0-10; below 8/10
// the Publish node is blocked and the checker retries (≤ 2); Publish success
// creates the next graph version. Each test runs a fresh app (isolated stores).
test.describe(() => {
  test('a gate that passes on the third attempt releases Publish and bumps the version', async ({ win }) => {
    test.setTimeout(30_000)
    const fixture = 'gate-pass.json'

    await win.setViewportSize({ width: 1680, height: 1050 })
    await win.evaluate(() =>
      (window as unknown as { __ultraTest?: { loadGateGraph(): void } }).__ultraTest?.loadGateGraph(),
    )
    await win.getByTestId('tab-timeline').click()
    await startFixture(win, fixture)
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 15_000 }).toBe(true)

    // three attempts visible in the stream: rows stamped 1, 2 and 3
    for (const attempt of [1, 2, 3]) {
      const rows = await win.evaluate(
        (a) => document.querySelectorAll(`[data-testid="timeline-row"][data-attempt="${a}"]`).length,
        attempt,
      )
      expect(rows).toBeGreaterThan(0)
    }
    // the gate verdict: third attempt passes 9 ≥ 8
    await expect(win.getByTestId('gate-chip')).toHaveAttribute('data-passed', 'true')
    // Publish ran to completion
    await expect(win.getByTestId('chip-node-publish')).toHaveAttribute('data-status', 'ok')

    // Publish success created the next graph version (v7 → v8)
    await win.getByTestId('tab-graph').click()
    await expect(win.getByTestId('graph-version')).toHaveText('v8')
    await expect(win.locator('.react-flow__edge.gate-passed')).toHaveCount(1)
    // readout: every attempt's usage counted (25,600 tok · $0.26)
    await expect(win.getByTestId('readout-tokens')).toHaveText('25,600 tok')
    await expect(win.getByTestId('readout-cost')).toHaveText('$0.26')
  })

  test('an exhausted gate blocks Publish with a dashed red edge and fails the run', async ({ win }) => {
    test.setTimeout(30_000)
    const fixture = 'gate-block.json'

    await win.evaluate(() =>
      (window as unknown as { __ultraTest?: { loadGateGraph(): void } }).__ultraTest?.loadGateGraph(),
    )
    await win.getByTestId('tab-timeline').click()
    await startFixture(win, fixture)
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 15_000 }).toBe(true)

    // the gate verdict is terminal: attempt 3 still below threshold
    await expect(win.getByTestId('gate-chip')).toHaveAttribute('data-passed', 'false')
    await expect(win.getByTestId('gate-chip')).toContainText('blocked')
    // Publish was skipped, never ran
    await expect(win.getByTestId('chip-node-publish')).toHaveAttribute('data-status', 'skipped')

    // the check edge renders the terminal gate failure on the canvas
    await win.getByTestId('tab-graph').click()
    await expect(win.locator('.react-flow__edge.gate-failed')).toHaveCount(1)
    // version untouched: nothing was published
    await expect(win.getByTestId('graph-version')).toHaveText('v7')
    // readout: only executed work billed (17,300 tok · $0.17)
    await expect(win.getByTestId('readout-tokens')).toHaveText('17,300 tok')
    await expect(win.getByTestId('readout-cost')).toHaveText('$0.17')
  })

  test('replay from a node reuses upstream, invalidates downstream, and diffs attempts', async ({ win }) => {
    test.setTimeout(30_000)
    await win.evaluate(() =>
      (window as unknown as { __ultraTest?: { loadGateGraph(): void } }).__ultraTest?.loadGateGraph(),
    )
    await win.getByTestId('tab-timeline').click()

    // first: a full passing run so the replay controls exist
    await startFixture(win, 'gate-pass.json')
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 15_000 }).toBe(true)
    await win.getByTestId('tab-graph').click()
    await expect(win.getByTestId('graph-version')).toHaveText('v8')
    await win.getByTestId('tab-timeline').click()

    // replay from the checker: source reuses its checkpoint, checker + publish re-run
    const firstRunId = (await stats(win))?.currentRunId
    await win.getByTestId('replay-select').selectOption('node-check')
    await win.getByTestId('replay-button').click()
    // the replay is a NEW run (fresh runId) before its terminal flag can be polled
    await expect.poll(async () => (await stats(win))?.currentRunId, { timeout: 15_000 }).not.toBe(firstRunId)
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 15_000 }).toBe(true)

    // upstream reused, downstream re-executed through the gate again
    await expect(win.getByTestId('chip-node-source')).toHaveAttribute('data-status', 'reused')
    await expect(win.getByTestId('chip-node-check')).toHaveAttribute('data-status', 'ok')
    await expect(win.getByTestId('chip-node-publish')).toHaveAttribute('data-status', 'ok')
    const final = (await stats(win)) as Stats
    expect(final.dropped).toBe(0)
    // the replay re-billed the checker attempts + publish: 20,600 tok this run
    await expect(win.getByTestId('readout-tokens')).toHaveText('20,600 tok')
    // and the replay's publish bump landed (v8 → v9)
    await win.getByTestId('tab-graph').click()
    await expect(win.getByTestId('graph-version')).toHaveText('v9')

    // attempt comparison (inv.row10): failed attempt 1 vs the next scored attempt
    const diff = await win.evaluate(
      () =>
        (
          window as unknown as {
            __ultraTest?: { attemptDiff(id: string): { scoreBefore: number; scoreAfter: number; tokensDelta: number } | null }
          }
        ).__ultraTest?.attemptDiff('node-check'),
    )
    expect(diff).toEqual({ scoreBefore: 6, scoreAfter: 7, tokensDelta: 200 })
  })
})
