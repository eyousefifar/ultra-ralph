import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, nativeTheme } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { Value } from '@sinclair/typebox/value'
import { Type } from '@sinclair/typebox'

const LibraryImportRequest = Type.String({ minLength: 1, maxLength: 1024 })
const MAX_IMPORT_FILE_BYTES = 100_000
const MAX_IMPORT_FILES = 200

// Read-only skill import (inv.row14): main reads *.md files from a local
// directory and returns a closed {files, rejected} envelope — per-file failures
// are reported individually, never collapsing the whole batch (P7 review r4).
ipcMain.handle('ultra:library-import', (_event, payload: unknown) => {
  // Fail closed (P7 review r7): an invalid request is REFUSED — never resolved
  // into a cwd scan. Entries are lstat-checked so symlinks are refused, not
  // followed to files outside the selected directory.
  if (!Value.Check(LibraryImportRequest, payload)) {
    return { files: [], rejected: [{ name: '(request)', reason: 'invalid import request' }] }
  }
  const files: Array<{ name: string; content: string }> = []
  const rejected: Array<{ name: string; reason: string }> = []
  let dir = ''
  try {
    dir = path.resolve(payload)
    const dirStat = fs.lstatSync(dir)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) throw new Error('not a plain directory')
    const entries = fs
      .readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.md'))
      .sort()
    if (entries.length > MAX_IMPORT_FILES) {
      return { files: [], rejected: [{ name: dir, reason: `too many files (>${MAX_IMPORT_FILES})` }] }
    }
    for (const name of entries) {
      const full = path.join(dir, name)
      try {
        const st = fs.lstatSync(full) // no-follow: symlinked entries are refused
        if (st.isSymbolicLink()) {
          rejected.push({ name, reason: 'symlinked entries are not imported' })
          continue
        }
        if (!st.isFile()) {
          rejected.push({ name, reason: 'not a regular file' })
          continue
        }
        if (st.size > MAX_IMPORT_FILE_BYTES) {
          rejected.push({ name, reason: 'file exceeds 100 kB' })
          continue
        }
        files.push({ name, content: fs.readFileSync(full, 'utf8') })
      } catch (err) {
        rejected.push({ name, reason: String(err).slice(0, 120) })
      }
    }
  } catch (err) {
    return { files: [], rejected: [{ name: String(payload), reason: String(err).slice(0, 120) }] }
  }
  return { files, rejected }
})

import { UpdateDownloadedNotice } from '../shared/contracts/protocol'
import { startRunHost, requestRunHostShutdown } from './run-host'
import { loadState, saveState, acceptRendererState, createCoalescingWriter, sendPersistenceNotice, PersistedState, type PersistedStateT } from './persistence'
import { createQuitCoordinator } from './quit-coordinator'

// Renderer Run button (P8 review r2): live mode is offered when ANY CLI route
// is configured host-side (generic or per-agent).
ipcMain.handle('ultra:live-config', () => {
  const env = process.env
  const perAgent = Object.keys(env).some((k) => k.startsWith('ULTRA_LIVE_CLI_'))
  return { available: Boolean(env.ULTRA_LIVE_CLI) || perAgent }
})

const SelectedProjectPath = Type.String({ minLength: 1, maxLength: 4096 })

// Native directory picker (inv.stack.boundaries): main owns the dialog so the
// renderer never sees fs or a raw user-typed path as the production path.
ipcMain.handle('ultra:project-select', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  const options = { title: 'Select project', properties: ['openDirectory' as const] }
  const result = win
    ? await dialog.showOpenDialog(win, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) return null
  const selected = result.filePaths[0]
  if (!Value.Check(SelectedProjectPath, selected)) return null
  try {
    if (!fs.statSync(selected).isDirectory()) return null
  } catch {
    return null
  }
  return selected
})

// Main-owned last accepted snapshot (see ultra:state-save below).
let lastAcceptedState: PersistedStateT | null = null

