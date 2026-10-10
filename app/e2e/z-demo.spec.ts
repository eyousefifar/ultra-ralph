import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, _electron, electronExecutable, MAIN_ENTRY, launchEnv } from './fixtures'

// Demo (not CI): launches the real app against the REAL zcode TUI, pre-seeds a
// one-node graph + scratch project + a frozen prompt version (the task), then
// STAYS OPEN so the operator can press Run, watch the harness in the Execution
// tab, and answer its questions.
test('demo: interactive zcode run, app left open for the operator', async () => {
  test.setTimeout(24 * 3_600_000) // a workday: the operator closes the window when done
  const zcode = process.env.DEMO_ZCODE ?? 'zcode'
  const project = process.env.DEMO_PROJECT
  if (!project) throw new Error('DEMO_PROJECT must point at the scratch workspace')
  const task = process.env.DEMO_TASK ?? 'Say hello.'
  const app = await _electron.launch({
    args: [MAIN_ENTRY],
    executablePath: electronExecutable,
    env: launchEnv({
      ULTRA_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-demo-ud-')),
      ULTRA_TEST: '1',
      ULTRA_LIVE_CLI_ZCODE: zcode,
    }),
  })
  const win = await app.firstWindow()
  await win.waitForLoadState('domcontentloaded')
  await win.setViewportSize({ width: 1440, height: 900 })
  // The task is authored as a FROZEN PROMPT VERSION (Studio semantics) — the
  // compiled prompt every node without a pinned ref dispatches. The label
  // stays short: the wire contract caps labels at 80 chars.
  await win.evaluate((t) => {
    ;(window as unknown as { __ultraTest?: { seedPrompt(text: string): number } }).__ultraTest?.seedPrompt(t)
  }, task)
  await win.evaluate((g) => {
    ;(window as unknown as { __ultraTest?: { loadCanvasGraph(graph: unknown): void } }).__ultraTest?.loadCanvasGraph(g)
  }, {
    nodes: [
      { id: 'node-demo', kind: 'agent', agent: 'zcode', label: 'Demo task', position: { x: 120, y: 220 }, inputs: [], output: { id: 'demo-out', kind: 'json' } },
    ],
    edges: [],
  })
  await win.evaluate((p) => {
    ;(window as unknown as { __ultraTest?: { setProjectPath(dir: string): void } }).__ultraTest?.setProjectPath(p)
  }, project)
  // Hand the cockpit to the operator: graph loaded, task frozen, project selected.
  await win.evaluate(() => {
    document.title = 'Ultra Ralph — demo: press Run ▶'
  })
  // Stay open until the OPERATOR closes the window — resolving then keeps the
  // runner from outliving the app (TEST_MODE's window-all-closed never quits,
  // so 'close' is the only lifecycle signal we get).
  await new Promise<void>((resolve) => {
    win.once('close', () => resolve())
  })
})
