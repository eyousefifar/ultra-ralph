import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, protocol } from 'electron'
import fs from 'node:fs'
import { Value } from '@sinclair/typebox/value'
import { Type } from '@sinclair/typebox'
import { UpdateDownloadedNotice } from '../shared/contracts/protocol'
import { HarnessWindowHost } from './harness-window/host'
import { registerHarnessProtocol, registerHarnessScheme } from './harness-window/protocol'
import { startRunHost, requestRunHostShutdown, setHarnessWindowHost, setRunHostProject } from './run-host'
import { startMemoryHost, requestMemoryHostShutdown } from './memory-host'
import { installHarnessPath, listHarnesses } from './harness-paths'
import { saveState, acceptRendererState, createCoalescingWriter, sendPersistenceNotice, PersistedState, type PersistedStateT } from './persistence'
import { loadWorkingState, rememberSelectedProject } from './project-catalog'
import { registerProjectCatalog } from './project-catalog-ipc'
import { registerGraphFiles } from './graph-file-ipc'
import { registerProjectFiles } from './project-files'
import { registerStudioFiles } from './studio-file'
import { registerStudioIpc, setStudioProject } from './studio-ipc'
import { registerChatFiles } from './chat-file'
import { registerChatIpc } from './chat-ipc'
import { registerWorkflowPackageIpc } from './workflow/package-ipc'
import { createQuitCoordinator } from './quit-coordinator'

// Live mode is offered when an env CLI route is set, or when a supported
// harness binary is on the broadened PATH. The env route still wins at spawn.
ipcMain.handle('ultra:live-config', () => {
  const harnesses = listHarnesses(process.env)
  return { available: harnesses.some((harness) => harness.found), harnesses }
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
  try {
    const dir = USER_DATA ?? app.getPath('userData')
    lastAcceptedState = rememberSelectedProject(dir, lastAcceptedState, selected)
  } catch (err) {
    console.error('[project] recent project update failed:', err)
  }
  return selected
})

// Main-owned last accepted snapshot (see ultra:state-save below).
let lastAcceptedState: PersistedStateT | null = null

let updateFeedConfigured = false
type UpdaterHandle = {
  downloadUpdate: () => Promise<unknown>
  quitAndInstall: (isSilent?: boolean, isForceRunAfter?: boolean) => void
}
let updater: UpdaterHandle | null = null
function initAutoUpdater(): void {
  if (updateFeedConfigured) return
  updateFeedConfigured = true
  try {
    // lazy require: electron-updater is only meaningful in packaged builds
    const { autoUpdater } = require('electron-updater') as typeof import('electron-updater')
    updater = autoUpdater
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
    autoUpdater.on('error', (err: Error) => {
      const message = String(err).slice(0, 300)
      console.error('[updater] error (non-fatal):', message)
      // A failed download must release the title-bar chip: otherwise it stays
      // on "Downloading update…" for the life of the window.
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send('ultra:event', { kind: 'update-error', message })
      }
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

// Update lifecycle: the renderer offers Download and Restart-to-install. The
// updater is only initialized in packaged builds, so these are no-ops in dev.
ipcMain.on('ultra:update-download', () => {
  void updater?.downloadUpdate().catch((err: unknown) => {
    console.error('[updater] download failed:', String(err).slice(0, 300))
  })
})
ipcMain.on('ultra:update-install', () => {
  updater?.quitAndInstall()
})

// Test-mode surface (docs/platform/e2e-testing.md). Gated on unpackaged builds so a
// stray env var can never flip a shipped app into harness mode (review 2026-09-01).
const TEST_MODE = !app.isPackaged && process.env.ULTRA_TEST === '1'
const USER_DATA = TEST_MODE ? process.env.ULTRA_USER_DATA : undefined

// Persistence (inv.row18): the renderer persists cockpit state through main —
// the file lives in app-owned userData and survives relaunch.
ipcMain.handle('ultra:state-load', () => {
  const dir = USER_DATA ?? app.getPath('userData')
  const state = loadWorkingState(dir)
  if (!state) return null
  lastAcceptedState = state
  return state
})

const catalogDeps = {
  userDataDir: () => USER_DATA ?? app.getPath('userData'),
  getState: () => lastAcceptedState,
  setState: (state: PersistedStateT) => {
    lastAcceptedState = state
  },
}
registerProjectCatalog(catalogDeps)
registerGraphFiles(catalogDeps)
registerProjectFiles(catalogDeps)
registerStudioFiles(catalogDeps)
registerChatFiles(catalogDeps)
registerWorkflowPackageIpc()
setStudioProject(() => catalogDeps.getState())
setRunHostProject(() => catalogDeps.getState())
registerStudioIpc()
registerChatIpc()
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

// Harness mode disables hardware acceleration on macOS for deterministic
// frame captures. On Linux/X11 that disables the compositor entirely: rAF
// never fires and Playwright cannot click or screenshot, so leave GPU on there.
if (TEST_MODE && process.platform === 'darwin') app.disableHardwareAcceleration()
if (USER_DATA) app.setPath('userData', USER_DATA)

// The custom scheme must be registered before app ready and exactly once.
registerHarnessScheme(protocol)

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
  startMemoryHost(win)

  return win
}

void app.whenReady().then(() => {
  // Broaden PATH before the window loads and before run-host is forked: a
  // packaged macOS app does not inherit the login shell's PATH.
  installHarnessPath()
  // Custom protocol handler and the window host must exist before the first
  // workflow step can ask for a harness-authored UI window.
  registerHarnessProtocol(protocol)
  const uiHost = new HarnessWindowHost({
    artifactDir: join(USER_DATA ?? app.getPath('userData'), 'ui-artifacts'),
  })
  setHarnessWindowHost(uiHost)
  // Test-only handle for the Playwright harness-window integration. The page
  // never sees it; it exists only in the main process under ULTRA_TEST=1.
  if (TEST_MODE) Reflect.set(globalThis, '__ultraHarnessHost', uiHost)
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
  requestShutdown: (done) => {
    let left = 2
    const step = (): void => {
      left -= 1
      if (left === 0) done()
    }
    requestRunHostShutdown(step)
    requestMemoryHostShutdown(step)
  },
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
