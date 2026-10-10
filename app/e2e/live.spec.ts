import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, _electron, electronExecutable, MAIN_ENTRY, launchEnv } from './fixtures'
import { BASH, writeFakeWorker, writeFakeSkillProbe } from './pty-fakes'

// Interactive live runs (docs/platform/pty-engine.md): with CLI routes
// configured host-side, a live run spawns each node's harness inside a real
// PTY through the same engine contract. r2: the PRODUCTION Run button drives
// live mode (not the test bridge), and per-agent routes
// (ULTRA_LIVE_CLI_<AGENT>) work without the generic fallback.

const stats = (win: import('@playwright/test').Page) =>
  win.evaluate(() =>
    (window as unknown as { __ultraTest?: { stats(): Record<string, unknown> } }).__ultraTest?.stats(),
  )

/** Live start refuses without a selected project. Native dialog is main-owned;
 *  the harness seeds the path the title-bar picker would have returned. */
async function seedSelectedProject(win: import('@playwright/test').Page): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-project-'))
  fs.writeFileSync(path.join(dir, 'dirty.txt'), 'UNCOMMITTED_ALPHA')
  await win.evaluate((p) => {
    ;(
      window as unknown as { __ultraTest?: { setProjectPath(dir: string): void } }
    ).__ultraTest?.setProjectPath(p)
  }, dir)
  return dir
}

