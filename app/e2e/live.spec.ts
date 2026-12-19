import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { test, expect, _electron, electronExecutable, MAIN_ENTRY, launchEnv } from './fixtures'
import { BASH, writeFakeUntilExit, writeFakeWorker } from './pty-fakes'

// Live runs follow canvas order, one agent at a time. Completion is the PTY
// exit after the harness produced output. A missing per-agent route fails
// that agent when it is reached. It does not borrow another agent's CLI.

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
      ;(window as unknown as { __ultra?: { termInput?: (id: string, data: string) => void } }).__ultra?.termInput?.(
        args.sessionId,
        args.data,
      )
    },
    { sessionId, data },
  )

async function waitingSessionId(win: Page): Promise<string> {
  const pty = await win.locator('[data-state="running"][data-pty]').first().getAttribute('data-pty')
  expect(pty).toBeTruthy()
  return pty!
}

async function seedSelectedProject(win: Page): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-project-'))
  fs.writeFileSync(path.join(dir, 'dirty.txt'), 'UNCOMMITTED_ALPHA')
  await win.evaluate((p) => {
    ;(window as unknown as { __ultraTest?: { setProjectPath(dir: string): void } }).__ultraTest?.setProjectPath(p)
  }, dir)
  return dir
}

async function loadCanvas(win: Page, graph: unknown): Promise<void> {
  await win.evaluate((payload) => {
    ;(window as unknown as { __ultraTest?: { loadCanvasGraph(graph: unknown): void } }).__ultraTest?.loadCanvasGraph(payload)
  }, graph)
}

async function confirmLive(win: Page): Promise<void> {
  await win.getByTestId('run-button').click()
  await expect(win.getByTestId('run-review')).toBeVisible()
  await expect(win.getByTestId('transport-live')).toBeEnabled()
  await win.getByTestId('transport-live').click()
  await expect(win.getByTestId('run-review')).toContainText(
    'This opens the harness terminals. The run does not finish on its own.',
  )
  await win.getByTestId('run-review-approve').check()
  await win.getByTestId('run-review-confirm').click()
}

function agent(id: string, kind: string, label: string, x: number) {
  return { id, kind: 'agent', agent: kind, label, md: `${id}.md`, purpose: label, position: { x, y: 220 } }
}

