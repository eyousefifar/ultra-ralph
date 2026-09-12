import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { test, expect, _electron, isolatedPackagedUserData, packagedLaunchArgs } from './fixtures'

// Outcome 7, in-process half: the app ↔ feed wiring of the auto-update
// lifecycle. A local static server plays the HTTPS feed (latest-mac.yml
// advertising a newer version); the packaged app points at it via
// ULTRA_UPDATE_FEED; the app must surface the DEDICATED update-available
// notice (never the run-error channel — P8 review r2).
//
// Skips unless (a) a packaged build exists and (b) it is SIGNED — electron-
// updater verifies macOS code signatures on the downloaded artifact, so an
// unsigned build cannot complete the flow. The full download/install/
// relaunch verification is the prepare-release.sh runbook on real hardware.

const PACKAGED_APP = path.resolve('release/mac-arm64/Ultra Ralph.app/Contents/MacOS/Ultra Ralph')
const PACKAGED = fs.existsSync(PACKAGED_APP)

function isSigned(): boolean {
  if (!PACKAGED) return false
  const result = spawnSync('codesign', ['--verify', '--strict', path.dirname(PACKAGED_APP)], {
    encoding: 'utf8',
  })
  return result.status === 0
}

const READY = PACKAGED && isSigned()

test.skip(!READY, 'needs a SIGNED packaged build (npm run dist with CSC_NAME + notarization)')

test('the packaged app detects a newer version on the feed and surfaces the update notice', async () => {
  test.setTimeout(60_000)

  // the packaged app's own zip plays the update payload; the feed advertises a
  // newer version than package.json so the updater fires update-available
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as { version: string }
  const [maj, min, patch] = pkg.version.split('.').map((n) => Number(n))
  const nextVersion = `${maj}.${min}.${patch + 1}`
  const zipPath = path.resolve('release/mac-arm64/Ultra Ralph-0.1.0-arm64-mac.zip')
  if (!fs.existsSync(zipPath)) {
    const candidates = fs.readdirSync(path.resolve('release/mac-arm64/../../')).filter((f) => f.endsWith('-mac.zip'))
    if (candidates.length === 0) throw new Error('no packaged zip to serve as the update payload')
  }

  const latestYml = `version: ${nextVersion}
files:
  - url: Ultra Ralph-${nextVersion}-arm64-mac.zip
    sha512: placeholder-not-checked-before-download
path: Ultra Ralph-${nextVersion}-arm64-mac.zip
`

  let served = 0
  const server = http.createServer((req, res) => {
    served++
    if (req.url?.includes('latest-mac.yml')) {
      res.writeHead(200, { 'content-type': 'text/yaml' })
      res.end(latestYml)
      return
    }
    if (req.url?.endsWith('.zip') && fs.existsSync(zipPath)) {
      // serve the CURRENT build as the payload — the lifecycle assertion here
      // is update DETECTION + notice, not the artifact bytes (the signature
      // check on a version-mismatched payload fails by design)
      res.writeHead(200, { 'content-type': 'application/zip' })
      fs.createReadStream(zipPath).pipe(res)
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (typeof address !== 'object' || address === null) throw new Error('no feed port')
  const feedUrl = `http://127.0.0.1:${address.port}`
  console.log(`[update-lifecycle] feed at ${feedUrl} (version ${nextVersion})`)

  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== 'ELECTRON_RENDERER_URL') env[k] = v
  }
  env.ULTRA_UPDATE_FEED = feedUrl

  const userData = isolatedPackagedUserData()
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
  try {
    app = await _electron.launch({
      executablePath: PACKAGED_APP,
      args: packagedLaunchArgs(userData),
      env,
    })
    const win = await app.firstWindow()
    await win.waitForLoadState('domcontentloaded')

    // the dedicated update-available notice (renderer state, NOT run-error)
    await expect(win.getByTestId('update-notice')).toHaveText('Update available', { timeout: 30_000 })
    expect(served).toBeGreaterThan(0) // the feed was actually consulted
    await expect(win.getByTestId('run-error')).toHaveCount(0)
  } finally {
    await app?.close()
    fs.rmSync(userData, { recursive: true, force: true })
    server.close()
  }
})