test.describe(() => {
  test('the Run button starts an interactive live run and each agent uses its own CLI route', async () => {
    test.setTimeout(45_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-live-'))
    const zcodeScript = writeFakeWorker(dir, 'zcode-fake.sh', 'zcode-fake ran')
    const codexScript = writeFakeWorker(dir, 'codex-fake.sh', 'codex-fake ran')
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-live-ud-'))
    // per-agent routes ONLY — the generic ULTRA_LIVE_CLI is deliberately absent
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
    await win.getByTestId('tab-timeline').click()

    // Author the canvas graph through the bridge, then press the REAL Run button.
    await win.evaluate((g) => {
      const api = (window as unknown as { __ultraTest?: { loadCanvasGraph(graph: unknown): void } }).__ultraTest
      api?.loadCanvasGraph(g)
    }, {
      nodes: [
        { id: 'node-live-a', kind: 'agent', agent: 'zcode', label: 'Live A', prompt: 'work on alpha', position: { x: 80, y: 220 }, inputs: [], output: { id: 'a-out', kind: 'json' } },
        { id: 'node-live-b', kind: 'agent', agent: 'codex', label: 'Live B', prompt: 'work on beta', position: { x: 400, y: 220 }, inputs: [], output: { id: 'b-out', kind: 'json' } },
      ],
      edges: [],
    })
    await seedSelectedProject(win)
    const runButton = win.getByTestId('run-button')
    await expect(runButton).toBeEnabled()
    await runButton.click()
    // the blocking review sheet gates the run (frame 3) and discloses the
    // interactive terminal + output protocol
    await expect(win.getByTestId('run-review')).toBeVisible()
    await expect(win.getByTestId('run-review-rights')).toContainText('live terminal')
    await win.getByTestId('run-review-confirm').click()
    await expect(win.getByTestId('cancel-run')).toBeVisible()

    await expect.poll(async () => (await stats(win))?.finished, { timeout: 30_000 }).toBe(true)
    await expect(win.getByTestId('chip-node-live-a')).toHaveAttribute('data-status', 'ok')
    await expect(win.getByTestId('chip-node-live-b')).toHaveAttribute('data-status', 'ok')
    // each node's payload carries its OWN agent's marker — per-agent routing
    await expect(win.getByTestId('timeline-rows')).toContainText('zcode-fake ran')
    await expect(win.getByTestId('timeline-rows')).toContainText('codex-fake ran')
    await expect(win.getByTestId('run-error')).toHaveCount(0)
    // the settled run re-arms the control
    await expect(runButton).toBeEnabled()
    await app.close()
  })

  test('a connected graph authored out of order executes in edge order', async () => {
    test.setTimeout(45_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-live-'))
    const zcodeScript = writeFakeWorker(dir, 'zcode-fake.sh', 'upstream ran')
    const codexScript = writeFakeWorker(dir, 'codex-fake.sh', 'downstream ran')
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
    await win.getByTestId('tab-timeline').click()
    // authored DOWNSTREAM-FIRST: B is drawn before A, one data edge A → B.
    // Canvas insertion order is draw order — the run must follow the EDGE.
    await win.evaluate((g) => {
      const api = (window as unknown as { __ultraTest?: { loadCanvasGraph(graph: unknown): void } }).__ultraTest
      api?.loadCanvasGraph(g)
    }, {
      nodes: [
        { id: 'node-order-b', kind: 'agent', agent: 'codex', label: 'Order B', prompt: 'downstream task', position: { x: 400, y: 220 }, inputs: [{ id: 'b-in', kind: 'json' }], output: { id: 'b-out', kind: 'json' } },
        { id: 'node-order-a', kind: 'agent', agent: 'zcode', label: 'Order A', prompt: 'upstream task', position: { x: 80, y: 220 }, inputs: [], output: { id: 'a-out', kind: 'json' } },
      ],
      edges: [
        { id: 'edge-a-b', source: 'node-order-a', sourcePort: 'a-out', target: 'node-order-b', targetPort: 'b-in', kind: 'data', onTheWire: 'json → json', runStatus: 'idle' },
      ],
    })
    await seedSelectedProject(win)
    await win.getByTestId('run-button').click()
    await win.getByTestId('run-review-confirm').click()
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 30_000 }).toBe(true)
    // upstream A's payload precedes downstream B's in the timeline
    const rows = await win.getByTestId('timeline-rows').textContent()
    expect(rows).toContain('upstream ran')
    expect(rows).toContain('downstream ran')
    expect(rows!.indexOf('upstream ran')).toBeLessThan(rows!.indexOf('downstream ran'))
    await app.close()
  })

  test('an attached skill is materialized into the node workspace, and only there', async () => {
    test.setTimeout(45_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-live-'))
    // node A expects its advertised paths; node B (no attachments) must NOT
    // see A's skill packages: per-node workspace isolation (P8 review r4)
    const probeA = writeFakeSkillProbe(dir, 'probe-a.sh', 'yes')
    const probeB = writeFakeSkillProbe(dir, 'probe-b.sh', 'no')
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-live-ud-'))
    const app = await _electron.launch({
      args: [MAIN_ENTRY],
      executablePath: electronExecutable,
      env: launchEnv({
        ULTRA_USER_DATA: userData,
        ULTRA_TEST: '1',
        ULTRA_LIVE_CLI_ZCODE: BASH,
        ULTRA_LIVE_CLI_ARGS_ZCODE: `${probeA} yes`,
        ULTRA_LIVE_CLI_CODEX: BASH,
        ULTRA_LIVE_CLI_ARGS_CODEX: `${probeB} no`,
      }),
    })
    const win = await app.firstWindow()
    await win.waitForLoadState('domcontentloaded')
    await win.setViewportSize({ width: 1680, height: 1050 })
    // two agent nodes on the canvas; only the FIRST gets the attachment
    await win.evaluate((g) => {
      const api = (window as unknown as { __ultraTest?: { loadCanvasGraph(graph: unknown): void } }).__ultraTest
      api?.loadCanvasGraph(g)
    }, {
      nodes: [
        { id: 'node-skill-a', kind: 'agent', agent: 'zcode', label: 'Skilled', prompt: 'check skills', position: { x: 80, y: 220 }, inputs: [], output: { id: 'sa-out', kind: 'json' } },
        { id: 'node-skill-b', kind: 'agent', agent: 'codex', label: 'Bystander', prompt: 'check nothing', position: { x: 400, y: 220 }, inputs: [], output: { id: 'sb-out', kind: 'json' } },
      ],
      edges: [],
    })
    // a library skill attached to it
    await win.getByTestId('tab-forge').click()
    await win.getByTestId('library-skill-name').fill('workspace skill')
    await win.getByTestId('library-skill-content').fill('# workspace skill — demonstrates materialization.')
    await win.getByTestId('library-add').click()
    await expect(win.getByTestId('library-skill-skill-workspace-skill')).toBeVisible()
    await win.getByTestId('surface-forge').click()
    await win.getByTestId('attach-node-select').selectOption('node-skill-a')
    await win.getByTestId('attach-skill-skill-workspace-skill').click()
    // run live through the production button
    await win.getByTestId('tab-timeline').click()
    await seedSelectedProject(win)
    await win.getByTestId('run-button').click()
    await win.getByTestId('run-review-confirm').click()
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 30_000 }).toBe(true)
    // A sees its skill at the advertised path; B sees nothing of A's — its own
    // parent directory holds exactly one workspace: B's
    await expect(win.getByTestId('timeline-rows')).toContainText('skill-file-present')
    await expect(win.getByTestId('timeline-rows')).toContainText('isolation-ok')
    await expect(win.getByTestId('timeline-rows')).not.toContainText('isolation-LEAK')
    await expect(win.getByTestId('chip-node-skill-a')).toHaveAttribute('data-status', 'ok')
    await expect(win.getByTestId('chip-node-skill-b')).toHaveAttribute('data-status', 'ok')
    await app.close()
  })

  test('a graph whose agent has no CLI route is refused before anything starts', async () => {
    test.setTimeout(30_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-live-'))
    const claudeScript = writeFakeWorker(dir, 'claude-fake.sh', 'claude-fake ran')
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-live-ud-'))
    // route for claude only — the graph also asks for grok, which has no route
    const app = await _electron.launch({
      args: [MAIN_ENTRY],
      executablePath: electronExecutable,
      env: launchEnv({
        ULTRA_USER_DATA: userData,
        ULTRA_TEST: '1',
        ULTRA_LIVE_CLI_CLAUDE: BASH,
        ULTRA_LIVE_CLI_ARGS_CLAUDE: claudeScript,
      }),
    })
    const win = await app.firstWindow()
    await win.waitForLoadState('domcontentloaded')
    await win.setViewportSize({ width: 1680, height: 1050 })
    await win.getByTestId('tab-timeline').click()
    await win.evaluate((g) => {
      const api = (window as unknown as { __ultraTest?: { loadCanvasGraph(graph: unknown): void } }).__ultraTest
      api?.loadCanvasGraph(g)
    }, {
      nodes: [
        { id: 'node-live-a', kind: 'agent', agent: 'claude', label: 'Live A', prompt: 'work', position: { x: 80, y: 220 }, inputs: [], output: { id: 'a-out', kind: 'json' } },
        { id: 'node-live-b', kind: 'agent', agent: 'grok', label: 'Live B', prompt: 'work', position: { x: 400, y: 220 }, inputs: [], output: { id: 'b-out', kind: 'json' } },
      ],
      edges: [],
    })
    await seedSelectedProject(win)
    await win.getByTestId('run-button').click()
    await win.getByTestId('run-review-confirm').click()
    // preflight: the missing grok route refuses the run before any CLI spawns
    await expect(win.getByTestId('run-error')).toContainText('no CLI configured for agent "grok"', { timeout: 10_000 })
    // no chip for the first node: nothing ever started
    await expect(win.getByTestId('chip-node-live-a')).toHaveCount(0)
    // the refused start releases the Run gate again
    await expect(win.getByTestId('run-button')).toBeEnabled()
    await app.close()
  })
})
