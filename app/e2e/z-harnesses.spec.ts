import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, _electron, electronExecutable, MAIN_ENTRY, launchEnv } from './fixtures'

// On-demand harness matrix (never part of `verify`): every adapter runs against
// the omp GLM subscription through scripts/omp-harness/bin.
//
//   PATH="$PWD/scripts/omp-harness/bin:$PATH" npm run test:e2e:harness
//
// The session writes the open agent file; the app must read it back.

const SHIMS = path.resolve('scripts/omp-harness/bin')

const CASES = [
  { agent: 'claude', adapter: 'stream-json' },
  { agent: 'gemini', adapter: 'stream-json' },
  { agent: 'codex', adapter: 'app-server' },
  { agent: 'grok', adapter: 'ACP' },
] as const

function graph(agent: string): string {
  return JSON.stringify({
    version: 2,
    name: 'matrix',
    authoredVersion: 0,
    order: ['node-matrix'],
    nodes: [
      {
        id: 'node-matrix',
        label: 'Matrix',
        agent,
        model: '',
        md: 'a.md',
        purpose: 'Matrix turn.',
        position: { x: 80, y: 220 },
      },
    ],
    edges: [],
  })
}

test.describe.configure({ mode: 'serial' })

for (const testCase of CASES) {
  test(`${testCase.agent} ${testCase.adapter} writes the target through omp/GLM`, async () => {
    test.setTimeout(600_000)
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), `ultra-harness-${testCase.agent}-ud-`))
    const project = fs.mkdtempSync(path.join(os.tmpdir(), `ultra-harness-${testCase.agent}-`))
    fs.writeFileSync(path.join(project, 'a.md'), 'before\n')
    fs.writeFileSync(path.join(project, 'matrix.graph'), graph(testCase.agent))
    fs.writeFileSync(
      path.join(userData, 'ultra-state.json'),
      JSON.stringify({ version: 2, recentProjects: [project], open: { projectPath: project, graphFile: 'matrix.graph' } }),
    )
    const app = await _electron.launch({
      args: [MAIN_ENTRY],
      executablePath: electronExecutable,
      env: launchEnv({
        ULTRA_TEST: '1',
        ULTRA_USER_DATA: userData,
        PATH: `${SHIMS}:${process.env.PATH ?? ''}`,
      }),
    })
    try {
      const win = await app.firstWindow()
      await win.waitForLoadState('domcontentloaded')
      await win.setViewportSize({ width: 1680, height: 1050 })
      await expect(win.getByTestId('node-card-node-matrix')).toBeVisible()
      await win.getByTestId('rail-studio').click()
      await win.getByTestId('harness-line').fill(
        'Replace the entire contents of the target file with exactly GLM_OK and do not create any other file.',
      )
      await win.getByTestId('harness-line').press('Enter')
      await expect
        .poll(() => fs.readFileSync(path.join(project, 'a.md'), 'utf8'), { timeout: 420_000 })
        .toContain('GLM_OK')
      await expect(win.getByTestId('prompt-editor')).toContainText('GLM_OK', { timeout: 30_000 })
    } finally {
      await app.close()
      fs.rmSync(userData, { recursive: true, force: true })
      fs.rmSync(project, { recursive: true, force: true })
    }
  })
}
