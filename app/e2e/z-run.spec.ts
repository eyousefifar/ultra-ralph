import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { test, expect, _electron, electronExecutable, MAIN_ENTRY, launchEnv } from './fixtures'

// REAL-HARNESS verification (manual-grade, run on demand): the actual zcode
// TUI boots in the PTY, the task is pasted, the operator (this driver) answers
// permission dialogs and quits the harness — the node completes on the clean
// exit and the payload flows. One real task is spent per run.

const stats = (win: Page) =>
  win.evaluate(() =>
    (window as unknown as { __ultraTest?: { stats(): Record<string, unknown> } }).__ultraTest?.stats(),
  )

const termText = (win: Page, sessionId: string): Promise<string> =>
  win.evaluate(
    (id) => (window as unknown as { __ultra?: { termText?: (id: string) => string } }).__ultra?.termText?.(id) ?? '',
    sessionId,
  )

const termInput = (win: Page, sessionId: string, data: string): Promise<void> =>
  win.evaluate(
    (args) => {
      ;(window as unknown as { __ultra?: { termInput?: (id: string, data: string) => void } }).__ultra?.termInput?.(args.sessionId, args.data)
    },
    { sessionId, data },
  )

async function activeSessionId(win: Page): Promise<string> {
  const testid = await win.locator('[data-testid^="session-tab-"]').first().getAttribute('data-testid')
  expect(testid).toBeTruthy()
  return testid!.replace('session-tab-', '')
}

test('real harness TUI: dispatch, permission, quit-to-complete', async () => {
  test.setTimeout(300_000)
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-zcode-live-'))
  fs.writeFileSync(path.join(project, 'README.md'), '# zcode live demo sandbox\n')
  const harness = process.env.LIVE_HARNESS ?? 'zcode'
  const task = 'Create a file named TERMINALS.md with exactly three short bullet points on why PTYs matter for agent tooling. Keep the whole file under 10 lines.'
  const app = await _electron.launch({
    args: [MAIN_ENTRY],
    executablePath: electronExecutable,
    env: launchEnv({
      ULTRA_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-zlive-ud-')),
      ULTRA_TEST: '1',
      [`ULTRA_LIVE_CLI_${harness.toUpperCase()}`]: harness,
    }),
  })
  const win = await app.firstWindow()
  await win.waitForLoadState('domcontentloaded')
  await win.setViewportSize({ width: 1440, height: 900 })
  await win.evaluate((t) => {
    ;(window as unknown as { __ultraTest?: { seedPrompt(text: string): number } }).__ultraTest?.seedPrompt(t)
  }, task)
  await win.evaluate((g) => {
    ;(window as unknown as { __ultraTest?: { loadCanvasGraph(graph: unknown): void } }).__ultraTest?.loadCanvasGraph(g)
  }, {
    nodes: [
      { id: 'node-live', kind: 'agent', agent: harness, label: 'Live task', position: { x: 120, y: 220 }, inputs: [], output: { id: 'o', kind: 'json' } },
    ],
    edges: [],
  })
  await win.evaluate((p) => {
    ;(window as unknown as { __ultraTest?: { setProjectPath(dir: string): void } }).__ultraTest?.setProjectPath(p)
  }, project)
  await win.getByTestId('run-button').click()
  await win.getByTestId('run-review-confirm').click()
  await win.getByTestId('tab-execution').click()
  const sessionId = await activeSessionId(win)

  // 1. the harness TUI boots: the buffer carries real output (not blank rows)
  await expect
    .poll(async () => (await termText(win, sessionId)).replace(/[\s·]/g, '').length, { timeout: 30_000 })
    .toBeGreaterThan(40)
  // 2. the task is pasted into the editor
  await expect.poll(async () => termText(win, sessionId), { timeout: 20_000 }).toContain('TERMINALS.md')

  // 3. operator loop: answer dialogs; when the harness writes the output-
  //    protocol payload into its workspace, the task is DONE — quit it.
  let quitSent = false
  const started = Date.now()
  while (Date.now() - started < 240_000) {
    const text = await termText(win, sessionId)
    if (!quitSent) {
      if (/Permission ·/.test(text) || /Allow once/.test(text)) {
        await termInput(win, sessionId, '1')
        await win.waitForTimeout(500)
        continue
      }
      if (/Allow\b[^\n]*\?/.test(text) || /approve[^\n]*\?/i.test(text)) {
        await termInput(win, sessionId, 'y')
        await win.waitForTimeout(500)
        continue
      }
      if (/Ready to implement\?/.test(text)) {
        await termInput(win, sessionId, '1')
        await win.waitForTimeout(500)
        continue
      }
    }
    // semantic completion: the payload file appears in THIS run's isolated
    // workspace (glob scoped to the runId — stale workspaces from crashed
    // runs would else fire a premature quit)
    const currentRun = String((await stats(win))?.currentRunId ?? '')
    let payloadPath: string | undefined
    if (currentRun !== '') {
      for await (const entry of fs.promises.glob(`ultra-ws-${currentRun}-*/p-*/w-*/ultra-output.md`, { cwd: os.tmpdir() })) {
        payloadPath = path.join(os.tmpdir(), entry)
      }
    }
    if (!quitSent && payloadPath !== undefined) {
      quitSent = true
      await win.screenshot({ path: '/tmp/ultra-live-before-exit.png' })
      await termInput(win, sessionId, '/quit')
      await termInput(win, sessionId, '\r')
    }
    const s = (await stats(win)) ?? {}
    if (s.finished === true) break
    if (quitSent && Date.now() - started > 60_000 && (await stats(win))?.running === true) {
      // still alive after the first quit attempt: alternate affordances
      await termInput(win, sessionId, '/exit')
      await termInput(win, sessionId, '\r')
      await termInput(win, sessionId, '\x03')
      await win.waitForTimeout(3_000)
    }
    await win.waitForTimeout(1_500)
  }

  // 4. the run settles ok on the clean exit, payload = zcode's final message
  const final = await stats(win)
  console.log('FINAL', JSON.stringify(final))
  expect(final?.finished).toBe(true)
  await win.getByTestId('tab-timeline').click()
  await expect(win.getByTestId('chip-node-live')).toHaveAttribute('data-status', 'ok', { timeout: 15_000 })
  await expect(win.getByTestId('timeline-rows')).toContainText('TERMINALS.md')
  await expect(win.getByTestId('run-error')).toHaveCount(0)
  await win.screenshot({ path: '/tmp/ultra-live-done.png' })
  await app.close()
})
