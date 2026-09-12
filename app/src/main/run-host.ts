import { join, resolve } from 'node:path'
import fs from 'node:fs'
import { app, ipcMain, utilityProcess, type BrowserWindow } from 'electron'
import { Value } from '@sinclair/typebox/value'
import { ApplyWorkspaceRequest, HostMessage, RendererStartRequest } from '../shared/contracts/protocol'
import { applyWorkspace, relocateRetainDest } from '../run-host/workspace-diff'
import { loadRetainRecord, saveRetainRecord } from '../run-host/retain-record'
import { createRunHostLifecycle, hostExitNotice } from './run-host-lifecycle'
import { createRunEventBuffer } from './run-host-replay'

// Forks the run-host utility (docs/platform/engine-and-skills.md). The utility owns
// the engine; main relays its event firehose to the relay window over IPC and
// forwards control requests back. App-scoped: forked once, retargeted when a new
// window becomes the relay target. M0: on unexpected exit the host is restarted
// behind a generation fence; a start-run is never re-posted for the dead attempt.
// A retarget or renderer reload replays already-emitted events so the new surface
// can observe and cancel without a second start-run.
const lifecycle = createRunHostLifecycle()
const eventBuffer = createRunEventBuffer()
const loadHooked = new WeakSet<BrowserWindow>()
let launched = false
let ipcBound = false
let child: ReturnType<typeof utilityProcess.fork> | null = null
let relay: BrowserWindow | null = null
let shutdownDone: (() => void) | null = null
let shuttingDown = false
let restartTimer: ReturnType<typeof setTimeout> | null = null
/** Dest + projectRoot from the last TypeBox-valid workspace-retained notice.
 *  Apply uses this pair — never renderer-supplied paths. */
let retainedApply: { dest: string; projectRoot: string } | null = null

function emitToRenderer(msg: unknown): void {
  eventBuffer.push(msg)
  if (relay && !relay.isDestroyed()) relay.webContents.send('ultra:event', msg)
}

function replayTo(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  eventBuffer.replay((msg) => {
    if (!win.isDestroyed()) win.webContents.send('ultra:event', msg)
  })
}

function assignRelay(win: BrowserWindow, replayNow: boolean): void {
  relay = win
  if (!loadHooked.has(win)) {
    loadHooked.add(win)
    // Same BrowserWindow reload: live sends during teardown are dropped, so
    // replay the buffer once the new document is listening.
    win.webContents.on('did-finish-load', () => {
      if (relay !== win || win.isDestroyed()) return
      replayTo(win)
    })
  }
  if (replayNow) replayTo(win)
}

function sendHostNotice(message: string): void {
  const notice = { kind: 'error' as const, message }
  if (!Value.Check(HostMessage, notice)) return
  emitToRenderer(notice)
}

function forkHost(): void {
  const generation = lifecycle.generation
  child = utilityProcess.fork(join(import.meta.dirname, 'run-host.cjs'))
  lifecycle.markSpawned()

  child.on('message', (msg) => {
    // Generation fence: late messages from a dead utility are dropped.
    if (!lifecycle.isCurrentGeneration(generation)) return
    // Boundary: only contract-valid events and closed host notices reach the
    // renderer (P5 review r9).
    if (!Value.Check(HostMessage, msg)) {
      console.error('[run-host] dropped non-conformant utility message')
      return
    }
    if ('kind' in msg && msg.kind === 'shutdown-ack') {
      // Utility-only notice: completes the quit handshake, never relayed.
      shutdownDone?.()
      shutdownDone = null
      return
    }
    if ('kind' in msg && msg.kind === 'error') lifecycle.markRunSettled()
    if ('type' in msg && msg.type === 'run-finished') lifecycle.markRunSettled()
    if ('kind' in msg && msg.kind === 'workspace-retained') {
      try {
        const userData = app.getPath('userData')
        const retainBase = join(userData, 'retain')
        const durable = relocateRetainDest(msg.dest, retainBase)
        saveRetainRecord(userData, {
          runId: msg.runId,
          dest: durable,
          projectRoot: msg.projectRoot,
          summary: msg.summary,
        })
        retainedApply = { dest: durable, projectRoot: msg.projectRoot }
        const relocated = { ...msg, dest: durable }
        if (Value.Check(HostMessage, relocated)) {
          emitToRenderer(relocated)
          return
        }
      } catch (err) {
        console.error('[run-host] retain relocate failed:', String(err).slice(0, 200))
        retainedApply = { dest: msg.dest, projectRoot: msg.projectRoot }
      }
    }
    emitToRenderer(msg)
  })

  child.on('exit', (code) => {
    if (!lifecycle.isCurrentGeneration(generation)) return
    if (code !== 0) console.error(`[run-host] exited with code ${code}`)
    const runWasActive = lifecycle.runActive
    const outcome = lifecycle.onHostExit(Date.now())
    child = null
    if (shuttingDown) {
      shutdownDone?.()
      shutdownDone = null
      return
    }
    const notice = hostExitNotice(outcome.kind, runWasActive)
    if (notice && Value.Check(HostMessage, notice)) emitToRenderer(notice)
    if (outcome.kind === 'crash-loop') return
    restartTimer = setTimeout(() => {
      restartTimer = null
      forkHost()
    }, outcome.delayMs)
  })
}