let updateFeedConfigured = false
function initAutoUpdater(): void {
  if (updateFeedConfigured) return
  updateFeedConfigured = true
  try {
    // lazy require: electron-updater is only meaningful in packaged builds
    const { autoUpdater } = require('electron-updater') as typeof import('electron-updater')
    autoUpdater.autoDownload = false
    // Release/verification override: point the feed at any endpoint (e.g. a
    // local static server for the update-lifecycle check) without code edits.
    const feedOverride = process.env.ULTRA_UPDATE_FEED
    if (feedOverride) {
      autoUpdater.setFeedURL({ provider: 'generic', url: feedOverride })
    }
    // Lifecycle-verification mode: with the feed override, also download and
    // stage the update automatically so the full flow (detect → download →
    // stage → install-on-quit) can be observed on stdout without the UI.
    if (feedOverride && process.env.ULTRA_UPDATE_AUTODOWNLOAD === '1') {
      autoUpdater.autoDownload = true
      autoUpdater.autoInstallOnAppQuit = true
    }
    autoUpdater.on('update-available', () => {
      // dedicated notice — never the error channel, which the renderer reads as
      // a run failure (P8 review r2)
      console.log('[updater] update-available')
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send('ultra:event', { kind: 'update-available' })
      }
    })
    autoUpdater.on('download-progress', (progress: { percent: number }) => {
      console.log(`[updater] download-progress: ${Math.round(progress.percent)}%`)
    })
    autoUpdater.on('update-downloaded', (info: { version: string }) => {
      console.log(`[updater] update-downloaded: ${info.version} — staged for install on quit`)
      const notice = { kind: 'update-downloaded' as const, version: info.version }
      if (!Value.Check(UpdateDownloadedNotice, notice)) return
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send('ultra:event', notice)
      }
    })
    void autoUpdater.checkForUpdates().catch(() => {
      /* offline or feed unreachable: non-fatal */
    })
  } catch (err) {
    // a broken updater install must never keep the app from starting
    console.error('[updater] initialization failed (non-fatal):', err)
  }
}

// Test-mode surface (docs/platform/e2e-testing.md). Gated on unpackaged builds so a
// stray env var can never flip a shipped app into harness mode (review 2026-09-01).
const TEST_MODE = !app.isPackaged && process.env.ULTRA_TEST === '1'
const USER_DATA = TEST_MODE ? process.env.ULTRA_USER_DATA : undefined

// Persistence (inv.row18): the renderer persists cockpit state through main —
// the file lives in app-owned userData and survives relaunch.
ipcMain.handle('ultra:state-load', () => {
  const dir = USER_DATA ?? app.getPath('userData')
  return loadState(dir)
})
// R13-02/R14-01: graph drags mutate position continuously — a full
// serialize+fsync per mouse event starves the main process. Renderer saves are
// accepted into memory immediately (retained for quit), but disk writes run
// through a TRUE trailing debounce (timer resets per save): a burst produces
// exactly one write after quiescence, and the quit flush is synchronous.
const stateWriter = createCoalescingWriter((state: PersistedStateT) => {
  const dir = USER_DATA ?? app.getPath('userData')
  try {
    saveState(dir, state)
  } catch (err) {
    // best-effort notice — a failing disk must not crash main (P8 review r12)
    console.error(`[persistence] state save failed: ${String(err).slice(0, 200)}`)
    for (const win of BrowserWindow.getAllWindows()) {
      sendPersistenceNotice(win.webContents, String(err).slice(0, 200))
    }
  }
}, 250)

ipcMain.on('ultra:state-save', (event, payload: unknown) => {
  // P8 review r12/r13: validation failures are refused, write failures are an
  // outcome — nothing from this listener may escape as an uncaught exception.
  const outcome = acceptRendererState(payload, {
    isValid: (p) => Value.Check(PersistedState, p),
    write: (state) => {
      lastAcceptedState = state
      stateWriter.schedule(state)
    },
  })
  if (!outcome.accepted) {
    console.error('[persistence] rejected non-conformant state save')
    sendPersistenceNotice(
      event.sender,
      'state save rejected: non-conformant payload',
    )
  }
})

