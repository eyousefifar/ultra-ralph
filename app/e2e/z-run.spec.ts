import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { test, expect, _electron, electronExecutable, MAIN_ENTRY, launchEnv } from './fixtures'

// Real-harness verification (manual-grade, run on demand): zcode boots in the
// PTY, the task is pasted, the operator answers permission dialogs, and /exit
// is the completion. The run does not finish on its own.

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

async function waitingSessionId(win: Page): Promise<string> {
  const pty = await win.locator('[data-state="running"][data-pty]').first().getAttribute('data-pty')
  expect(pty).toBeTruthy()
  return pty!
}

test('real harness TUI: dispatch, permission, /exit completes the agent', async () => {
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
      ULTRA_LIVE: '1',
      [`ULTRA_LIVE_CLI_${harness.toUpperCase()}`]: harness,
    }),
  })
  const win = await app.firstWindow()
  await win.waitForLoadState('domcontentloaded')
  await win.setViewportSize({ width: 1440, height: 900 })
  await win.evaluate((dir) => {
    ;(window as unknown as { __ultraTest?: { setProjectPath(dir: string): void } }).__ultraTest?.setProjectPath(dir)
  }, project)
  await win.evaluate((agent) => {
    ;(window as unknown as { __ultraTest?: { loadCanvasGraph(graph: unknown): void } }).__ultraTest?.loadCanvasGraph({
      nodes: [
        { id: 'node-live', kind: 'agent', agent, label: 'Live task', md: 'live.md', purpose: 'Write TERMINALS.md', position: { x: 120, y: 220 } },
      ],
      edges: [],
    })
  }, harness)
  await win.evaluate((text) => {
    ;(window as unknown as { __ultraTest?: { seedPrompt(text: string): number } }).__ultraTest?.seedPrompt(text)
  }, task)
  await win.getByTestId('run-button').click()
  await win.getByTestId('transport-live').click()
  await win.getByTestId('run-review-approve').check()
  await win.getByTestId('run-review-confirm').click()
  const sessionId = await waitingSessionId(win)

  await expect
    .poll(async () => (await termText(win, sessionId)).replace(/[\s·]/g, '').length, { timeout: 30_000 })
    .toBeGreaterThan(40)
  await expect.poll(async () => termText(win, sessionId), { timeout: 20_000 }).toContain('TERMINALS.md')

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
      if (text.includes('TERMINALS.md') && /wrote|created|done|saved/i.test(text)) {
        quitSent = true
        await win.screenshot({ path: '/tmp/ultra-live-before-exit.png' })
        await termInput(win, sessionId, '/exit\r')
      }
    }
    const settled = (await stats(win)) ?? {}
    if (settled.finished === true) break
    await win.waitForTimeout(1_500)
  }

  const final = await stats(win)
  console.log('FINAL', JSON.stringify(final))
  expect(final?.finished).toBe(true)
  await win.getByTestId('rail-timeline').click()
  await expect(win.getByTestId('chip-node-live')).toHaveAttribute('data-status', 'ok', { timeout: 15_000 })
  await expect(win.getByTestId('timeline-rows')).toContainText('TERMINALS.md')
  await expect(win.getByTestId('run-error')).toHaveCount(0)
  await win.screenshot({ path: '/tmp/ultra-live-done.png' })
  await app.close()
})
