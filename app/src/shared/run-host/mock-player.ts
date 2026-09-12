import { Value } from '@sinclair/typebox/value'
import { Type, type Static } from '@sinclair/typebox'
import { GraphDef } from '../contracts/graph'
import { DriverNodeStatusEvent, DriverNodeLogEvent, DriverNodeUsageEvent, DriverNodeResultEvent } from '../contracts/run'
import type { RunDriver } from './run-engine'

/** Refine-loop attempts (inv.row6): steps tagged with an attempt play only on that
 *  attempt; untagged steps replay on every attempt of their node. Each member is
 *  DERIVED from the shared driver-event schemas in contracts/run.ts — usage
 *  bounds, statuses and attempt semantics are defined in exactly one place. */
/** Attempt tags are FIXTURE metadata (the engine stamps the emitted stream). */
const MockMeta = Type.Object({
  afterMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 2000 })),
  attempt: Type.Optional(Type.Integer({ minimum: 1, maximum: 9 })),
})

const MockStep = Type.Union([
  Type.Composite([DriverNodeStatusEvent, MockMeta]),
  Type.Composite([DriverNodeLogEvent, MockMeta]),
  Type.Composite([DriverNodeUsageEvent, MockMeta]),
  Type.Composite([DriverNodeResultEvent, MockMeta]),
])

type MockStepT = Static<typeof MockStep>

export const MockScript = Type.Object({
  graph: GraphDef,
  steps: Type.Array(MockStep, { maxItems: 500 }),
})

export interface MockScriptT {
  graph: import('../contracts/graph').GraphDefT
  steps: MockStepT[]
}

/**
 * Parses and validates a mock script. Every step must reference a node in the
 * script's graph — a fixture referencing a ghost node is an authoring error.
 */
export function loadMockScript(raw: string): MockScriptT {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw new Error(`mock-player: fixture is not valid JSON: ${String(err)}`)
  }
  if (!Value.Check(MockScript, parsed)) {
    throw new Error('mock-player: fixture violates the mock-script contract')
  }
  const script = parsed as MockScriptT
  const nodeIds = new Set(script.graph.nodes.map((n) => n.id))
  for (const step of script.steps) {
    if (!nodeIds.has(step.nodeId)) {
      throw new Error(`mock-player: fixture step references unknown node "${step.nodeId}"`)
    }
  }
  return script
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted || ms <= 0) {
      resolve()
      return
    }
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
  })

export function createMockDriver(script: MockScriptT): RunDriver {
  // Group the flat step list into per-node segments once at load time.
  const segments = new Map<string, MockStepT[]>()
  for (const step of script.steps) {
    const list = segments.get(step.nodeId) ?? []
    list.push(step)
    segments.set(step.nodeId, list)
  }
  return {
    async runNode(emit, signal, nodeId, attempt) {
      for (const step of segments.get(nodeId) ?? []) {
        // Untagged steps replay on every attempt (the node's base segment);
        // steps tagged with an attempt play only on that attempt.
        const tagged = (step as { attempt?: number }).attempt
        if (tagged !== undefined && tagged !== attempt) continue
        if (signal.aborted) return
        await sleep(step.afterMs ?? 0, signal)
        if (signal.aborted) return
        const { afterMs: _afterMs, attempt: _attempt, ...payload } = step
        emit(payload)
      }
    },
  }
}
