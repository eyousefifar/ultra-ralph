import { Value } from '@sinclair/typebox/value'
import { RunEvent, MAX_GATE_ATTEMPTS, type RunEventT, type RunFinishedStatusT } from '../contracts/run'
import { GraphDef, type GraphDefT, type GraphReduceNodeT } from '../contracts/graph'
import { validateRunGraph } from './graph-gates'

function isReduceNode(node: GraphDefT['nodes'][number]): node is GraphReduceNodeT {
  return 'kind' in node && node.kind === 'reduce'
}

/** Edges that establish a predecessor for the ready-set (payload + fan-in + branch). */
function isReadyEdgeKind(kind: string): boolean {
  return kind === 'data' || kind === 'check' || kind === 'field-map' || kind === 'fan-in' || kind === 'branch'
}

export type { DriverEvent, EmitInput, RunDriver, RunEngine, RunEngineOptions, RunEngineState, RunEngineStats, RunNodeInput } from './run-engine-types'
import type { DriverEvent, EmitInput, RunDriver, RunEngine, RunEngineOptions, RunEngineState, RunEngineStats, RunNodeInput } from './run-engine-types'

const DEFAULT_LOG_WINDOW = 256
const DEFAULT_CANCEL_GRACE_MS = 2000

/** Node-scoped event types a driver may emit; lifecycle events are engine-owned. */
const NODE_EVENT_TYPES = new Set(['node-status', 'node-log', 'node-usage', 'node-result'])