test.describe(() => {
  test('the Run button starts an interactive live run and each agent uses its own CLI route', async () => {
    test.setTimeout(45_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-live-'))
    const zcodeScript = writeFakeUntilExit(dir, 'zcode-fake.sh', 'zcode-fake ran')
    const codexScript = writeFakeWorker(dir, 'codex-fake.sh', 'codex-fake ran')
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-live-ud-'))
    const app = await _electron.launch({
      args: [MAIN_ENTRY],
      executablePath: electronExecutable,
      env: launchEnv({
        ULTRA_USER_DATA: userData,
        ULTRA_TEST: '1',
        ULTRA_LIVE_CLI_ZCODE: BASH,
        ULTRA_LIVE_CLI_ARGS_ZCODE: zcodeScript,
        ULTRA_LIVE_CLI_CODEX: BASH,
        ULTRA_LIVE_CLI_ARGS_CODEX: codexScript,
      }),
    })
    const win = await app.firstWindow()
    await win.waitForLoadState('domcontentloaded')
    await win.setViewportSize({ width: 1680, height: 1050 })
    await seedSelectedProject(win)
    await loadCanvas(win, {
      nodes: [agent('node-live-a', 'zcode', 'Live A', 80), agent('node-live-b', 'codex', 'Live B', 400)],
      edges: [],
    })
    await expect(win.getByTestId('run-button')).toBeEnabled()
    await confirmLive(win)
    await expect(win.getByTestId('run-button')).toHaveText('Stop')
    await expect(win.getByTestId('session-tab-node-live-a')).toBeVisible()
    await expect(win.getByTestId('session-tab-node-live-b')).toHaveCount(0)

    const first = await waitingSessionId(win)
    await expect.poll(async () => termText(win, first), { timeout: 15_000 }).toContain('FAKE zcode-fake ran ready')
    await termInput(win, first, '/exit\r')
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 30_000 }).toBe(true)
    await win.getByTestId('rail-timeline').click()
    await expect(win.getByTestId('chip-node-live-a')).toHaveAttribute('data-status', 'ok')
    await expect(win.getByTestId('chip-node-live-b')).toHaveAttribute('data-status', 'ok')
    const rows = await win.getByTestId('timeline-rows').textContent()
    expect(rows).toContain('zcode-fake ran')
    expect(rows).toContain('codex-fake ran')
    expect(rows!.indexOf('zcode-fake ran')).toBeLessThan(rows!.indexOf('codex-fake ran'))
    await expect(win.getByTestId('run-button')).toBeEnabled()
    await app.close()
  })

  test('canvas order runs the agent that was authored first, not the edge source', async () => {
    test.setTimeout(45_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-live-'))
    const zcodeScript = writeFakeWorker(dir, 'zcode-fake.sh', 'upstream ran')
    const codexScript = writeFakeUntilExit(dir, 'codex-fake.sh', 'downstream ran')
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-live-ud-'))
    const app = await _electron.launch({
      args: [MAIN_ENTRY],
      executablePath: electronExecutable,
      env: launchEnv({
        ULTRA_USER_DATA: userData,
        ULTRA_TEST: '1',
        ULTRA_LIVE_CLI_ZCODE: BASH,
        ULTRA_LIVE_CLI_ARGS_ZCODE: zcodeScript,
        ULTRA_LIVE_CLI_CODEX: BASH,
        ULTRA_LIVE_CLI_ARGS_CODEX: codexScript,
      }),
    })
    const win = await app.firstWindow()
    await win.waitForLoadState('domcontentloaded')
    await win.setViewportSize({ width: 1680, height: 1050 })
    await seedSelectedProject(win)
    // B is authored before A. The edge still points A → B. The schedule is canvas order.
    await loadCanvas(win, {
      nodes: [agent('node-order-b', 'codex', 'Order B', 400), agent('node-order-a', 'zcode', 'Order A', 80)],
      edges: [{ id: 'edge-a-b', source: 'node-order-a', target: 'node-order-b' }],
    })
    await confirmLive(win)
    await expect(win.getByTestId('session-tab-node-order-b')).toBeVisible()
    await expect(win.getByTestId('session-tab-node-order-a')).toHaveCount(0)
    const first = await waitingSessionId(win)
    await expect.poll(async () => termText(win, first), { timeout: 15_000 }).toContain('FAKE downstream ran ready')
    await termInput(win, first, '/exit\r')
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 30_000 }).toBe(true)
    await win.getByTestId('rail-timeline').click()
    const rows = await win.getByTestId('timeline-rows').textContent()
    expect(rows).toContain('downstream ran')
    expect(rows).toContain('upstream ran')
    expect(rows!.indexOf('downstream ran')).toBeLessThan(rows!.indexOf('upstream ran'))
    await expect(win.getByTestId('chip-node-order-b')).toHaveAttribute('data-status', 'ok')
    await expect(win.getByTestId('chip-node-order-a')).toHaveAttribute('data-status', 'ok')
    await app.close()
  })

  test('a later agent with no CLI route fails when it is reached', async () => {
    test.setTimeout(45_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-live-'))
    const claudeScript = writeFakeUntilExit(dir, 'claude-fake.sh', 'claude-fake ran')
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-live-ud-'))
    const app = await _electron.launch({
      args: [MAIN_ENTRY],
      executablePath: electronExecutable,
      env: launchEnv({
        ULTRA_USER_DATA: userData,
        ULTRA_TEST: '1',
        ULTRA_LIVE_CLI_CLAUDE: BASH,
        ULTRA_LIVE_CLI_ARGS_CLAUDE: claudeScript,
        // Source tests stay offline. An installed grok on PATH is a real route.
        PATH: '/usr/bin:/bin',
      }),
    })
    const win = await app.firstWindow()
    await win.waitForLoadState('domcontentloaded')
    await win.setViewportSize({ width: 1680, height: 1050 })
    await seedSelectedProject(win)
    await loadCanvas(win, {
      nodes: [agent('node-live-a', 'claude', 'Live A', 80), agent('node-live-b', 'grok', 'Live B', 400)],
      edges: [],
    })
    await confirmLive(win)
    await expect(win.getByTestId('session-tab-node-live-a')).toBeVisible()
    await expect(win.getByTestId('session-tab-node-live-b')).toHaveCount(0)
    const first = await waitingSessionId(win)
    await expect.poll(async () => termText(win, first), { timeout: 15_000 }).toContain('FAKE claude-fake ran ready')
    await termInput(win, first, '/exit\r')
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 30_000 }).toBe(true)
    await expect.poll(async () => (await stats(win))?.settledStatus).toBe('failed')
    await win.getByTestId('rail-timeline').click()
    await expect(win.getByTestId('chip-node-live-a')).toHaveAttribute('data-status', 'ok')
    await expect(win.getByTestId('chip-node-live-b')).toHaveAttribute('data-status', 'failed')
    await expect(win.getByTestId('timeline-rows')).toContainText('claude-fake ran')
    await expect(win.getByTestId('handoff-row-node-live-b')).toContainText(
      'The route is missing for grok. Nothing was written.',
    )
    await expect(win.getByTestId('run-button')).toBeEnabled()
    await app.close()
  })

  test('an installed harness binary runs in the visible PTY', async () => {
    test.setTimeout(45_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-live-installed-'))
    writeFakeUntilExit(dir, 'droid', 'installed droid')
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-live-ud-'))
    const app = await _electron.launch({
      args: [MAIN_ENTRY],
      executablePath: electronExecutable,
      env: launchEnv({
        ULTRA_USER_DATA: userData,
        ULTRA_TEST: '1',
        ULTRA_MOCK: '1',
        PATH: `${dir}:/usr/bin:/bin`,
      }),
    })
    const win = await app.firstWindow()
    await win.waitForLoadState('domcontentloaded')
    await win.setViewportSize({ width: 1680, height: 1050 })
    await seedSelectedProject(win)
    await loadCanvas(win, {
      nodes: [agent('node-installed', 'zcode', 'Installed', 80)],
      edges: [],
    })
    await confirmLive(win)
    await expect(win.getByTestId('session-tab-node-installed')).toBeVisible()
    const session = await waitingSessionId(win)
    await expect.poll(async () => termText(win, session), { timeout: 15_000 }).toContain('FAKE installed droid ready')
    await termInput(win, session, '/exit\r')
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 30_000 }).toBe(true)
    await win.getByTestId('rail-timeline').click()
    await expect(win.getByTestId('chip-node-installed')).toHaveAttribute('data-status', 'ok')
    await app.close()
  })
})
