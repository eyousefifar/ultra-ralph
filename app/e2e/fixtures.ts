import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { test as base, expect, _electron, type ElectronApplication, type Page } from '@playwright/test'

const require_ = createRequire(import.meta.url)
const electronExecutable = require_('electron') as string

export const MAIN_ENTRY = path.resolve('out/main/index.js')
export { _electron, electronExecutable }

/** Scratch profile for packaged launches. Chromium honors --user-data-dir
 *  before ready, so this isolates without ULTRA_USER_DATA (gated off when
 *  app.isPackaged) and without relocating HOME. */
export function isolatedPackagedUserData(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-packaged-ud-'))
}

export function packagedLaunchArgs(userData: string): string[] {
  return [`--user-data-dir=${userData}`]
}

/** Process env filtered to string values (ELECTRON_RENDERER_URL stripped) so the
 *  electron launch options type-check and the dev-server override can't leak. */
export function launchEnv(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== 'ELECTRON_RENDERER_URL') out[k] = v
  }
  return { ...out, ...extra }
}

// Launch pattern from docs/platform/e2e-testing.md: real build output, isolated
// userData per test, mock-engine flags wired through the environment.
export const test = base.extend<{ app: ElectronApplication; win: Page }>({
  app: [
    async ({}, use) => {
      const userData = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ultra-e2e-'))
      // A leftover ELECTRON_RENDERER_URL would send the unpackaged main to the dev
      // server instead of the built renderer (review 2026-09-01).
      const { ELECTRON_RENDERER_URL: _devServer, ...cleanEnv } = process.env
      const app = await _electron.launch({
        args: [MAIN_ENTRY],
        executablePath: electronExecutable,
        env: {
          ...cleanEnv,
          ULTRA_TEST: '1',
          ULTRA_MOCK: '1',
          ULTRA_MOCK_SCRIPT: 'fixtures/graph-run.json',
          ULTRA_USER_DATA: userData,
        },
      })
      await use(app)
      await app.close()
      await fs.promises.rm(userData, { recursive: true, force: true })
    },
    { scope: 'test' },
  ],
  win: async ({ app }, use) => {
    const win = await app.firstWindow()
    await win.waitForLoadState('domcontentloaded')
    await use(win)
  },
})

export { expect }
