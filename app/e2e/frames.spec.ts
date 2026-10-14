import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, _electron, electronExecutable, MAIN_ENTRY, launchEnv } from './fixtures'

// P8 full-frame visual gates (outcome 1): every implemented surface is
// screenshot-gated in BOTH themes against committed baselines
// (e2e/frames.spec.ts-snapshots/*.png). The mockup PNGs in shots/ remain the
// design bar the frame anatomies were built against.

const SURFACES = [
  { tab: 'graph', frame: 'graph-canvas' },
  { tab: 'timeline', frame: 'run-timeline' },
  { tab: 'forge', frame: 'library-attach' },
  { tab: 'forge', frame: 'forge', prepare: 'open-forge-pipeline' },
  { tab: 'studio', frame: 'prompt-studio' },
  { tab: 'memory', frame: 'memory-context' },
  // frame 3: the blocking pre-run sheet over the graph (inv.outcome1.frames)
  { tab: 'graph', frame: 'run-review', prepare: 'open-run-review' },
  // frame 8: the System Shape docs screen
  { tab: 'system', frame: 'system-shape' },
] as const

type Theme = 'light' | 'dark'

async function launchThemed(theme: Theme): Promise<{ win: import('@playwright/test').Page; close: () => Promise<void> }> {
  // fake per-agent CLIs: the run-review gate must capture the LIVE sheet —
  // authored cards, tool rights, workspaces — the artifact confirm would run
  const cliDir = fs.mkdtempSync(path.join(os.tmpdir(), `ultra-frames-cli-`))
  const cli = path.join(cliDir, 'fake-cli.cjs')
  fs.writeFileSync(
    cli,
    `let i='';process.stdin.on('data',d=>i+=d);process.stdin.on('end',()=>{});`,
  )
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), `ultra-frames-${theme}-`))
  const app = await _electron.launch({
    args: [MAIN_ENTRY],
    executablePath: electronExecutable,
    env: launchEnv({
      ULTRA_TEST: '1',
      ULTRA_USER_DATA: userData,
      ULTRA_LIVE_CLI_ZCODE: process.execPath,
      ULTRA_LIVE_CLI_ARGS_ZCODE: cli,
      ULTRA_LIVE_CLI_CLAUDE: process.execPath,
      ULTRA_LIVE_CLI_ARGS_CLAUDE: cli,
    }),
  })
  await app.evaluate(({ nativeTheme }, t: Theme) => {
    nativeTheme.themeSource = t
  }, theme)
  const win = await app.firstWindow()
  await win.waitForLoadState('domcontentloaded')
  await win.setViewportSize({ width: 1680, height: 1050 })
  return {
    win,
    close: async () => {
      await app.close()
      fs.rmSync(userData, { recursive: true, force: true })
      fs.rmSync(cliDir, { recursive: true, force: true })
    },
  }
}

for (const theme of ['cupertino-light', 'midnight-dark'] as const) {
  const nativeTheme: Theme = theme === 'cupertino-light' ? 'light' : 'dark'
  for (const { tab, frame, prepare } of SURFACES as ReadonlyArray<{
    tab: string
    frame: string
    prepare?: string
  }>) {
    test(`full-frame gate: ${theme} ${frame}`, async () => {
      test.setTimeout(30_000)
      const { win, close } = await launchThemed(nativeTheme)
      // close() must run even on a failed assertion: a leaked Electron process
      // makes the NEXT launch fail ("Process failed to launch!"/kill EPERM) and
      // reads as a flake in an unrelated test.
      try {
        const nav = prepare === 'open-run-review' ? `tab-${tab}` : frame === 'system-shape' ? 'rail-system' : `tab-${tab}`
        await win.getByTestId(nav).click()
        // the rail marks the active surface with aria-current; title tabs use
        // aria-selected. System Shape is a standalone sheet — its rail glyph
        // disappears with the chrome, so assert the sheet instead.
        if (frame !== 'system-shape') {
          if (nav.startsWith('rail-')) {
            await expect(win.getByTestId(nav)).toHaveAttribute('aria-current', 'true')
          } else {
            await expect(win.getByTestId(nav)).toHaveAttribute('aria-selected', 'true')
          }
        } else {
          await expect(win.getByTestId('system-back')).toBeVisible()
        }
        if (prepare === 'open-run-review') {
          await win.evaluate(() => {
            ;(
              window as unknown as { __ultraTest?: { loadGateGraph(): void } }
            ).__ultraTest?.loadGateGraph()
          })
          await win.getByTestId('run-button').click()
          await expect(win.getByTestId('run-review')).toBeVisible()
        }
        if (prepare === 'open-forge-pipeline') {
          await win.getByTestId('surface-pipeline').click()
          await expect(win.getByTestId('forge-pipeline-canvas')).toBeVisible()
        }
        await win.waitForTimeout(400) // let transitions/fonts settle
        const shot = await win.screenshot({ animations: 'disabled' })
        // SSIM-style gate: committed baseline, bounded pixel drift
        expect(shot).toMatchSnapshot(`${theme}-${frame}.png`, { maxDiffPixelRatio: 0.15 })
      } finally {
        // A teardown race (kill EPERM) must not mask the assertion result.
        await close().catch(() => {})
      }
    })
  }
}
