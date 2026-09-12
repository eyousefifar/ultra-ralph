import { createRunEngine, type RunDriver } from './run-engine'
import type { RunEventT } from '../contracts/run'
import type { GraphDefT } from '../contracts/graph'

export const RUN_ID = 'run-fixed'

export type Step = Record<string, unknown>
export type Segment = Record<string, Step[]>

/**
 * Test driver: executes per-node segments. A segment key is `nodeId` for the
 * initial attempt and `nodeId@2` / `nodeId@3` for refine-loop retries; missing
 * attempt-specific segments fall back to the base segment.
 */
export function nodeDriver(segments: Segment): RunDriver {
  return {
    async runNode(emit, signal, nodeId, attempt) {
      const steps = segments[attempt > 1 ? `${nodeId}@${attempt}` : nodeId] ?? segments[nodeId] ?? []
      for (const step of steps) {
        if (signal.aborted) return
        emit(step as unknown as Parameters<Parameters<RunDriver['runNode']>[0]>[0])
      }
    },
  }
}

export function baseGraph(extra: Partial<GraphDefT> = {}): GraphDefT {
  const node = (id: string) => ({
    id,
    agent: 'zcode' as const,
    label: id,
    prompt: 'p',
    inputs: [],
    output: { id: `${id}-out`, kind: 'json' as const },
  })
  return {
    id: 'graph-content',
    nodes: [node('node-a'), node('node-b'), node('node-c')],
    ...extra,
  }
}

export function makeEngine(segments: Segment, graph: GraphDefT = baseGraph(), options = {}) {
  const delivered: RunEventT[] = []
  const engine = createRunEngine(graph, nodeDriver(segments), { runId: RUN_ID, now: () => 1725300000000, ...options })
  engine.onEvent((event: RunEventT) => delivered.push(event))
  return { engine, delivered }
}

export const status = (nodeId: string, s: string): Step => ({ type: 'node-status', nodeId, status: s })
export const log = (nodeId: string, line: string): Step => ({ type: 'node-log', nodeId, level: 'info', line })
export const usage = (nodeId: string, tokens: number, costUsd: number): Step => ({ type: 'node-usage', nodeId, tokens, costUsd })
export const result = (nodeId: string, score: number): Step => ({ type: 'node-result', nodeId, score })

