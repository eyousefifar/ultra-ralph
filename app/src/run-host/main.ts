import { Value } from '@sinclair/typebox/value'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { nextCheckpointManifest } from './checkpoints'
import { seedIsolatedWorkspace } from './project-workspace'
import { retainWorkspaces } from './workspace-diff'
import { materializeSkills } from '../shared/forge/materialize'
import { ControlRequest, WorkspaceRetainedNotice, type StartRunRequestT } from '../shared/contracts/protocol'
import type { GraphDefT, GraphNodeT } from '../shared/contracts/graph'
import { createMockDriver, loadMockScript } from '../shared/run-host/mock-player'
import { createCliDriver } from './cli-driver'
import { resolveLiveRoute } from './live-routing'
import { createRunEngine, type RunEngine, type RunNodeInput } from '../shared/run-host/run-engine'
import type { RunEventT } from '../shared/contracts/run'

// Run-host entry, forked via utilityProcess.fork (out/main/run-host.cjs — CJS:
// utilityProcess loads CommonJS even under a "type": "module" app). Control and the
// event firehose both flow over parentPort; main relays to the renderer.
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
  if (!Value.Check(ControlRequest, msg)) return
  handleControl(msg)
})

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
  // engine contract. CLI executables come from app configuration (env), never
  // from the renderer. Per-agent routes (ULTRA_LIVE_CLI_<AGENT>) stand alone —
  // the generic ULTRA_LIVE_CLI is only a fallback (P8 review r2).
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
      const nodeWorkspace = (nodeId: string): string => {
        const privateParent = fs.mkdtempSync(path.join(wsRoot, 'p-'))
        const dir = fs.mkdtempSync(path.join(privateParent, 'w-'))
        seedIsolatedWorkspace(projectRoot, dir)
        const attached = skillsByNode[nodeId] ?? []
        if (attached.length > 0) {
          materializeSkills(dir, attached, { manifestDir: path.join(manifestRoot, nodeId) })
        }
        nodeDests.push(dir)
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
      const liveDriver = {
        async runNode(emit: Parameters<Parameters<typeof createRunEngine>[1]['runNode']>[0], signal: AbortSignal, nodeId: string, attempt: number, inputs: RunNodeInput[] = []) {
          const route = routeFor(nodeId)
          if (!route) throw new Error(`run-host: no CLI configured for agent of node "${nodeId}"`)
          let cwd: string
          try {
            cwd = nodeWorkspace(nodeId)
          } catch (err) {
            throw new Error(`run-host: workspace setup failed for node "${nodeId}": ${String(err).slice(0, 160)}`)
          }
          const inner = createCliDriver({
            command: route.command,
            args: route.args,
            prompts: (id: string) => prompts.get(id) ?? '',
            models: (id) => agentNodes.find((n) => n.id === id)?.model ?? '',
            cwd,
            workspaceRoot: cwd,
          })
          await inner.runNode(emit, signal, nodeId, attempt, inputs)
        },
      }
      const engine = createRunEngine(graph, liveDriver, { logWindow: 256, runId: currentRunId })
      current = engine
      engine.onEvent((event) => port.postMessage(event))
      // Same overlap guard as mock runs: during the cancel grace window the
      // stats status already reads 'cancelled', so only the active start
      // promise can keep a second engine out (P8 review r2).
      activeStart = engine
        .start({ fromNode: req.fromNode })
        .catch((err: unknown) => {
          port.postMessage({ kind: 'error', message: String(err).slice(0, 300) })
        })
        .finally(() => {
          activeStart = null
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
      // otherwise leak on every such request (P8 review r6)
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
