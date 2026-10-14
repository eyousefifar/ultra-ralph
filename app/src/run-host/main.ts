import { Value } from '@sinclair/typebox/value'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { nextCheckpointManifest } from './checkpoints'
import { seedIsolatedWorkspace } from './project-workspace'
import { retainWorkspaces } from './workspace-diff'
import { materializeSkills } from '../shared/forge/materialize'
import { ControlRequest, PtyHostMessage, WorkspaceRetainedNotice, type StartRunRequestT } from '../shared/contracts/protocol'
import { PtyControlRequest } from '../shared/contracts/pty'
import { ModelsNotice, type ListModelsRequestT, type ModelOptionT } from '../shared/contracts/models'
import { fetchModelCatalog } from './model-catalog'
import type { GraphDefT, GraphNodeT } from '../shared/contracts/graph'
import { createMockDriver, loadMockScript } from '../shared/run-host/mock-player'
import { resolveLiveRoute } from './live-routing'
import { createPtyRegistry } from './pty-registry'
import { createPtyDriver } from './pty-driver'
import { createRunEngine, type RunEngine, type RunNodeInput } from '../shared/run-host/run-engine'
import type { RunEventT } from '../shared/contracts/run'
import { createLiveBus } from './bus/live'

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
/** Host-owned checkpoint manifest (P5 review r7): per fixture, the set of nodes
 *  with engine-certified completion from the last settled run. A replay may only
 *  reuse certified checkpoints. */
const checkpoints = new Map<string, Set<string>>()
/** The active start() promise — a cancelled run reports settled before its driver
 *  promise resolves, so stats alone admit overlapping runs during the grace
 *  window (P5 review r5). */
let activeStart: Promise<void> | null = null
/** R6-02: latched by the shutdown handshake — the host is exiting, so every
 *  later control request (especially start-run) is refused. */
let shuttingDown = false

port.on('message', (event: { data: unknown }) => {
  const msg: unknown = event.data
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
    setTimeout(() => {
      port.postMessage({ kind: 'shutdown-ack' })
      setTimeout(() => process.exit(0), 250)
    }, active ? 1_500 : 0)
    return
  }
  startRun(msg)
}

/** Reduce joins run in-host — no CLI, no agent, no prompt (same predicate as the engine). */
const isAgentNode = (node: GraphDefT['nodes'][number]): node is GraphNodeT =>
  !('kind' in node && node.kind === 'reduce')