// R14-01/R15-02: the renderer's pending (debounced) snapshot is flushed
// SYNCHRONOUSLY here — beforeunload fires while the quit is still prevented,
// so the last edits land on disk before the tree dies. The flush routes
// through stateWriter (schedule replaces the pending snapshot, flush writes
// it once) so an OLDER async timer can never overwrite the newer sync state.
ipcMain.on('ultra:state-flush', (event, payload: unknown) => {
  const outcome = acceptRendererState(payload, {
    isValid: (p) => Value.Check(PersistedState, p),
    write: (state) => {
      lastAcceptedState = state
      stateWriter.schedule(state)
      stateWriter.flush()
    },
  })
  event.returnValue = outcome.accepted
})

if (TEST_MODE) app.disableHardwareAcceleration()
if (USER_DATA) app.setPath('userData', USER_DATA)

// Renderer media queries do not track nativeTheme in Electron 43 (probed 2026-09-01:
// themeSource flips main while renderer matchMedia never re-evaluates, even across
// reload), so the main process owns the system appearance and pushes it over IPC.
ipcMain.on('ultra:appearance-sync', (event) => {
  event.returnValue = nativeTheme.shouldUseDarkColors
})

nativeTheme.on('updated', () => {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('ultra:appearance', nativeTheme.shouldUseDarkColors)
  }
})

// Renderer reports the resolved theme's window color (design/themes.md); main
// validates against the allowlist so a compromised renderer can't set arbitrary
// values. e2e asserts the result via BrowserWindow.getBackgroundColor().
const WINDOW_BACKGROUNDS = new Set(['#f5f5f7', '#0d1220'])
ipcMain.on('ultra:window-background', (event, hex: unknown) => {
  if (typeof hex !== 'string' || !WINDOW_BACKGROUNDS.has(hex.toLowerCase())) return
  BrowserWindow.fromWebContents(event.sender)?.setBackgroundColor(hex.toLowerCase())
})

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    title: 'Ultra Ralph',
    width: 1440,
    height: 900,
    minWidth: 1200,
    minHeight: 760,
    show: false,
    // hiddenInset: the native traffic lights overlay our 52px titlebar
    // (design/themes.md shared skeleton).
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 18 },
    // Native pre-CSS paint color; exempt from the token rule (review 2026-09-01).
    // P1 chrome revisits this to avoid a cupertino flash in midnight sessions.
    backgroundColor: '#f5f5f7',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      // Live harness runs stream PTY bytes into xterm (docs/platform/pty-engine.md):
      // App-Nap-style timer throttling of a hidden window would stall the
      // drain/ack loop and park the PTY at the XOFF watermark.
      backgroundThrottling: false,
    },
  })

  win.on('ready-to-show', () => win.show())

  // No web origins exist in this app: deny popups and in-page navigation outright.
  // Revisit at P8 when external links get an explicit open-in-browser path.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
  }

  startRunHost(win)

  return win
}

void app.whenReady().then(() => {
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
  // After window creation and fully non-fatal: a broken updater must never
  // keep the app from starting (P8 review r2).
  if (app.isPackaged) initAutoUpdater()
})

// Quit sequence (P8 review r2/r9): (1) flush the last main-owned validated
// snapshot atomically — never a blind temp-file promotion; (2) handshake the
// run host so an in-flight live run cancels and its CLI process groups are
// reaped before the process tree dies. The three-state latch lives in
// quit-coordinator.ts (unit-tested: a second Cmd-Q during the reaping window
// must not let Electron proceed — P1-R10-01).
const quitCoordinator = createQuitCoordinator({
  requestShutdown: requestRunHostShutdown,
  quitApp: () => app.quit(),
  flush: () => {
    // P8 review r13/r14: any coalesced (pending) write is flushed
    // SYNCHRONOUSLY here — the retained snapshot must be durable before the
    // tree dies.
    try {
      const dir = USER_DATA ?? app.getPath('userData')
      if (lastAcceptedState) saveState(dir, lastAcceptedState)
    } catch (err) {
      console.error('[persistence] quit flush failed:', err)
    }
  },
})
app.on('before-quit', (event) => {
  if (!quitCoordinator.beforeQuit()) event.preventDefault()
})

app.on('window-all-closed', () => {
  // Harness keeps the process alive so it can evaluate main-process state.
  if (TEST_MODE) return
  if (process.platform !== 'darwin') app.quit()
})
