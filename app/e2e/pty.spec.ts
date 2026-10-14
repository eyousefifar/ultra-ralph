import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { test, expect, _electron, electronExecutable, MAIN_ENTRY, launchEnv } from './fixtures'
import { BASH, writeFakeWorker, writeFakeAsker, writeFakeSlow } from './pty-fakes'

// Interactive PTY behavior end to end (docs/platform/pty-engine.md,
// terminal-ui.md): the harness is VISIBLE in the Execution tab, the prompt is
// DISPATCHED into it (bracketed paste), the OPERATOR answers its questions by
// typing, tab switches lose nothing (ring replay), and quitting/cancelling
// settles the run. Buffer assertions read the xterm buffer, never the DOM.

interface LaunchOptions {
  fakes: Array<{ agent: string; script: string; argsSuffix?: string }>
}

const stats = (win: Page): Promise<Record<string, unknown> | undefined> =>
  win.evaluate(() =>
    (window as unknown as { __ultraTest?: { stats(): Record<string, unknown> } }).__ultraTest?.stats(),
  )

// The dev hooks are FUNCTIONS on `window.__ultra` — they cannot cross the
// structured-clone boundary, so they must be INVOKED inside the page.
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

/** The currently displayed session id from the Execution tab's session chip. */
async function activeSessionId(win: Page): Promise<string> {
  const testid = await win.locator('[data-testid^="session-tab-"]').first().getAttribute('data-testid')
  expect(testid).toBeTruthy()
  return testid!.replace('session-tab-', '')
}

async function seedSelectedProject(win: Page): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-project-'))
  fs.writeFileSync(path.join(dir, 'dirty.txt'), 'UNCOMMITTED_ALPHA')
  await win.evaluate((p) => {
    ;(
      window as unknown as { __ultraTest?: { setProjectPath(dir: string): void } }
    ).__ultraTest?.setProjectPath(p)
  }, dir)
}

interface LaunchOptions {
  fakes: Array<{ agent: string; script: string; argsSuffix?: string }>
}

async function launch({ fakes }: LaunchOptions): Promise<{ app: Awaited<ReturnType<typeof _electron.launch>>; win: Page }> {
  const routes: Record<string, string> = {
    ULTRA_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-pty-ud-')),
    ULTRA_TEST: '1',
  }
  for (const { agent, script, argsSuffix } of fakes) {
    routes[`ULTRA_LIVE_CLI_${agent}`] = BASH
    routes[`ULTRA_LIVE_CLI_ARGS_${agent}`] = argsSuffix === undefined ? script : `${script} ${argsSuffix}`
  }
  const app = await _electron.launch({
    args: [MAIN_ENTRY],
    executablePath: electronExecutable,
    env: launchEnv(routes),
  })
  const win = await app.firstWindow()
  await win.waitForLoadState('domcontentloaded')
  await win.setViewportSize({ width: 1680, height: 1050 })
  return { app, win }
}

const oneNodeGraph = {
  nodes: [
    // The compiled task is the node label (no studio prompt versions exist in
    // e2e), so 'Pty Alpha One' is the dispatched prompt's first line.
    { id: 'node-pty-a', kind: 'agent', agent: 'zcode', label: 'Pty Alpha One', position: { x: 80, y: 220 }, inputs: [], output: { id: 'a-out', kind: 'json' } },
  ],
  edges: [],
}

