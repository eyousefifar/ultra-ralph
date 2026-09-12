import { test, expect } from './fixtures'

type Stats = Record<string, number> & {
  finished?: boolean
  currentRunId?: string | null
  settledStatus?: string | null
}
const stats = (win: import('@playwright/test').Page) =>
  win.evaluate(() => (window as unknown as { __ultraTest?: { stats(): Stats } }).__ultraTest?.stats())

// The committed fixture plays a 3-node graph (Spec → Implement → Checker) with
// 15 steps; the host adds run-started/run-finished → 18 stream events, and usage
// totals 128,410 tok · $0.42 — the design's own numbers.
test.describe.serial(() => {
  test('the Run button streams a mock run into the virtualized Timeline and a second run replaces it', async ({ win }) => {
    test.setTimeout(30_000)

    await win.setViewportSize({ width: 1680, height: 1050 })
    await win.getByTestId('tab-timeline').click()
    const runButton = win.getByTestId('run-button')
    await expect(runButton).toBeEnabled()

    await runButton.click()
    await win.getByTestId('run-review-confirm').click()
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 15_000 }).toBe(true)

    const final = (await stats(win)) as Stats
    // 15 fixture steps + started + finished + 3 engine-owned node-completes
    expect(final.events).toBe(21)
    expect(final.lastSeq).toBe(21)
    // the HOST observed the renderer's acks (wire proof, not renderer bookkeeping)
    expect(final.hostAcked).toBeGreaterThanOrEqual(16)
    expect(final.dropped).toBe(0)
    expect(final.tokens).toBe(128410)
    expect(final.costUsd).toBeCloseTo(0.42, 2)

    // the timeline renders the log window: ascending seqs, every row a log
    const projection = await win.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid="timeline-row"]')).map((row) => ({
        seq: Number(row.getAttribute('data-seq')),
        level: row.getAttribute('data-level'),
      })),
    )
    expect(projection.length).toBeGreaterThan(0)
    expect(projection.length).toBeLessThan(18) // virtualized: never the full stream
    for (let i = 1; i < projection.length; i++) {
      expect(projection[i].seq).toBeGreaterThan(projection[i - 1].seq)
    }

    // visible window shows the top of the log…
    await expect(win.getByTestId('timeline-rows')).toContainText('drafting spec sections 1-4')
    // …and scrolling the virtualizer reveals the tail
    await win.getByTestId('timeline-rows').evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    await expect(win.getByTestId('timeline-rows')).toContainText('rubric 9/10 — publish allowed')

    // readout reflects the usage totals
    await expect(win.getByTestId('readout-tokens')).toHaveText('128,410 tok')
    await expect(win.getByTestId('readout-cost')).toHaveText('$0.42')

    // a settled run re-arms the Run button; a second click starts a fresh run that
    // CLEARS the previous surface (events stay 21, not 42) through the real path
    await expect(runButton).toBeEnabled()
    const firstRunId = ((await stats(win)) as Stats).currentRunId
    await runButton.click()
    await win.getByTestId('run-review-confirm').click()
    // the new run gets a fresh host runId before its finished flag can be polled
    await expect.poll(async () => ((await stats(win)) as Stats).currentRunId, { timeout: 15_000 }).not.toBe(firstRunId)
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 15_000 }).toBe(true)
    const second = (await stats(win)) as Stats
    expect(second.events).toBe(21)
    expect(second.logLines).toBe(4)
    expect(second.lastSeq).toBe(21)
    expect(second.dropped).toBe(0)
    await expect(win.getByTestId('readout-tokens')).toHaveText('128,410 tok')
    await expect(win.getByTestId('readout-cost')).toHaveText('$0.42')
  })

  test('a fast burst streams without drops and a fresh run clears the previous one', async ({ win }) => {
    test.setTimeout(30_000)

    await win.setViewportSize({ width: 1680, height: 1050 })
    await win.getByTestId('tab-timeline').click()

    // 60 log lines at ~200 ev/s through the same channel; started directly so the
    // first test's settled run doesn't gate it.
    await win.evaluate(() =>
      (window as unknown as { ultra?: { run: { start(r: { mode: string; fixture: string; approved?: boolean }): void } } }).ultra?.run.start({
        mode: 'mock',
        fixture: 'burst-run.json',
        approved: true, // harness path signs off like the sheet flow
      }),
    )
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 15_000 }).toBe(true)

    const final = (await stats(win)) as Stats
    expect(final.events).toBe(68) // 63 fixture steps + started + finished + 3 completes
    expect(final.logLines).toBe(60)
    expect(final.lastSeq).toBe(68)
    expect(final.dropped).toBe(0)
    // run-finished embeds the host's ack horizon at emission; the trailing acks
    // (seqs 64-65) land after it — window acks at 16/32/48 are the wire proof.
    expect(final.hostAcked).toBeGreaterThanOrEqual(48)

    // fresh-run reset cleared the previous totals, then this run's usage landed
    await expect(win.getByTestId('readout-tokens')).toHaveText('64,000 tok')
    await expect(win.getByTestId('readout-cost')).toHaveText('$0.21')

    // virtualizer still windows the larger stream in a real viewport
    const visible = await win.evaluate(
      () => document.querySelectorAll('[data-testid="timeline-row"]').length,
    )
    expect(visible).toBeGreaterThan(0)
    expect(visible).toBeLessThan(60)
    // tail-follow pins the stream to the newest lines while the reader is at the tail
    await expect(win.getByTestId('timeline-rows')).toContainText('burst line 059')
    await expect(win.getByTestId('timeline-rows')).not.toContainText('burst line 000')
  })

  test('parallel fan-out: three workers complete into a reduce with combined usage', async ({ win }) => {
    test.setTimeout(30_000)

    await win.setViewportSize({ width: 1680, height: 1050 })
    await win.getByTestId('tab-timeline').click()
    await win.evaluate(() =>
      (window as unknown as { ultra?: { run: { start(r: { mode: string; fixture: string; approved?: boolean }): void } } }).ultra?.run.start({
        mode: 'mock',
        fixture: 'fanout-run.json',
        approved: true, // harness path signs off like the sheet flow
      }),
    )
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 15_000 }).toBe(true)

    // every node's lifecycle landed: source + 3 workers + reduce, all ok
    for (const node of ['node-source', 'node-w1', 'node-w2', 'node-w3', 'node-join']) {
      await expect(win.getByTestId(`chip-${node}`)).toHaveAttribute('data-status', 'ok')
    }
    // interleaved worker logs are all present in the streamed window
    await expect(win.getByTestId('timeline-rows')).toContainText('worker 1 scoring segment')
    await expect(win.getByTestId('timeline-rows')).toContainText('worker 2 scoring segment')
    await expect(win.getByTestId('timeline-rows')).toContainText('worker 3 scoring segment')
    await expect(win.getByTestId('timeline-rows')).toContainText('reducing 3 worker payloads')

    // per-node usage summed through the fan-out: 8,001+8,002+8,003+20,000 tok,
    // 0.03×3 workers + 0.09 join
    const final = (await stats(win)) as Stats
    expect(final.dropped).toBe(0)
    await expect(win.getByTestId('readout-tokens')).toHaveText('44,006 tok')
    await expect(win.getByTestId('readout-cost')).toHaveText('$0.18')
  })
})

test('cancel aborts an in-flight mock run and settles cancelled', async ({ win }) => {
  test.setTimeout(20_000)
  await win.getByTestId('tab-timeline').click()
  await win.evaluate(() =>
    (
      window as unknown as { __ultraTest?: { startFixture(name: string): void } }
    ).__ultraTest?.startFixture('slow-run.json'),
  )
  await expect(win.getByTestId('cancel-run')).toBeVisible()
  await win.getByTestId('cancel-run').click()
  await expect.poll(async () => (await stats(win))?.settledStatus, { timeout: 10_000 }).toBe('cancelled')
  await expect(win.getByTestId('run-button')).toBeEnabled()
})