function bindIpc(): void {
  ipcMain.on('ultra:run-start', (_event, payload: unknown) => {
    // The untrusted IPC payload is validated against the renderer-facing contract
    // BEFORE any field access (P5 review r4). Invalid requests are reported to the
    // renderer (releasing the Run gate) instead of silently widened.
    if (!Value.Check(RendererStartRequest, payload)) {
      sendHostNotice('invalid run request')
      return
    }
    // Duplicate-start guard: never a second start-run for the same attempt.
    if (lifecycle.admitStart() !== 'admit') return
    retainedApply = null
    if (!child) {
      lifecycle.markRunSettled()
      sendHostNotice('run host is not running')
      return
    }
    const request = payload as {
      mode: 'mock' | 'live'
      fixture?: string
      fromNode?: string
      graph?: unknown
      skillsByNode?: unknown
      approved?: boolean
      projectRoot?: string
    }
    // Path grant: main resolves the validated fixture name against its own cwd —
    // the renderer only ever supplies a basename.
    const fixturePath = resolve(process.cwd(), 'fixtures', request.fixture ?? 'graph-run.json')
    if (request.mode === 'live') {
      const projectRoot = request.projectRoot
      let validDir = false
      if (typeof projectRoot === 'string' && projectRoot !== '') {
        try {
          validDir = fs.statSync(projectRoot).isDirectory()
        } catch {
          validDir = false
        }
      }
      if (!validDir) {
        lifecycle.markRunSettled()
        sendHostNotice('Select a project before starting a live run')
        return
      }
    }
    // Replay (inv.row9): node existence is checked by the engine before anything emits.
    // Live runs (P8) carry the authored graph instead of a fixture.
    try {
      child.postMessage({
        kind: 'start-run',
        mode: request.mode,
        fixturePath,
        ...(request.fromNode !== undefined ? { fromNode: request.fromNode } : {}),
        ...(request.mode === 'live' && request.graph ? { graph: request.graph } : {}),
        ...(request.mode === 'live' && request.skillsByNode ? { skillsByNode: request.skillsByNode } : {}),
        ...(request.mode === 'live' && request.projectRoot ? { projectRoot: request.projectRoot } : {}),
        ...(request.approved !== undefined ? { approved: request.approved } : {}),
      })
    } catch {
      lifecycle.markRunSettled()
      sendHostNotice('run host is not running')
    }
  })
  ipcMain.on('ultra:run-ack', (_event, runId: string, upTo: number) => {
    child?.postMessage({ kind: 'ack', runId, upTo })
  })
  ipcMain.on('ultra:run-cancel', (_event, runId: string) => {
    child?.postMessage({ kind: 'cancel-run', runId })
  })
  ipcMain.handle('ultra:apply-workspace', (_event, payload: unknown) => {
    if (!Value.Check(ApplyWorkspaceRequest, payload)) {
      return { ok: false, error: 'invalid apply request' }
    }
    if (!retainedApply) {
      return { ok: false, error: 'nothing retained' }
    }
    try {
      applyWorkspace(retainedApply.projectRoot, retainedApply.dest)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: String(err).slice(0, 200) }
    }
  })
}

function restoreRetainedFromDisk(): void {
  const record = loadRetainRecord(app.getPath('userData'))
  if (!record) {
    retainedApply = null
    return
  }
  retainedApply = { dest: record.dest, projectRoot: record.projectRoot }
  const notice = {
    kind: 'workspace-retained' as const,
    runId: record.runId,
    summary: record.summary.slice(0, 16_000),
    dest: record.dest,
    projectRoot: record.projectRoot,
  }
  if (Value.Check(HostMessage, notice)) emitToRenderer(notice)
}

export function startRunHost(win: BrowserWindow): void {
  // Already launched: swap the relay and replay — do not fork a second utility.
  assignRelay(win, launched)
  if (!ipcBound) {
    ipcBound = true
    bindIpc()
  }
  if (launched) return
  launched = true
  forkHost()
  restoreRetainedFromDisk()
}

export function retargetRunHost(win: BrowserWindow): void {
  assignRelay(win, true)
}

/** Quit handshake: ask the utility to cancel the active run and reap CLI
 *  process groups, then quit once it acknowledges (hard deadline so a stuck
 *  utility can never block app exit). */
export function requestRunHostShutdown(done: () => void): void {
  shuttingDown = true
  if (restartTimer !== null) {
    clearTimeout(restartTimer)
    restartTimer = null
  }
  if (!child) {
    done()
    return
  }
  shutdownDone = done
  try {
    child.postMessage({ kind: 'shutdown' })
  } catch {
    done()
    return
  }
  setTimeout(() => {
    if (shutdownDone === done) {
      shutdownDone = null
      done()
    }
  }, 3_000)
}
