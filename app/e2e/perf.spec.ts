import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, _electron, electronExecutable, MAIN_ENTRY, launchEnv } from './fixtures'

// P8 performance budgets (outcome 5). The 100 ev/s playback budget is pinned in
// mock-run + the engine budget unit test; this suite covers the remaining
// machine-level budgets: cold start < 3 s and RSS < 300 MB.
test('cold start: first window paints in under 3 seconds', async () => {
  test.setTimeout(30_000)
  const started = Date.now()
  const app = await _electron.launch({
    args: [MAIN_ENTRY],
    executablePath: electronExecutable,
    env: launchEnv({ ULTRA_TEST: '1', ULTRA_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-perf-')) }),
  })
  const win = await app.firstWindow()
  await win.waitForLoadState('domcontentloaded')
  const elapsed = Date.now() - started
  console.log(`[perf] cold start (launch → domcontentloaded): ${elapsed}ms`)
  expect(elapsed).toBeLessThan(3_000)
  await app.close()
})

test('RSS stays under 300 MB', async ({ app }) => {
  const rssMB = await app.evaluate(() => {
    const mu = process.memoryUsage()
    return mu.rss / 1024 / 1024
  })
  console.log(`[perf] main-process RSS: ${rssMB.toFixed(1)} MB`)
  expect(rssMB).toBeLessThan(300)
})

test('40-node canvas keeps p95 frame time under 33ms while panning', async ({ win }) => {
  await win.setViewportSize({ width: 1680, height: 1050 })
  // build a 40-node graph through the store bridge
  await win.evaluate(() => {
    const store = (
      window as unknown as {
        __ultraTest?: Record<string, unknown>
      }
    ).__ultraTest
    void store
  })
  await win.getByTestId('rail-graph').click()
  // add 40 nodes through the toolbar (the graph contract maximum)
  for (let i = 0; i < 40; i++) {
    await win.getByTestId('add-agent').click()
  }
  await expect(win.locator('.react-flow__node')).toHaveCount(40)

  // Let the initial layout settle before sampling; the first frames after
  // mounting 40 nodes are not representative of steady-state panning.
  await win.waitForTimeout(300)

  // sample ~2s of rAF deltas while the viewport is panned programmatically
  const samples = await win.evaluate(
    async () =>
      new Promise<number[]>((resolve) => {
        const deltas: number[] = []
        let last = performance.now()
        let frames = 0
        const step = (now: number): void => {
          deltas.push(now - last)
          last = now
          frames++
          if (frames < 180) requestAnimationFrame(step)
          else resolve(deltas)
        }
        // two warm-up frames
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(step)))
        // continuous pan: scroll the pane via wheel events while rAF samples
        const pane = document.querySelector('.react-flow__viewport')?.parentElement ?? document.body
        let x = 0
        const wheel = setInterval(() => {
          x += 120
          pane.dispatchEvent(new WheelEvent('wheel', { deltaX: -60, deltaY: 30, bubbles: true }))
        }, 16)
        setTimeout(() => clearInterval(wheel), 2_000)
      }),
  )
  const sorted = [...samples].sort((a, b) => a - b)
  const p95 = sorted[Math.floor(sorted.length * 0.95)]
  const mean = samples.reduce((s, d) => s + d, 0) / samples.length
  console.log(`[perf] pan frames=${samples.length} mean=${mean.toFixed(1)}ms p95=${p95.toFixed(1)}ms`)
  // budget: p95 frame ≤ 33ms (≈30fps floor; 60fps target on real hardware)
  expect(p95).toBeLessThan(33)
})