export function createRunEngine(graph: GraphDefT, driver: RunDriver, options: RunEngineOptions = {}): RunEngine {
  if (!Value.Check(GraphDef, graph)) {
    throw new Error('run-host: graph violates the graph contract')
  }
  const logWindow = options.logWindow ?? DEFAULT_LOG_WINDOW
  const cancelGraceMs = options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS
  // Refine budget is a contract constant (inv.row6): 1 initial + 2 retries.
  const maxNodeRetries = MAX_GATE_ATTEMPTS - 1
  const now = options.now ?? Date.now

  const gates = validateRunGraph(graph)
  const nodeIds = new Set(graph.nodes.map((n) => n.id))
  const nodeIndex = new Map(graph.nodes.map((n, i) => [n.id, i] as const))
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n] as const))

  const runId = options.runId ?? `run-${Math.random().toString(36).slice(2, 10)}`
  let state: RunEngineState = 'idle'
  let cancelled = false
  let settledStatus: RunFinishedStatusT | null = null
  let lastSeq = 0
  let ackedThrough = 0
  let unackedLogs = 0
  let droppedLogs = 0
  let totalTokens = 0
  let totalCostUsd = 0
  let sawFailure = false
  let driverFailed = false
  let driverError: unknown = null
  let finishing = false
  const abort = new AbortController()
  const unackedLogSeqs = new Set<number>()
  const attemptByNode = new Map<string, number>()
  /** Completed-node payloads in graph order; failed/blocked nodes are omitted. */
  const completedPayloads = new Map<string, string>()

  function projectFieldMap(text: string, fieldMap: Record<string, string> | undefined): string {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return '{}'
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return '{}'
    }
    const src = parsed as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const [targetField, sourceField] of Object.entries(fieldMap ?? {})) {
      if (Object.prototype.hasOwnProperty.call(src, sourceField)) {
        out[targetField] = src[sourceField]
      }
    }
    return JSON.stringify(out)
  }

  function parsePayload(text: string): unknown {
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  }

  /** JSON output check: schema document when present; otherwise required-key presence. */
  function payloadSatisfiesRequired(nodeId: string, payload: string): boolean {
    const node = nodeById.get(nodeId)
    if (!node || isReduceNode(node)) return true
    if (node.output.kind !== 'json') return true
    const schema = node.output.schema
    const required = node.output.required
    if (!schema && !required?.length) return true
    let parsed: unknown
    try {
      parsed = JSON.parse(payload)
    } catch {
      return false
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return false
    }
    const obj = parsed as Record<string, unknown>
    if (schema) {
      for (const key of schema.required ?? []) {
        if (!Object.prototype.hasOwnProperty.call(obj, key)) return false
      }
      const properties = schema.properties ?? {}
      for (const [key, prop] of Object.entries(properties)) {
        if (!Object.prototype.hasOwnProperty.call(obj, key)) continue
        if (typeof obj[key] !== prop.type) return false
      }
      if (schema.additionalProperties === false) {
        for (const key of Object.keys(obj)) {
          if (!Object.prototype.hasOwnProperty.call(properties, key)) return false
        }
      }
    }
    if (required?.length) {
      for (const key of required) {
        if (!Object.prototype.hasOwnProperty.call(obj, key)) return false
      }
    }
    return true
  }

  function completeAgent(nodeId: string, payload: string): 'completed' | 'failed' {
    if (!payloadSatisfiesRequired(nodeId, payload)) {
      emit({ type: 'node-status', nodeId, status: 'failed' })
      sawFailure = true
      return 'failed'
    }
    completedPayloads.set(nodeId, payload)
    return 'completed'
  }

  /** Host concat: predecessor texts in `graph.nodes` order, JSON-array. */
  function concatReducePayload(nodeId: string): string {
    const fanInSources = new Set(
      (graph.edges ?? [])
        .filter((e) => e.kind === 'fan-in' && e.target === nodeId)
        .map((e) => e.source),
    )
    const values: unknown[] = []
    for (const n of graph.nodes) {
      if (!fanInSources.has(n.id)) continue
      const text = completedPayloads.get(n.id)
      if (text === undefined) continue
      values.push(parsePayload(text))
    }
    return JSON.stringify(values)
  }

  function inputsForNode(nodeId: string): RunNodeInput[] {
    const edges = graph.edges
    if (!edges || edges.length === 0) {
      const inputs: RunNodeInput[] = []
      for (const n of graph.nodes) {
        const text = completedPayloads.get(n.id)
        if (text !== undefined) inputs.push({ from: n.id, text })
      }
      return inputs
    }
    const inputs: RunNodeInput[] = []
    for (const edge of edges) {
      if (edge.target !== nodeId) continue
      if (edge.kind !== 'data' && edge.kind !== 'check' && edge.kind !== 'field-map' && edge.kind !== 'branch') continue
      const sourceText = completedPayloads.get(edge.source)
      if (sourceText === undefined) continue
      const text = edge.kind === 'field-map' ? projectFieldMap(sourceText, edge.fieldMap) : sourceText
      inputs.push({ from: edge.source, text })
    }
    return inputs
  }

  let onEvent: ((event: RunEventT) => void) | null = null
  let resolveSettled: ((value: 'cancelled' | PromiseLike<'cancelled'>) => void) | null = null

  function emit(partial: EmitInput, opts?: { throughCancel?: boolean }): boolean {
    if (!finishing && (state === 'settled' || (cancelled && opts?.throughCancel !== true))) return false
    const stamped: EmitInput = { ...partial }
    if ('nodeId' in stamped && !('attempt' in stamped)) {
      const attempt = attemptByNode.get(stamped.nodeId) ?? 1
      if (attempt > 1) (stamped as { attempt?: number }).attempt = attempt
    }
    const candidate = { ...stamped, runId, seq: lastSeq + 1, at: now() } as unknown as RunEventT
    if (!Value.Check(RunEvent, candidate)) {
      throw new Error(`run-host: emitted payload violates the run-event contract: ${JSON.stringify(partial).slice(0, 200)}`)
    }
    if (partial.type === 'node-log' && unackedLogs >= logWindow) {
      droppedLogs++
      return false
    }
    lastSeq = candidate.seq
    if (partial.type === 'node-log') {
      unackedLogs++
      unackedLogSeqs.add(candidate.seq)
    }
    onEvent?.(candidate)
    return true
  }

  /** Broker-side admission (agent-bus): admits through the cancel grace
   *  window (a cancelled run's consult teardown must still render), never
   *  after settle. Throws on contract violation, like every emit path. */
  function emitExternal(partial: EmitInput): boolean {
    if (finishing || state === 'settled') return false
    return emit(partial, { throughCancel: true })
  }

  function settle(status: RunFinishedStatusT): void {
    if (state === 'settled') return
    finishing = true
    state = 'settled'
    settledStatus = status
    emit({
      type: 'run-finished',
      status,
      totalTokens,
      totalCostUsd: Math.round(totalCostUsd * 1e6) / 1e6,
      dropped: droppedLogs,
      ackedThrough,
    })
    finishing = false
    if (resolveSettled) resolveSettled('cancelled')
  }

  type InvocationOutcome = {
    logs: string[]
    result: number | null
    attemptFailed: boolean
    invocationError: Error | null
  }

  /** Incoming data/check predecessor of a gated checker — the worker that revises on critique. */
  function critiqueWorkerId(checkerId: string): string | undefined {
    if ((graph.edges?.length ?? 0) === 0) return undefined
    for (const edge of graph.edges ?? []) {
      if (edge.target === checkerId && (edge.kind === 'data' || edge.kind === 'check')) return edge.source
    }
    return undefined
  }

  async function invokeAgent(nodeId: string, attempt: number, inputs: RunNodeInput[]): Promise<InvocationOutcome> {
    const gated = gates.some((g) => g.at === nodeId)
    attemptByNode.set(nodeId, attempt)
    // Per-invocation window: a shared engine counter would close overlapping siblings.
    let invocationOpen = true
    let invocationResult: number | null = null
    let attemptFailed = false
    const invocationLogs: string[] = []
    const inWindow = () => invocationOpen

    const emitCb = (event: DriverEvent): void => {
      try {
        if (driverFailed || cancelled || state === 'settled' || finishing) return
        if (!inWindow()) {
          throw new Error(`run-host: driver emitted after its segment completed ("${nodeId}" attempt ${attempt})`)
        }
        if (typeof event !== 'object' || event === null || !NODE_EVENT_TYPES.has(event.type)) {
          throw new Error(`run-host: driver emitted engine-owned or unknown event "${String((event as { type?: unknown })?.type)}"`)
        }
        if (!('nodeId' in event) || event.nodeId !== nodeId) {
          throw new Error(`run-host: driver emitted an event for "${String((event as { nodeId?: unknown }).nodeId)}" while running "${nodeId}"`)
        }
        const { attempt: _driverAttempt, ...clean } = event as DriverEvent & { attempt?: number }
        if (clean.type === 'node-status' && !(['queued', 'running', 'ok', 'failed'] as string[]).includes(clean.status)) {
          throw new Error(`run-host: driver emitted engine-owned status "${String(clean.status)}"`)
        }
        if (clean.type === 'node-log') invocationLogs.push(clean.line)
        if (clean.type === 'node-result') invocationResult = clean.score
        if (clean.type === 'node-status' && clean.status === 'failed') {
          attemptFailed = true
          if (!gated) sawFailure = true
        }
        if (emit(clean as DriverEvent) && clean.type === 'node-usage') {
          const nextCost = totalCostUsd + clean.costUsd
          if (!Number.isFinite(nextCost)) {
            throw new Error('run-host: cumulative usage is not finite')
          }
          totalCostUsd = nextCost
          totalTokens += clean.tokens
        }
      } catch (err) {
        driverFailed = true
        driverError = err instanceof Error ? err : new Error(String(err ?? 'driver failed the run'))
        abort.abort()
        if (!cancelled) settle('failed')
      }
    }

    let invocationError: Error | null = null
    try {
      await driver.runNode(emitCb, abort.signal, nodeId, attempt, inputs)
    } catch (err) {
      const normalized = err instanceof Error ? err : new Error(String(err ?? 'driver failed the run'))
      driverFailed = true
      driverError = normalized
      invocationError = normalized
    }
    invocationOpen = false
    return { logs: invocationLogs, result: invocationResult, attemptFailed, invocationError }
  }

  async function executeNode(nodeId: string): Promise<'completed' | 'blocked' | 'failed'> {
    const planNode = nodeById.get(nodeId)
    if (planNode && isReduceNode(planNode)) {
      completedPayloads.set(nodeId, concatReducePayload(nodeId))
      return 'completed'
    }
    const gate = gates.find((g) => g.at === nodeId)
    const workerId = gate ? critiqueWorkerId(nodeId) : undefined
    let attempt = 1
    for (;;) {
      const { logs, result: invocationResult, attemptFailed, invocationError } = await invokeAgent(
        nodeId,
        attempt,
        inputsForNode(nodeId),
      )

      if (cancelled || (driverFailed && invocationError)) {
        emit({ type: 'node-status', nodeId, status: 'failed' })
        sawFailure = true
        return 'failed'
      }
      if (cancelled || driverFailed) return 'failed'
      // an ungated node whose execution failed has NOT completed (P7 review r6)
      if (!gate) {
        if (attemptFailed) return 'failed'
        return completeAgent(nodeId, logs.join(''))
      }

      const score = invocationResult
      const hasVerdict = !attemptFailed && score !== null
      if (hasVerdict) {
        const passed = score >= gate.minScore
        emit({ type: 'gate-eval', nodeId, blocks: gate.blocks, score, threshold: gate.minScore, passed, attempt })
        if (passed) {
          return completeAgent(nodeId, logs.join(''))
        }
      }
      if (cancelled || driverFailed) return 'failed'
      if (attempt <= maxNodeRetries) {
        // Edged graphs: failed score revises the worker, then the checker loop continues.
        if (hasVerdict && workerId) {
          const critique: RunNodeInput = { from: nodeId, text: logs.join('') }
          const workerAttempt = (attemptByNode.get(workerId) ?? 1) + 1
          const workerOutcome = await invokeAgent(workerId, workerAttempt, [...inputsForNode(workerId), critique])
          if (cancelled || (driverFailed && workerOutcome.invocationError)) {
            emit({ type: 'node-status', nodeId: workerId, status: 'failed' })
            sawFailure = true
            return 'failed'
          }
          if (cancelled || driverFailed) return 'failed'
          if (workerOutcome.attemptFailed) return 'failed'
          if (completeAgent(workerId, workerOutcome.logs.join('')) === 'failed') return 'failed'
        }
        attempt++
        continue
      }
      if (!hasVerdict) {
        emit({
          type: 'gate-eval',
          nodeId,
          blocks: gate.blocks,
          score: 0,
          threshold: gate.minScore,
          passed: false,
          attempt,
          reason: attemptFailed ? 'node-failed' : 'no-verdict',
        })
      }
      emit({ type: 'node-status', nodeId: gate.blocks, status: 'skipped' })
      sawFailure = true
      return 'blocked'
    }
  }

  async function start(runOpts?: { fromNode?: string; completedNodes?: string[] }): Promise<void> {
    if (state !== 'idle') throw new Error('run-host: engine already started')
    const fromNode = runOpts?.fromNode
    if (fromNode !== undefined && !nodeIds.has(fromNode)) {
      throw new Error(`run-host: unknown replay node "${fromNode}"`)
    }
    const fromIndex = fromNode !== undefined ? (nodeIndex.get(fromNode) ?? -1) : -1
    const bypassed = gates.find(
      (g) => fromIndex > (nodeIndex.get(g.at) ?? 0) && fromIndex <= (nodeIndex.get(g.blocks) ?? 0),
    )
    if (bypassed) {
      throw new Error(`run-host: replay from "${fromNode}" would bypass the gate at "${bypassed.at}" — replay from the checker`)
    }
    // Replay trust (P7 review r7): a reused checkpoint must be engine-certified —
    // every node upstream of the replay target needs prior completion evidence.
    const completedNodes = new Set(runOpts?.completedNodes ?? [])
    if (fromNode !== undefined) {
      const fromIdx = nodeIndex.get(fromNode) ?? -1
      const uncertified = graph.nodes
        .filter((n) => (nodeIndex.get(n.id) ?? -1) < fromIdx)
        .filter((n) => !completedNodes.has(n.id))
        .map((n) => n.id)
      if (uncertified.length > 0) {
        throw new Error(`run-host: replay refused — no certified checkpoint for ${uncertified.join(', ')}`)
      }
    }
    state = 'running'
    emit({ type: 'run-started' })

    const settled = new Promise<'cancelled'>((resolve) => {
      resolveSettled = resolve
    })
    const runLoop = (async () => {
      try {
        const blocked = new Set<string>()
        const skipped = new Set<string>()
        const applyOutcome = (nodeId: string, outcome: 'completed' | 'blocked' | 'failed'): void => {
          if (outcome === 'blocked') {
            const gate = gates.find((g) => g.at === nodeId)
            if (gate) blocked.add(gate.blocks)
          } else if (outcome === 'completed') {
            emit({ type: 'node-complete', nodeId })
          }
        }
        function branchWhenMisses(nodeId: string): boolean {
          const incoming = (graph.edges ?? []).filter((e) => e.kind === 'branch' && e.target === nodeId)
          if (incoming.length === 0) return false
          return !incoming.some((e) => completedPayloads.get(e.source) === e.when)
        }
        // Edged graphs: ready-set fan-out. No-edge graphs and fromNode replay stay sequential.
        if ((graph.edges?.length ?? 0) > 0 && fromNode === undefined) {
          const predecessors = new Map<string, string[]>()
          for (const n of graph.nodes) predecessors.set(n.id, [])
          for (const edge of graph.edges ?? []) {
            if (!isReadyEdgeKind(edge.kind)) continue
            predecessors.get(edge.target)?.push(edge.source)
          }
          const scheduled = new Set<string>()
          for (;;) {
            if (cancelled || driverFailed) break
            const ready: string[] = []
            for (const node of graph.nodes) {
              if (scheduled.has(node.id) || blocked.has(node.id) || skipped.has(node.id)) continue
              // gates[].blocks stay unready until the checker completed (payload) or blocked (skip emitted).
              const heldBy = gates.find((g) => g.blocks === node.id)
              if (heldBy && !completedPayloads.has(heldBy.at)) continue
              const preds = predecessors.get(node.id) ?? []
              if (!preds.every((p) => completedPayloads.has(p))) continue
              if (branchWhenMisses(node.id)) {
                skipped.add(node.id)
                emit({ type: 'node-status', nodeId: node.id, status: 'skipped' })
                continue
              }
              ready.push(node.id)
            }
            if (ready.length === 0) break
            for (const id of ready) scheduled.add(id)
            const outcomes = await Promise.all(ready.map((id) => executeNode(id)))
            for (let i = 0; i < ready.length; i++) {
              applyOutcome(ready[i]!, outcomes[i]!)
            }
          }
        } else {
          let reached = fromNode === undefined
          for (const node of graph.nodes) {
            if (cancelled || driverFailed) break
            if (!reached) {
              if (node.id !== fromNode) {
                emit({ type: 'node-status', nodeId: node.id, status: 'reused' })
                continue
              }
              reached = true
            }
            if (blocked.has(node.id)) continue
            applyOutcome(node.id, await executeNode(node.id))
          }
        }
      } catch (err) {
        driverFailed = true
        driverError = err instanceof Error ? err : new Error(String(err ?? 'driver failed the run'))
      }
    })()

    await Promise.race([runLoop, settled])

    settle(cancelled ? 'cancelled' : driverFailed ? 'failed' : sawFailure ? 'failed' : 'ok')

    if (driverFailed && !cancelled) throw driverError
  }

  return {
    onEvent(handler) {
      onEvent = handler
    },
    start,
    emitExternal,
    ack(runIdScoped, seq) {
      if (runIdScoped !== runId) return
      const through = Math.min(seq, lastSeq)
      if (through <= ackedThrough) return
      for (const logSeq of unackedLogSeqs) {
        if (logSeq <= through) unackedLogSeqs.delete(logSeq)
      }
      unackedLogs = unackedLogSeqs.size
      ackedThrough = through
    },
    cancel() {
      if (state !== 'running') return
      cancelled = true
      abort.abort()
      setTimeout(() => settle('cancelled'), cancelGraceMs)
    },
    stats() {
      const status: RunEngineStats['status'] = state === 'settled'
        ? (settledStatus ?? 'ok')
        : state === 'running' && cancelled
          ? 'cancelled'
          : state
      return {
        lastSeq,
        ackedThrough,
        pending: lastSeq - ackedThrough,
        droppedLogs,
        unackedWindow: unackedLogs,
        delivered: lastSeq,
        status,
      }
    },
  }
}
