// Locate an Xvfb binary for headless Electron e2e. Prefer the system install.
// When it is missing, fetch the distro package and extract it under .cache so a
// developer never has to open a visible app window (and never needs sudo).
//
// ULTRA_XVFB_AUTO=0 disables the download; the runner then fails with readable
// instructions instead of falling back to the real DISPLAY.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const CACHE = path.resolve('.cache/xvfb')
const INSTALLED = path.join(CACHE, 'root/usr/bin/Xvfb')

function executable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

function findOnPath(bin) {
  for (const dir of (process.env.PATH ?? '').split(':')) {
    if (dir === '') continue
    const full = path.join(dir, bin)
    if (executable(full)) return full
  }
  return null
}

function fail(message) {
  console.error(`ensure-xvfb: ${message}`)
  process.exit(1)
}

if (executable(INSTALLED)) {
  process.stdout.write(`${INSTALLED}\n`)
  process.exit(0)
}

const system = findOnPath('Xvfb')
if (system !== null) {
  process.stdout.write(`${system}\n`)
  process.exit(0)
}

if (process.env.ULTRA_XVFB_AUTO === '0') {
  fail('Xvfb is not installed. Run `sudo apt-get install -y xvfb`, or unset ULTRA_XVFB_AUTO to let the runner fetch it into .cache/xvfb.')
}

if (process.platform !== 'linux') {
  fail('Xvfb is unavailable on this platform. Set ULTRA_ALLOW_VISIBLE=1 to run against the current display.')
}

if (!findOnPath('apt-get') || !findOnPath('dpkg-deb')) {
  fail('apt-get and dpkg-deb are required to fetch Xvfb. Install xvfb with your package manager, or set ULTRA_ALLOW_VISIBLE=1.')
}

fs.mkdirSync(CACHE, { recursive: true })

function debFiles() {
  return fs.readdirSync(CACHE).filter((name) => /^xvfb_.*\.deb$/.test(name))
}

if (debFiles().length === 0) {
  console.error('ensure-xvfb: fetching the xvfb package into app/.cache/xvfb (one time)…')
  const download = spawnSync('apt-get', ['download', 'xvfb'], { cwd: CACHE, stdio: 'inherit' })
  if (download.status !== 0) fail('apt-get download xvfb failed. Install xvfb yourself, or set ULTRA_ALLOW_VISIBLE=1.')
}

const deb = debFiles()[0]
if (deb === undefined) fail('the xvfb package was not downloaded. Install xvfb yourself, or set ULTRA_ALLOW_VISIBLE=1.')

const extract = spawnSync('dpkg-deb', ['-x', path.join(CACHE, deb), path.join(CACHE, 'root')], { stdio: 'inherit' })
if (extract.status !== 0) fail('dpkg-deb could not extract the xvfb package.')

if (!executable(INSTALLED)) fail('the extracted xvfb package is missing usr/bin/Xvfb.')
process.stdout.write(`${INSTALLED}\n`)