test.describe(() => {
  test('the harness is visible, the prompt is dispatched, and completion produces the payload', async () => {
    test.setTimeout(60_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-pty-'))
    const script = writeFakeWorker(dir, 'fake.sh', 'pty-fake ran')
    const { app, win } = await launch({ fakes: [{ agent: 'ZCODE', script }] })
    await win.evaluate((g) => {
      ;(window as unknown as { __ultraTest?: { loadCanvasGraph(graph: unknown): void } }).__ultraTest?.loadCanvasGraph(g)
    }, oneNodeGraph)
    await seedSelectedProject(win)
    await win.getByTestId('run-button').click()
    await win.getByTestId('run-review-confirm').click()

    // the Execution tab shows the session and its terminal, live
    await win.getByTestId('tab-execution').click()
    await expect(win.locator('[data-testid^="session-tab-"]').first()).toBeVisible()
    await expect(win.getByTestId('terminal-container')).toBeVisible()
    const sessionId = await activeSessionId(win)
    // the harness banner is IN THE BUFFER — the operator watches the real thing
    await expect.poll(async () => termText(win, sessionId), { timeout: 15_000 }).toContain('FAKE pty-fake ran ready')
    // the dispatched prompt echoes into the terminal (bracketed paste): the
    // tty echoes the paste verbatim, including the output-protocol head
    await expect.poll(async () => termText(win, sessionId), { timeout: 15_000 }).toContain('Output protocol')

    // completion: sentinel → payload → ok, and the payload rode the paste
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 30_000 }).toBe(true)
    await expect(win.getByTestId('session-tab-' + sessionId)).toHaveAttribute('data-state', 'completed')
    await win.getByTestId('tab-timeline').click()
    await expect(win.getByTestId('timeline-rows')).toContainText('pty-fake ran')
    await expect(win.getByTestId('timeline-rows')).toContainText('dispatched:')
    await expect(win.getByTestId('chip-node-pty-a')).toHaveAttribute('data-status', 'ok')
    await expect(win.getByTestId('run-error')).toHaveCount(0)
    await app.close()
  })

  test('the operator answers the harness question by typing into the terminal', async () => {
    test.setTimeout(60_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-pty-'))
    const script = writeFakeAsker(dir, 'asker.sh', 'ask-fake ran')
    const { app, win } = await launch({ fakes: [{ agent: 'ZCODE', script }] })
    await win.evaluate((g) => {
      ;(window as unknown as { __ultraTest?: { loadCanvasGraph(graph: unknown): void } }).__ultraTest?.loadCanvasGraph(g)
    }, oneNodeGraph)
    await seedSelectedProject(win)
    await win.getByTestId('run-button').click()
    await win.getByTestId('run-review-confirm').click()

    await win.getByTestId('tab-execution').click()
    const sessionId = await activeSessionId(win)
    // the question appears; nobody has answered
    await expect.poll(async () => termText(win, sessionId), { timeout: 15_000 }).toContain('Proceed with the change? [y/n]')
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 3_000 }).toBe(false)
    // THE INTERACTION: the operator types the answer into the terminal
    await termInput(win, sessionId, 'y\r')
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 30_000 }).toBe(true)
    await win.getByTestId('tab-timeline').click()
    await expect(win.getByTestId('timeline-rows')).toContainText('answer: y')
    await expect(win.getByTestId('chip-node-pty-a')).toHaveAttribute('data-status', 'ok')
    await app.close()
  })

  test('tab switching loses nothing: the buffer is intact after a round-trip', async () => {
    test.setTimeout(60_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-pty-'))
    const script = writeFakeSlow(dir, 'slow.sh', 'slow-fake')
    const { app, win } = await launch({ fakes: [{ agent: 'ZCODE', script }] })
    await win.evaluate((g) => {
      ;(window as unknown as { __ultraTest?: { loadCanvasGraph(graph: unknown): void } }).__ultraTest?.loadCanvasGraph(g)
    }, oneNodeGraph)
    await seedSelectedProject(win)
    await win.getByTestId('run-button').click()
    await win.getByTestId('run-review-confirm').click()

    await win.getByTestId('tab-execution').click()
    const sessionId = await activeSessionId(win)
    await expect.poll(async () => termText(win, sessionId), { timeout: 15_000 }).toContain('FAKE slow-fake ready')
    // round-trip while the session is STILL RUNNING: detach → dispose →
    // attach again; the run-host ring must refill the buffer
    await win.getByTestId('tab-graph').click()
    await win.getByTestId('tab-execution').click()
    await expect(win.getByTestId('terminal-container')).toBeVisible()
    const sessionId2 = await activeSessionId(win)
    expect(sessionId2).toBe(sessionId)
    await expect.poll(async () => termText(win, sessionId2), { timeout: 15_000 }).toContain('FAKE slow-fake ready')
    // still running — nothing completed during the switch
    await expect(win.getByTestId('session-tab-' + sessionId2)).toHaveAttribute('data-state', /starting|running/)
    // cleanup: kill the harness and settle the run
    await win.getByTestId('execution-kill').click()
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 30_000 }).toBe(true)
    await app.close()
  })

  test('cancelling the run kills the harness group and settles cancelled', async () => {
    test.setTimeout(60_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-pty-'))
    const script = writeFakeSlow(dir, 'slow.sh', 'cancel-fake')
    const { app, win } = await launch({ fakes: [{ agent: 'ZCODE', script }] })
    await win.evaluate((g) => {
      ;(window as unknown as { __ultraTest?: { loadCanvasGraph(graph: unknown): void } }).__ultraTest?.loadCanvasGraph(g)
    }, oneNodeGraph)
    await seedSelectedProject(win)
    await win.getByTestId('run-button').click()
    await win.getByTestId('run-review-confirm').click()
    // cancel-run lives on the timeline surface
    await win.getByTestId('tab-timeline').click()
    await expect(win.getByTestId('cancel-run')).toBeVisible()
    // give the harness a moment to spawn, then cancel the whole run
    await win.waitForTimeout(1_500)
    await win.getByTestId('cancel-run').click()
    await expect.poll(async () => (await stats(win))?.settledStatus, { timeout: 30_000 }).toBe('cancelled')
    await expect(win.getByTestId('run-button')).toBeEnabled()
    // no harness was left behind: the run settled with the group reaped
    await expect(win.getByTestId('run-error')).toHaveCount(0)
    await app.close()
  })

  test('a gated live graph is refused before anything spawns', async () => {
    test.setTimeout(30_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-pty-'))
    const script = writeFakeWorker(dir, 'fake.sh', 'gated-fake')
    const { app, win } = await launch({ fakes: [{ agent: 'ZCODE', script }] })
    await win.getByTestId('tab-timeline').click()
    // live starts require a selected project (the renderer guards on it)
    await seedSelectedProject(win)
    // bridge straight into live start: a gate on the checker blocks publish
    await win.evaluate((g) => {
      ;(window as unknown as { __ultraTest?: { startLive(graph: unknown): void } }).__ultraTest?.startLive(g)
    }, {
      id: 'graph-gated',
      nodes: [
        { id: 'node-gate-src', agent: 'zcode', label: 'Source', prompt: 'source', inputs: [], output: { id: 'src-out', kind: 'json' } },
        { id: 'node-gate-check', agent: 'zcode', label: 'Checker', prompt: 'check', inputs: [{ id: 'c-in', kind: 'json' }], output: { id: 'c-out', kind: 'json' } },
        { id: 'node-gate-pub', agent: 'zcode', label: 'Publish', prompt: 'publish', inputs: [{ id: 'p-in', kind: 'json' }], output: { id: 'p-out', kind: 'json' } },
      ],
      edges: [
        { id: 'edge-1', source: 'node-gate-src', target: 'node-gate-check', kind: 'check' },
        { id: 'edge-2', source: 'node-gate-check', target: 'node-gate-pub', kind: 'data' },
      ],
      gates: [{ at: 'node-gate-check', blocks: 'node-gate-pub', minScore: 7 }],
    })
    await expect(win.getByTestId('run-error')).toContainText('interactive live runs do not support gates', { timeout: 10_000 })
    await expect(win.getByTestId('chip-node-gate-src')).toHaveCount(0)
    await app.close()
  })
})
