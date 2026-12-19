import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, _electron, isolatedPackagedUserData, packagedLaunchArgs } from './fixtures'

// Packaged smoke: the installed app must run the default Mock transport with
// its packaged fixtures, then reach Studio and Memory. Skips when no packaged
// build exists (source CI does not build a DMG).
const PACKAGED_APP = path.resolve('release/mac-arm64/Ultra Ralph.app/Contents/MacOS/Ultra Ralph')
const PACKAGED = fs.existsSync(PACKAGED_APP)

test.skip(!PACKAGED, 'needs a packaged build (npm run dist)')

test('packaged app runs a mock, opens Studio, and opens Memory', async () => {
  test.setTimeout(90_000)
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-packaged-project-'))
  const userData = isolatedPackagedUserData()

  const graph = {
    version: 2,
    name: 'smoke',
    authoredVersion: 0,
    order: ['node-source', 'node-publish'],
    nodes: [
      {
        id: 'node-source',
        label: 'Source',
        agent: 'zcode',
        model: '',
        md: 'source.md',
        purpose: 'Read the brief.',
        position: { x: 80, y: 220 },
      },
      {
        id: 'node-publish',
        label: 'Publish',
        agent: 'zcode',
        model: '',
        md: 'publish.md',
        purpose: 'Write the summary.',
        position: { x: 400, y: 220 },
      },
    ],
    edges: [{ id: 'edge-source-publish', source: 'node-source', target: 'node-publish' }],
  }
  fs.writeFileSync(path.join(project, 'smoke.graph'), JSON.stringify(graph))
  fs.writeFileSync(path.join(project, 'source.md'), '# Source\n\nRead the brief.\n')
  fs.writeFileSync(path.join(project, 'publish.md'), '# Publish\n\nWrite the summary.\n')
  fs.writeFileSync(
    path.join(userData, 'ultra-state.json'),
    JSON.stringify({
      version: 2,
      recentProjects: [project],
      open: { projectPath: project, graphFile: 'smoke.graph' },
    }),
  )

  const app = await _electron.launch({
    executablePath: PACKAGED_APP,
    args: packagedLaunchArgs(userData),
    env: { ...process.env, ULTRA_UPDATE_FEED: '' },
  })
  try {
    const win = await app.firstWindow()
    await win.waitForLoadState('domcontentloaded')
    await expect(win.getByTestId('titlebar-filename')).toHaveText('smoke.graph')
    await expect(win.locator('[data-testid^="node-card-"]')).toHaveCount(2)

    await win.getByTestId('run-button').click()
    await expect(win.getByTestId('run-review')).toBeVisible()
    await expect(win.getByTestId('transport-mock')).toHaveAttribute('aria-pressed', 'true')
    await win.getByTestId('run-review-approve').check()
    await win.getByTestId('run-review-confirm').click()
    await expect(win.getByTestId('rail-timeline')).toHaveAttribute('aria-current', 'true')
    await expect(win.getByTestId('timeline-rows')).toContainText('Source')
    await expect(win.getByTestId('timeline-rows')).toContainText('Publish')

    await win.getByTestId('rail-studio').click()
    await expect(win.getByTestId('studio-meter')).toBeVisible()
    await win.getByTestId('rail-memory').click()
    await expect(win.getByTestId('tab-panel')).toContainText('Memory')
    await expect(win.getByTestId('tab-panel')).toContainText('Not connected')
  } finally {
    await app.close().catch(() => {})
    fs.rmSync(project, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
})
