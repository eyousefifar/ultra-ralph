import { join, resolve } from 'node:path'
import fs from 'node:fs'
import { app, ipcMain, powerSaveBlocker, utilityProcess, type BrowserWindow } from 'electron'
import { Value } from '@sinclair/typebox/value'
import { Type } from '@sinclair/typebox'
import { ApplyWorkspaceRequest, HostMessage, RendererStartRequest } from '../shared/contracts/protocol'
import { PtyControlRequest, PtyDataNotice, type PtySessionNoticeT } from '../shared/contracts/pty'
import { ModelsNotice } from '../shared/contracts/models'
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
// PTY sessions (docs/platform/pty-engine.md) ride DEDICATED channels: raw byte
// chunks on `ultra:pty:data`, session metadata on `ultra:pty`. The run-host ring
// is the replay source — main only forwards and keeps a session-state snapshot
// so a reloaded window learns the current session roster.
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
/** Session roster snapshot (sessionId → last notice) for replay-on-reload. */
const ptyRoster = new Map<string, PtySessionNoticeT>()
let powerBlockerId: number | null = null
/** Pending `ultra:models-list` invokes, keyed by the reqId sent to the utility. */
const pendingModelRequests = new Map<number, { resolve: (v: { models: Array<{ id: string; displayName?: string; isDefault?: boolean }>; unavailable?: string }) => void; timer: ReturnType<typeof setTimeout> }>()
let nextModelReqId = 1

/** The agent kinds the models channel accepts — mirrors AgentKind without
 *  importing the graph contract into this module's hot path. */
const ModelsAgent = Type.Union([
  Type.Literal('zcode'),
  Type.Literal('codex'),
  Type.Literal('claude'),
  Type.Literal('gemini'),
  Type.Literal('grok'),
])

function ensurePowerBlocker(): void {
  if (powerBlockerId !== null) return
  powerBlockerId = powerSaveBlocker.start('prevent-app-suspension')
}

function maybeReleasePowerBlocker(): void {
  if (powerBlockerId === null) return
  const live = [...ptyRoster.values()].some((n) => n.state === 'starting' || n.state === 'running')
  if (live) return
  powerSaveBlocker.stop(powerBlockerId)
  powerBlockerId = null
}

function resetPtySessions(): void {
  ptyRoster.clear()
  if (powerBlockerId !== null) {
    powerSaveBlocker.stop(powerBlockerId)
    powerBlockerId = null
  }
}

function forwardPtyToWindow(win: BrowserWindow, msg: unknown, kind: string): void {
  if (win.isDestroyed()) return
  if (kind === 'pty-data') win.webContents.send('ultra:pty:data', msg)
  else win.webContents.send('ultra:pty', msg)
}

function relayPtyNotice(msg: unknown, kind: string): void {
  if (kind === 'pty-session') {
    const notice = msg as PtySessionNoticeT
    if (notice.sessionId !== undefined) ptyRoster.set(notice.sessionId, notice)
    if (notice.state === 'starting') ensurePowerBlocker()
    else maybeReleasePowerBlocker()
  }
  if (relay && !relay.isDestroyed()) forwardPtyToWindow(relay, msg, kind)
}

function replayPtyTo(win: BrowserWindow): void {
  for (const notice of ptyRoster.values()) forwardPtyToWindow(win, notice, 'pty-session')
}

function emitToRenderer(msg: unknown): void {
  eventBuffer.push(msg)
  if (relay && !relay.isDestroyed()) relay.webContents.send('ultra:event', msg)
}

function replayTo(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  eventBuffer.replay((msg) => {
    if (!win.isDestroyed()) win.webContents.send('ultra:event', msg)
  })
  replayPtyTo(win)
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
  // Agent-bus bridge (docs/platform/agent-bus.md): packaged = extraResources; dev = repo tree.
  const bridge = app.isPackaged ? join(process.resourcesPath, 'ultra-mcp-bridge.cjs') : join(import.meta.dirname, '..', '..', 'resources', 'ultra-mcp-bridge.cjs')
  child = utilityProcess.fork(join(import.meta.dirname, 'run-host.cjs'), [], { env: { ...process.env, ULTRA_BUS_BRIDGE: bridge } })
  lifecycle.markSpawned()

  child.on('message', (msg) => {
    // Generation fence: late messages from a dead utility are dropped.
    if (!lifecycle.isCurrentGeneration(generation)) return
    // Model-catalog replies: reqId-correlated, resolved against the pending
    // invoke — utility→main only, never the renderer firehose.
    if (Value.Check(ModelsNotice, msg)) {
      const pending = pendingModelRequests.get(msg.reqId)
      if (pending !== undefined) {
        pendingModelRequests.delete(msg.reqId)
        clearTimeout(pending.timer)
        pending.resolve({ models: msg.models, ...(msg.error !== undefined ? { unavailable: msg.error } : {}) })
      }
      return
    }
    // PTY notices: dedicated boundary, dedicated channels (never the run
    // firehose — byte chunks would flood the event buffer and the renderer's
    // RunEvent validation).
    if (Value.Check(PtyDataNotice, msg)) {
      relayPtyNotice(msg, 'pty-data')
      return
    }
    if (
      typeof msg === 'object' && msg !== null && 'kind' in msg &&
      ((msg as { kind?: string }).kind === 'pty-session' || (msg as { kind?: string }).kind === 'pty-attached')
    ) {
      relayPtyNotice(msg, (msg as { kind: string }).kind)
      return
    }
    // Boundary: only contract-valid events and closed host notices reach the
    // renderer (P5 review r9).
    if (!Value.Check(HostMessage, msg)) {
      console.error('[run-host] dropped non-conformant utility message')
      return
    }
    if ('kind' in msg && msg.kind === 'shutdown-ack') {
      // Utility-only notice: completes the quit handshake, never relayed.
      resetPtySessions()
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
    resetPtySessions()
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
    if (process.env.ULTRA_PTY_DEBUG) console.error('[run-start-recv]', JSON.stringify(payload).slice(0, 400))
    if (!Value.Check(RendererStartRequest, payload)) {
      if (process.env.ULTRA_PTY_DEBUG) {
        for (const e of Value.Errors(RendererStartRequest, payload)) {
          console.error('[run-start-invalid]', JSON.stringify(e.path), e.message)
        }
      }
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
  // PTY control (attach/detach/write/resize/ack/kill): validated, then relayed
  // verbatim to the utility — it owns every session.
  ipcMain.on('ultra:pty-cmd', (_event, payload: unknown) => {
    if (!Value.Check(PtyControlRequest, payload)) return
    child?.postMessage(payload)
  })
  // Model catalog: correlated request to the utility; 10s deadline so a dead
  // or wedged run-host can never hang the inspector.
  ipcMain.handle('ultra:models-list', (_event, agent: unknown) => {
    if (!Value.Check(ModelsAgent, agent) || child === null) {
      return { models: [], unavailable: 'model catalog is unavailable' }
    }
    const reqId = nextModelReqId++
    return new Promise<{ models: Array<{ id: string; displayName?: string; isDefault?: boolean }>; unavailable?: string }>((resolve) => {
      const timer = setTimeout(() => {
        pendingModelRequests.delete(reqId)
        resolve({ models: [], unavailable: `model catalog timed out for "${agent as string}"` })
      }, 10_000)
      pendingModelRequests.set(reqId, { resolve, timer })
      child?.postMessage({ kind: 'list-models', reqId, agent })
    })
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
