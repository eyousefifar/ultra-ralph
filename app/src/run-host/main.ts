import { Value } from '@sinclair/typebox/value'
import { ControlRequest, PtyHostMessage, type StartRunRequestT } from '../shared/contracts/protocol'
import { acceptChatHostMessage } from './chat-turn'
import { acceptStudioHostMessage, endStudioSession } from './studio-session'
import { PtyControlRequest } from '../shared/contracts/pty'
import { ModelsNotice, type ListModelsRequestT, type ModelOptionT } from '../shared/contracts/models'
import { fetchModelCatalog } from './model-catalog'
import { createPtyRegistry } from './pty-registry'
import { beginGraphRun } from './start-run'
import type { RunEngine } from '../shared/run-host/run-engine'

// Run-host entry, forked via utilityProcess.fork (out/main/run-host.cjs — CJS:
// utilityProcess loads CommonJS even under a "type": "module" app). Control and the
// event firehose both flow over parentPort; main relays to the renderer.
// Live runs are INTERACTIVE (docs/platform/pty-engine.md): each agent node's
// harness CLI runs inside a PTY owned by this process; the renderer attaches to
// the session and both watches the harness and answers its questions. PTY
// control requests (attach/detach/write/resize/ack/kill) arrive on the same
// port alongside run control.
const port = process.parentPort
let current: RunEngine | null = null
let currentRunId: string | null = null
/** The active start() promise — a cancelled run reports settled before its driver
 *  promise resolves, so stats alone admit overlapping runs during the grace
 *  window (P5 review r5). */
let activeStart: Promise<void> | null = null
/** R6-02: latched by the shutdown handshake — the host is exiting, so every
 *  later control request (especially start-run) is refused. */
let shuttingDown = false

port.on('message', (event: { data: unknown }) => {
  const msg: unknown = event.data
  if (acceptChatHostMessage(msg)) return
  if (acceptStudioHostMessage(msg)) return
  if (Value.Check(PtyControlRequest, msg)) {
    handlePtyControl(msg)
    return
  }
  if (!Value.Check(ControlRequest, msg)) return
  handleControl(msg)
})

/** Session registry, module-lifetime: sessions must stay attachable AFTER a
 *  run settles (ring replay of the transcript) until the next run resets the
 *  records — a window opening the Execution tab late must never find its
 *  attach refused. */
const ptyRegistry = createPtyRegistry({
  onState: (info, detail) => postPty({
    kind: 'pty-session',
    runId: info.runId,
    sessionId: info.sessionId,
    nodeId: info.nodeId,
    agent: info.agent,
    state: info.state,
    ...(detail !== undefined ? { detail } : {}),
  }),
  onAttached: (sessionId, token, cols, rows) => postPty({ kind: 'pty-attached', sessionId, token, cols, rows }),
  onDataChunk: (sessionId, seq, chunk) => postPty({ kind: 'pty-data', sessionId, seq, chunk }),
})

function handlePtyControl(msg: unknown): void {
  const req = msg as { kind: string; sessionId: string }
  if (req.kind === 'pty-attach') ptyRegistry.attach(req.sessionId)
  else if (req.kind === 'pty-detach') ptyRegistry.detach(req.sessionId, (msg as { token: string }).token)
  else if (req.kind === 'pty-write') ptyRegistry.write(req.sessionId, (msg as { bytes: Uint8Array }).bytes)
  else if (req.kind === 'pty-resize') {
    const r = msg as { cols: number; rows: number }
    ptyRegistry.resize(req.sessionId, r.cols, r.rows)
  } else if (req.kind === 'pty-ack') ptyRegistry.ack(req.sessionId, (msg as { bytes: number }).bytes)
  else if (req.kind === 'pty-kill') ptyRegistry.kill(req.sessionId)
}

/** Post a PTY notice to main only when it satisfies the contract — the same
 *  emit-time validation discipline the run engine applies to RunEvents. */
function postPty(msg: unknown): void {
  if (!Value.Check(PtyHostMessage, msg)) return
  port.postMessage(msg)
}

/** Model-catalog fetches are reqId-correlated: the reply goes back to main,
 *  which resolves the pending renderer invoke. Never the event firehose. */
async function listModels(req: ListModelsRequestT): Promise<void> {
  let models: ModelOptionT[] = []
  let error: string | null = null
  try {
    models = await fetchModelCatalog(req.agent, process.env as Record<string, string | undefined>)
  } catch (err) {
    error = String(err instanceof Error ? err.message : err).slice(0, 200)
  }
  const notice = { kind: 'models' as const, reqId: req.reqId, agent: req.agent, models, ...(error !== null ? { error } : {}) }
  if (Value.Check(ModelsNotice, notice)) port.postMessage(notice)
}

function handleControl(msg: unknown): void {
  if (!Value.Check(ControlRequest, msg)) return
  if (msg.kind === 'ack') {
    current?.ack(msg.runId, msg.upTo)
    return
  }
  if (msg.kind === 'cancel-run') {
    if (current && currentRunId === msg.runId) current.cancel()
    return
  }
  if (msg.kind === 'ping') {
    port.postMessage({ kind: 'pong' })
    return
  }
  if (msg.kind === 'list-models') {
    void listModels(msg)
    return
  }
  if (msg.kind === 'shutdown') {
    // Quit handshake: abort the active run and ack only AFTER the CLI driver's
    // group-reaping window has elapsed — acknowledging earlier would let the
    // app tear the utility down before its grandchildren are reaped (P8
    // review r3). The 3s main-side deadline keeps quit bounded regardless.
    // activeStart is the authority — during the cancel grace window stats
    // already reads 'cancelled' while reaping is still in flight (P8 review r4)
    shuttingDown = true
    const active = activeStart !== null
    try {
      current?.cancel()
    } catch {
      /* an unsettled engine must not block quit */
    }
    void endStudioSession()
    setTimeout(() => {
      port.postMessage({ kind: 'shutdown-ack' })
      setTimeout(() => process.exit(0), 250)
    }, active ? 1_500 : 0)
    return
  }
  startRun(msg)
}

function startRun(req: StartRunRequestT): void {
  if (shuttingDown) return
  if (req.approved !== true) {
    port.postMessage({ kind: 'error', message: 'run refused: operator review approval missing' })
    return
  }
  if (current && (activeStart !== null || current.stats().status === 'running')) return
  activeStart = (async () => {
    const begun = await beginGraphRun(req, {
      post: (msg) => port.postMessage(msg),
      registry: ptyRegistry,
      env: process.env,
    })
    if (!begun) return
    current = begun.engine
    currentRunId = begun.runId
    try {
      await begun.done
    } finally {
      if (current === begun.engine) {
        /* settled; rings stay until the next run resets them */
      }
    }
  })().finally(() => {
    activeStart = null
  })
}
