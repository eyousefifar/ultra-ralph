import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, _electron, electronExecutable, MAIN_ENTRY, launchEnv } from './fixtures'

const PLAN = {
  reply: 'Laid down Researcher and Draft.',
  agents: [
    { label: 'Researcher', purpose: 'Read the brief.', body: '# Researcher\n\nRead the brief.\n' },
    { label: 'Draft', purpose: 'Write the post.', body: '# Draft\n\nWrite the post.\n' },
  ],
  follows: ['Explain this flow in the order the agents run.'],
}

test('chat lays down agents from a harness plan and undo removes them', async () => {
  test.setTimeout(60_000)
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-chat-ud-'))
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-chat-project-'))
  const scriptDir = fs.mkdtempSync(path.join('/tmp', 'ultra-chat-plan-'))
  const script = path.join(scriptDir, 'plan.sh')
  fs.writeFileSync(script, `#!/bin/bash\nprintf '%s\\n' '${JSON.stringify(PLAN)}'\n`)
  fs.writeFileSync(
    path.join(project, 'notes.graph'),
    JSON.stringify({
      version: 2,
      name: 'notes',
      authoredVersion: 0,
      order: [],
      nodes: [],
      edges: [],
    }),
  )
  fs.writeFileSync(
    path.join(userData, 'ultra-state.json'),
    JSON.stringify({
      version: 2,
      recentProjects: [project],
      open: { projectPath: project, graphFile: 'notes.graph' },
    }),
  )

  const app = await _electron.launch({
    args: [MAIN_ENTRY],
    executablePath: electronExecutable,
    env: launchEnv({
      ULTRA_TEST: '1',
      ULTRA_MOCK: '1',
      ULTRA_USER_DATA: userData,
      ULTRA_LIVE_CLI_GROK: '/bin/bash',
      ULTRA_LIVE_CLI_ARGS_GROK: script,
    }),
  })
  try {
    const win = await app.firstWindow()
    await win.waitForLoadState('domcontentloaded')
    await win.setViewportSize({ width: 1680, height: 1050 })
    await expect(win.getByTestId('titlebar-filename')).toHaveText('notes.graph')
    await expect(win.getByTestId('rail-graph')).toHaveAttribute('aria-current', 'true')
    await expect(win.getByTestId('rail-chat')).toBeVisible()

    await win.getByTestId('rail-chat').click()
    await expect(win.getByTestId('chat-harness')).toHaveValue('grok')
    await win.getByTestId('chat-input').fill('Make a workflow that researches a topic and drafts a post.')
    await win.getByTestId('chat-input').press('Enter')
    await expect(win.getByTestId('chat-card').first()).toBeVisible({ timeout: 20_000 })
    await expect(win.getByText('Laid down Researcher and Draft.')).toBeVisible()

    await win.getByTestId('rail-graph').click()
    await expect(win.locator('[data-testid^="node-card-"]')).toHaveCount(2)
    expect(fs.existsSync(path.join(project, 'researcher.md'))).toBe(true)
    expect(fs.existsSync(path.join(project, 'draft.md'))).toBe(true)

    await win.getByTestId('rail-chat').click()
    await win.getByTestId('chat-undo').click()
    await win.getByTestId('rail-graph').click()
    await expect(win.locator('[data-testid^="node-card-"]')).toHaveCount(0)
    expect(fs.existsSync(path.join(project, 'researcher.md'))).toBe(false)

    await win.getByTestId('rail-chat').click()
    await win.getByTestId('chat-input').fill('Run it')
    await win.getByTestId('chat-input').press('Enter')
    await expect(win.getByText('Run stays on the title bar.')).toBeVisible()
    await expect(win.getByTestId('run-review')).toHaveCount(0)
  } finally {
    await app.close()
    fs.rmSync(userData, { recursive: true, force: true })
    fs.rmSync(project, { recursive: true, force: true })
    fs.rmSync(scriptDir, { recursive: true, force: true })
  }
})