function startRun(req: StartRunRequestT): void {
  if (shuttingDown) return
  // "The run starts only after this review" is HOST-ENFORCED: no operator
  // sign-off from the blocking sheet, no run (P8 outcome-1 review r7).
  if (req.approved !== true) {
    port.postMessage({ kind: 'error', message: 'run refused: operator review approval missing' })
    return
  }
  if (current && (activeStart !== null || current.stats().status === 'running')) return
  // Live mode (P8): the authored graph drives real agent CLIs through the same
  // engine contract — INTERACTIVELY (docs/platform/pty-engine.md). Each agent
  // node's harness runs inside a PTY in this process; CLI executables come from
  // app configuration (env), never from the renderer. Per-agent routes
  // (ULTRA_LIVE_CLI_<AGENT>) stand alone — the generic ULTRA_LIVE_CLI is only a
  // fallback (P8 review r2).
  if (req.mode === 'live') {
    if (!req.graph) {
      port.postMessage({ kind: 'error', message: 'live mode requires an authored graph' })
      return
    }
    const projectRoot = req.projectRoot
    if (typeof projectRoot !== 'string' || projectRoot === '') {
      port.postMessage({ kind: 'error', message: 'Select a project before starting a live run' })
      return
    }
    try {
      if (!fs.statSync(projectRoot).isDirectory()) throw new Error('not a directory')
    } catch {
      port.postMessage({ kind: 'error', message: 'Select a project before starting a live run' })
      return
    }
    // Locked decision for interactive runs: eval gates need a numeric checker
    // verdict the terminal transport cannot produce yet — refuse before any
    // workspace exists. Mock runs keep the full gate/refine loop.
    if ((req.graph.gates?.length ?? 0) > 0) {
      port.postMessage({ kind: 'error', message: 'interactive live runs do not support gates yet — remove gates or use a mock run' })
      return
    }
    currentRunId = `run-${Math.random().toString(36).slice(2, 10)}`
    // R6-01: the catch must be able to sweep workspace trees even when engine
    // construction throws before this closure is built — hence a hoisted
    // binding, not a const inside the try.
    let cleanupWorkspaces: () => void = () => {}
    try {
      const graph = req.graph
      const env = process.env as Record<string, string | undefined>
      // preflight: every agent node's CLI must resolve to a route BEFORE anything
      // starts — a mid-run missing route would orphan work halfway through.
      // Reduce joins are host-owned and run in-process, so they need no route.
      for (const node of graph.nodes) {
        if (!isAgentNode(node)) continue
        if (!resolveLiveRoute(env, node.agent)) {
          port.postMessage({ kind: 'error', message: `run-host: no CLI configured for agent "${node.agent}" of node "${node.id}"` })
          return
        }
      }
      const agentNodes = graph.nodes.filter(isAgentNode)
      const agentOf = new Map(agentNodes.map((n) => [n.id, n.agent]))
      // per-agent CLI routing: ULTRA_LIVE_CLI_<AGENT> wins over the generic
      // ULTRA_LIVE_CLI
      const routeFor = (nodeId: string) => resolveLiveRoute(env, agentOf.get(nodeId) ?? '')
      const prompts = new Map(agentNodes.map((n) => [n.id, n.prompt]))
      // Node workspaces: each node gets a randomized, NON-SIBLING directory
      // seeded as an isolated copy of the selected project (uncommitted
      // included). Skills are materialized into THAT copy. The original
      // project is not mutated. A reviewable dest diff is retained at settle;
      // apply is explicit. Temporary-directory isolation is not a Seatbelt sandbox.
      const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), `ultra-ws-${currentRunId}-`))
      const manifestRoot = fs.mkdtempSync(path.join(os.tmpdir(), `ultra-manifest-${currentRunId}-`))
      const skillsByNode = req.skillsByNode ?? {}
      const nodeDests: string[] = []
      let engineRef: RunEngine | null = null
      const runAbort = new AbortController()
      const nodeStatus = new Map<string, string>()
      // Agent bus (docs/platform/agent-bus.md) — every setup failure inside
      // degrades the run to the file protocol; the bus is an upgrade, never a
      // gate. nodeWorkspace registers each workspace so the bus can decide
      // per node whether its harness really has the tools.
      const bus = createLiveBus({
        runId: currentRunId,
        env,
        projectRoot,
        wsRoot,
        manifestRoot,
        skillsByNode,
        registry: ptyRegistry,
        agentOf: (id) => agentOf.get(id) ?? '',
        routeFor,
        statusOf: (id) => nodeStatus.get(id) ?? 'queued',
        roleOf: (id) => (prompts.get(id) ?? '').slice(0, 200),
        labelOf: (id) => agentNodes.find((n) => n.id === id)?.label ?? id,
        agentNodeIds: agentNodes.map((n) => n.id),
        emitExternal: (event) => engineRef?.emitExternal(event) ?? false,
        signal: runAbort.signal,
      })
      const nodeWorkspace = (nodeId: string): string => {
        const privateParent = fs.mkdtempSync(path.join(wsRoot, 'p-'))
        const dir = fs.mkdtempSync(path.join(privateParent, 'w-'))
        seedIsolatedWorkspace(projectRoot, dir)
        const attached = skillsByNode[nodeId] ?? []
        if (attached.length > 0) {
          materializeSkills(dir, attached, { manifestDir: path.join(manifestRoot, nodeId) })
        }
        nodeDests.push(dir)
        bus.attachWorkspace(nodeId, dir)
        return dir
      }
      cleanupWorkspaces = (): void => {
        try {
          fs.rmSync(wsRoot, { recursive: true, force: true })
        } catch {
          /* best effort */
        }
        try {
          fs.rmSync(manifestRoot, { recursive: true, force: true })
        } catch {
          /* best effort */
        }
      }
      // New run: release the previous run's session records (rings are
      // memory); the registry itself lives for the whole utility lifetime.
      ptyRegistry.reset()
      const nodeTimeoutMs = Number.parseInt(env.ULTRA_PTY_NODE_TIMEOUT_MS ?? '', 10)
      const liveDriver = {
        async runNode(emit: Parameters<Parameters<typeof createRunEngine>[1]['runNode']>[0], signal: AbortSignal, nodeId: string, attempt: number, inputs: RunNodeInput[] = []) {
          const route = routeFor(nodeId)
          if (!route) throw new Error(`run-host: no CLI configured for agent of node "${nodeId}"`)
          const inner = createPtyDriver({
            registry: ptyRegistry,
            runId: currentRunId ?? 'run-unknown',
            agent: agentOf.get(nodeId) ?? '',
            command: route.command,
            args: route.args,
            prompts: (id: string) => prompts.get(id) ?? '',
            workspaces: nodeWorkspace,
            models: (id: string) => agentNodes.find((n) => n.id === id)?.model ?? '',
            ...(Number.isFinite(nodeTimeoutMs) && nodeTimeoutMs > 0 ? { timeoutMs: nodeTimeoutMs } : {}),
            ...(bus.available && bus.nodeEnabled(nodeId)
              ? {
                  env: bus.agentEnv(nodeId),
                  bus: {
                    hub: bus.hub,
                    outputKind: (id: string) => agentNodes.find((n) => n.id === id)?.output.kind ?? ('text' as const),
                  },
                }
              : {}),
          })
          await inner.runNode(emit, signal, nodeId, attempt, inputs)
        },
      }
      const engine = createRunEngine(graph, liveDriver, { logWindow: 256, runId: currentRunId })
      engineRef = engine
      current = engine
      engine.onEvent((event) => {
        if (event.type === 'node-status') nodeStatus.set(event.nodeId, event.status)
        port.postMessage(event)
      })
      // Same overlap guard as mock runs: during the cancel grace window the
      // stats status already reads 'cancelled', so only the active start
      // promise can keep a second engine out (P8 review r2).
      activeStart = bus
        .start()
        .then(() => engine.start({ fromNode: req.fromNode }))
        .catch((err: unknown) => {
          port.postMessage({ kind: 'error', message: String(err).slice(0, 300) })
        })
        .finally(async () => {
          activeStart = null
          // Reap every harness group BEFORE the workspaces — the PTY
          // children's cwd — are swept. Session records stay replayable.
          await ptyRegistry.killAll()
          bus.consults.dispose()
          bus.hub.dispose()
          runAbort.abort()
          await bus.stop()
          if (nodeDests.length > 0 && currentRunId) {
            try {
              const retained = retainWorkspaces(projectRoot, nodeDests)
              const notice = {
                kind: 'workspace-retained' as const,
                runId: currentRunId,
                summary: retained.summary.slice(0, 16_000),
                dest: retained.dest,
                projectRoot,
              }
              if (Value.Check(WorkspaceRetainedNotice, notice)) port.postMessage(notice)
            } catch {
              /* retain is best-effort; never the run-error channel */
            }
          }
          cleanupWorkspaces()
        })
    } catch (err) {
      // engine construction can throw synchronously (duplicate ids, invalid
      // gates) BEFORE any start promise exists — the workspace trees would
      // otherwise leak on every such request (P8 review r6). startRun is
      // sync; the reap continues in the background.
      void ptyRegistry.killAll()
      cleanupWorkspaces()
      port.postMessage({ kind: 'error', message: String(err).slice(0, 300) })
      current = null
    }
    return
  }
  currentRunId = `run-${Math.random().toString(36).slice(2, 10)}`
  try {
    const fixturePath = req.fixturePath ?? path.resolve('fixtures', req.fixture ?? 'graph-run.json')
    const script = loadMockScript(fs.readFileSync(fixturePath, 'utf8'))
    const engine = createRunEngine(script.graph, createMockDriver(script), { logWindow: 256, runId: currentRunId })
    current = engine
    // Replay trust (P5 review r7): the fixture's last certified checkpoints must
    // cover every node upstream of the replay target.
    let priorCheckpoints: Set<string> | undefined
    if (req.fromNode !== undefined) {
      priorCheckpoints = checkpoints.get(fixturePath)
      if (!priorCheckpoints) {
        port.postMessage({ kind: 'error', message: 'replay refused: no certified checkpoints for this graph' })
        return
      }
    }
    // Single firehose handler: relay to the renderer AND track certified
    // completions for the checkpoint manifest.
    const completed = new Set<string>()
    engine.onEvent((event: RunEventT) => {
      if (event.type === 'node-complete') completed.add(event.nodeId)
      port.postMessage(event)
    })
    activeStart = engine
      .start({ fromNode: req.fromNode, completedNodes: priorCheckpoints ? [...priorCheckpoints] : undefined })
      .catch((err: unknown) => {
        // Engine contract failures settle the run failed and reject start(); report
        // instead of crashing the utility.
        port.postMessage({ kind: 'error', message: String(err).slice(0, 300) })
      })
      .finally(() => {
        // The manifest only certifies what actually emitted node-complete, so it
        // is honest for failed and cancelled runs alike. A replay's reused prefix
        // keeps its prior certification (P5 review r8).
        checkpoints.set(fixturePath, nextCheckpointManifest(script.graph, priorCheckpoints, req.fromNode, completed))
        activeStart = null
      })
  } catch (err) {
    port.postMessage({ kind: 'error', message: String(err).slice(0, 300) })
    current = null
  }
}
