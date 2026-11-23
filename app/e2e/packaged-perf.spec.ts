import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, _electron, isolatedPackagedUserData, packagedLaunchArgs } from './fixtures'

// Outcome 5, packaged half: the same budgets measured against the PACKAGED
// build (release/mac-arm64/Ultra Ralph.app) instead of the dev harness —
// cold start < 3 s, RSS < 300 MB, 40-node pan p95 < 33 ms. The suite skips
// cleanly when no packaged build exists so `verify` stays green from source.

const PACKAGED_APP = path.resolve('release/mac-arm64/Ultra Ralph.app/Contents/MacOS/Ultra Ralph')
const PACKAGED = fs.existsSync(PACKAGED_APP)

const OPERATOR_USER_DATA_ROOT = path.join(os.homedir(), 'Library', 'Application Support')

function realpath(p: string): string {
  const resolved = path.resolve(p)
  try {
    return fs.realpathSync(resolved)
  } catch {
    return resolved
  }
}

function isInside(dir: string, root: string): boolean {
  const resolved = realpath(dir)
  const resolvedRoot = realpath(root)
  return resolved === resolvedRoot || resolved.startsWith(resolvedRoot + path.sep)
}

// The packaged build disables harness mode main-side (app.isPackaged), so the
// app runs the real startup path (auto-updater probe, production flags) against
// an isolated --user-data-dir. ULTRA_TEST only enables the renderer test bridge.

async function launchPackaged() {
  const userData = isolatedPackagedUserData()
  try {
    const app = await _electron.launch({
      executablePath: PACKAGED_APP,
      args: packagedLaunchArgs(userData),
    })
    return { app, userData }
  } catch (err) {
    fs.rmSync(userData, { recursive: true, force: true })
    throw err
  }
}

async function closePackaged(app: { close(): Promise<void> } | undefined, userData: string) {
  await app?.close()
  fs.rmSync(userData, { recursive: true, force: true })
}

test('packaged launch args include an isolated user-data-dir, not the operator profile', () => {
  const userData = isolatedPackagedUserData()
  try {
    const args = packagedLaunchArgs(userData)
    const dirArg = args.find((a) => a.startsWith('--user-data-dir='))
    expect(dirArg).toBeTruthy()
    const dir = dirArg!.slice('--user-data-dir='.length)
    expect(path.resolve(dir)).toBe(path.resolve(userData))
    expect(isInside(dir, OPERATOR_USER_DATA_ROOT)).toBe(false)
    expect(isInside(dir, os.tmpdir())).toBe(true)
  } finally {
    fs.rmSync(userData, { recursive: true, force: true })
  }
})

test('packaged cold start: first window paints in under 3 seconds', async () => {
  test.skip(!PACKAGED, 'no packaged build — run `npm run dist` first')
  test.setTimeout(30_000)
  const userData = isolatedPackagedUserData()
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
  try {
    const started = Date.now()
    app = await _electron.launch({
      executablePath: PACKAGED_APP,
      args: packagedLaunchArgs(userData),
    })
    const win = await app.firstWindow()
    await win.waitForLoadState('domcontentloaded')
    const elapsed = Date.now() - started
    console.log(`[perf-packaged] cold start (launch → domcontentloaded): ${elapsed}ms`)
    expect(elapsed).toBeLessThan(3_000)
    const actual = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'))
    expect(isInside(actual, OPERATOR_USER_DATA_ROOT), `userData=${actual}`).toBe(false)
    expect(isInside(actual, userData), `userData=${actual} scratch=${userData}`).toBe(true)
  } finally {
    await closePackaged(app, userData)
  }
})

test('packaged RSS stays under 300 MB', async () => {
  test.skip(!PACKAGED, 'no packaged build — run `npm run dist` first')
  test.setTimeout(30_000)
  const { app, userData } = await launchPackaged()
  try {
    const win = await app.firstWindow()
    await win.waitForLoadState('domcontentloaded')
    const rssMB = await app.evaluate(() => process.memoryUsage().rss / 1024 / 1024)
    console.log(`[perf-packaged] main-process RSS: ${rssMB.toFixed(1)} MB`)
    expect(rssMB).toBeLessThan(300)
  } finally {
    await closePackaged(app, userData)
  }
})

test('packaged 40-node canvas keeps p95 frame time under 33ms while panning', async () => {
  test.skip(!PACKAGED, 'no packaged build — run `npm run dist` first')
  test.setTimeout(60_000)
  const { app, userData } = await launchPackaged()
  try {
    const win = await app.firstWindow()
    await win.waitForLoadState('domcontentloaded')
    await win.setViewportSize({ width: 1680, height: 1050 })
    await win.getByTestId('rail-graph').click()
    for (let i = 0; i < 40; i++) {
      await win.getByTestId('add-agent').click()
    }
    await expect(win.locator('.react-flow__node')).toHaveCount(40)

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
            if (frames < 120) requestAnimationFrame(step)
            else resolve(deltas)
          }
          requestAnimationFrame(step)
          const pane = document.querySelector('.react-flow__viewport')?.parentElement ?? document.body
          let x = 0
          const wheel = setInterval(() => {
            x += 120
            pane.dispatchEvent(new WheelEvent('wheel', { deltaX: -120, deltaY: 0, bubbles: true }))
            void x
          }, 16)
          setTimeout(() => {
            clearInterval(wheel)
          }, 2_200)
        }),
    )
    const sorted = [...samples].sort((a, b) => a - b)
    const p95 = sorted[Math.floor(sorted.length * 0.95)]
    console.log(`[perf-packaged] 40-node pan p95 frame time: ${p95?.toFixed(1)}ms (median ${sorted[Math.floor(sorted.length / 2)]?.toFixed(1)}ms)`)
    expect(p95).toBeLessThan(33)
  } finally {
    await closePackaged(app, userData)
  }
})
