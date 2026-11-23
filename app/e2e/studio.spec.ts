import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, _electron, electronExecutable, MAIN_ENTRY, launchEnv } from './fixtures'

test('studio is the agent document and a harness transcript, not a patch diff', async ({ win }) => {
  await win.setViewportSize({ width: 1680, height: 1050 })
  await win.getByTestId('rail-studio').click()
  await expect(win.getByText('Add an agent on the graph to edit it here.')).toBeVisible()
  await expect(win.getByTestId('patch-generate')).toHaveCount(0)
  await expect(win.getByTestId('merge-diff')).toHaveCount(0)
  await expect(win.getByTestId('patch-accept')).toHaveCount(0)
})

test('studio reads a project file, compiles the final form, and publishes', async () => {
  test.setTimeout(60_000)
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-studio-ud-'))
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-studio-project-'))
  fs.mkdirSync(path.join(project, 'docs'))
  fs.writeFileSync(path.join(project, 'docs', 'brief.md'), 'Audience is platform engineers.\n')
  fs.writeFileSync(
    path.join(project, 'notes.graph'),
    JSON.stringify({
      version: 2,
      name: 'notes',
      authoredVersion: 0,
      order: ['node-a'],
      nodes: [
        {
          id: 'node-a',
          label: 'A',
          agent: 'zcode',
          model: '',
          md: 'a.md',
          purpose: 'One.',
          position: { x: 80, y: 220 },
        },
      ],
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
    }),
  })
  try {
    const win = await app.firstWindow()
    await win.waitForLoadState('domcontentloaded')
    await win.setViewportSize({ width: 1680, height: 1050 })
    await expect(win.getByTestId('titlebar-filename')).toHaveText('notes.graph')
    await expect(win.getByTestId('node-card-node-a')).toBeVisible()

    await win.getByTestId('rail-studio').click()
    await expect(win.getByTestId('prompt-editor')).toBeVisible()
    await expect(win.getByTestId('prompt-editor')).toContainText('One.')
    await expect(win.getByTestId('studio-meter')).toContainText('tok')
    await expect(win.getByTestId('prompt-publish')).toBeEnabled()

    await win.getByRole('button', { name: 'Files' }).click()
    await win.getByRole('textbox', { name: 'New file' }).fill('voice')
    await win.getByTestId('files-add').click()
    await expect(win.getByRole('button', { name: 'skills/voice.md' })).toBeVisible()
    expect(fs.readFileSync(path.join(project, 'skills', 'voice.md'), 'utf8')).toContain('File added in Studio.')

    await win.getByRole('button', { name: 'docs/brief.md' }).click()
    await win.getByRole('button', { name: 'Add to agent' }).click()
    await expect(win.getByRole('button', { name: 'On this agent' })).toBeDisabled()
    await win.getByRole('button', { name: 'Close' }).click()
    await expect(win.getByTestId('prompt-editor')).toContainText('docs/brief.md')

    await win.getByTestId('compile-btn').click()
    await expect(win.getByTestId('studio-window-text')).toContainText('Audience is platform engineers.')
    await expect(win.getByTestId('studio-window-text')).toContainText('docs/brief.md')
    await expect(win.getByTestId('window-edit')).toHaveCount(0)
    await expect(win.getByTestId('studio-error')).toHaveCount(0)
    await expect(win.getByTestId('harness-sees')).toContainText('docs/brief.md')
    await win.getByRole('button', { name: 'Close' }).click()

    await win.getByTestId('prompt-publish').click()
    await expect(win.getByTestId('prompt-version-1')).toBeVisible()
    await expect(win.getByTestId('prompt-version-2')).toBeVisible()
    await expect(win.getByTestId('prompt-status-strip')).toContainText('v2 draft')
    await expect(win.getByTestId('prompt-publish')).toBeEnabled()
  } finally {
    await app.close()
    fs.rmSync(userData, { recursive: true, force: true })
    fs.rmSync(project, { recursive: true, force: true })
  }
})
