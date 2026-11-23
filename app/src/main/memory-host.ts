import { join } from 'node:path'
import { app, ipcMain, utilityProcess, type BrowserWindow } from 'electron'
import { Value } from '@sinclair/typebox/value'
import {
  FactWindow,
  MemoryAskResult,
  MemoryConnectResult,
  MemoryInvoke,
  MemoryReply,
  Neighborhood,
  UnitWindow,
  type MemoryInvokeT,
} from '../shared/contracts/memory'
import { createRunHostLifecycle } from './run-host-lifecycle'

// Separate utility from run-host. The crash fence is its own instance: a PTY
// crash must not restart SQLite, and a database crash must not kill PTYs.
const lifecycle = createRunHostLifecycle()
let launched = false
let ipcBound = false
let child: ReturnType<typeof utilityProcess.fork> | null = null
let shuttingDown = false
let restartTimer: ReturnType<typeof setTimeout> | null = null
let nextReqId = 1

type Pending = {
  resolve: (body: unknown) => void
  timer: ReturnType<typeof setTimeout>
  kind: MemoryInvokeT['kind']
}

const pending = new Map<number, Pending>()

function failPending(reason: string): void {
  for (const [id, waiter] of pending) {
    clearTimeout(waiter.timer)
    pending.delete(id)
    waiter.resolve({ reason })
  }
}

function expected(kind: MemoryInvokeT['kind'], body: unknown): unknown {
  if ((kind === 'connect' || kind === 'disconnect') && Value.Check(MemoryConnectResult, body)) return body
  if (kind === 'facts' && Value.Check(FactWindow, body)) return body
  if (kind === 'memories' && Value.Check(UnitWindow, body)) return body
  if (kind === 'neighborhood' && Value.Check(Neighborhood, body)) return body
  if (kind === 'ask' && Value.Check(MemoryAskResult, body)) return body
  if (body && typeof body === 'object' && 'reason' in body && typeof (body as { reason?: unknown }).reason === 'string') {
    return { reason: (body as { reason: string }).reason.slice(0, 400) }
  }
  return { reason: 'memory host sent a bad payload' }
}

function forkHost(): void {
  const generation = lifecycle.generation
  const dbFile = join(app.getPath('userData'), 'memory.sqlite')
  child = utilityProcess.fork(join(import.meta.dirname, 'memory-host.cjs'), [], {
    serviceName: 'memory-host',
    env: { ...process.env, ULTRA_MEMORY_DB: dbFile },
  })
  lifecycle.markSpawned()
  child.on('message', (msg) => {
    if (!lifecycle.isCurrentGeneration(generation)) return
    if (typeof msg === 'object' && msg !== null && 'kind' in msg && (msg as { kind?: unknown }).kind === 'memory-shutdown-ack') {
      shutdownDone?.()
      shutdownDone = null
      return
    }
    if (!Value.Check(MemoryReply, msg)) return
    const waiter = pending.get(msg.reqId)
    if (!waiter) return
    pending.delete(msg.reqId)
    clearTimeout(waiter.timer)
    waiter.resolve(expected(waiter.kind, msg.body))
  })
  child.on('exit', (code) => {
    if (!lifecycle.isCurrentGeneration(generation)) return
    if (code !== 0) console.error(`[memory-host] exited with code ${code}`)
    const outcome = lifecycle.onHostExit(Date.now())
    child = null
    failPending('memory host exited')
    if (shuttingDown) {
      shutdownDone?.()
      shutdownDone = null
      return
    }
    if (outcome.kind === 'crash-loop') return
    restartTimer = setTimeout(() => {
      restartTimer = null
      forkHost()
    }, outcome.delayMs)
  })
}

function ipcTimeout(payload: MemoryInvokeT): number {
  if (payload.kind === 'ask') return 180_000
  if (payload.kind === 'connect' && payload.llm.where === 'cli') return 180_000
  if (payload.kind === 'connect') return 12_000
  return 5_000
}

function ask(payload: MemoryInvokeT): Promise<unknown> {
  if (!child) return Promise.resolve({ reason: 'memory host is not running' })
  const reqId = nextReqId++
  const hostMsg = { ...payload, reqId }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(reqId)
      resolve({ reason: 'memory host timed out' })
    }, ipcTimeout(payload))
    pending.set(reqId, { resolve, timer, kind: payload.kind })
    try {
      child?.postMessage(hostMsg)
    } catch {
      clearTimeout(timer)
      pending.delete(reqId)
      resolve({ reason: 'memory host is not running' })
    }
  })
}

function bindIpc(): void {
  ipcMain.handle('ultra:memory', (_event, payload: unknown) => {
    if (!Value.Check(MemoryInvoke, payload)) return { reason: 'invalid memory request' }
    return ask(payload)
  })
}

export function startMemoryHost(_win: BrowserWindow): void {
  if (!ipcBound) {
    ipcBound = true
    bindIpc()
  }
  if (launched) return
  launched = true
  forkHost()
}

let shutdownDone: (() => void) | null = null

export function requestMemoryHostShutdown(done: () => void): void {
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
