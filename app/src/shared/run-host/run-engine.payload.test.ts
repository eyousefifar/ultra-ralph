import { createRunEngine, type RunDriver } from './run-engine'
import type { DriverEventT } from '../contracts/run'
import type { GraphDefT } from '../contracts/graph'
import { RUN_ID, status, log } from './run-engine.harness'

function twoNodeGraph(): GraphDefT {
  const node = (id: string, label: string) => ({
    id,
    agent: 'zcode' as const,
    label,
    prompt: 'p',
    inputs: [],
    output: { id: `${id}-out`, kind: 'json' as const },
  })
  return { id: 'graph-payload', nodes: [node('node-a', 'A'), node('node-b', 'B')] }
}

async function recordInputs(upstreamLine: string) {
  const received = new Map<string, Array<{ from: string; text: string }>>()
  const driver: RunDriver = {
    async runNode(emit, _signal, nodeId, _attempt, inputs: Array<{ from: string; text: string }>) {
      received.set(nodeId, inputs)
      if (nodeId === 'node-a') {
        emit(log('node-a', upstreamLine) as unknown as DriverEventT)
      }
      emit(status(nodeId, 'ok') as unknown as DriverEventT)
    },
  }
  const engine = createRunEngine(twoNodeGraph(), driver, { runId: RUN_ID, now: () => 1725300000000 })
  await engine.start()
  return received
}

describe('run engine — payload routing (M2)', () => {
  it('delivers node-a UNIQUE_UPSTREAM_OMEGA logs to node-b as inputs; node-a receives []', async () => {
    const received = await recordInputs('UNIQUE_UPSTREAM_OMEGA')
    expect(received.get('node-a')).toEqual([])
    expect(received.get('node-b')).toEqual([{ from: 'node-a', text: 'UNIQUE_UPSTREAM_OMEGA' }])
  })

  it('changing node-a log to UNIQUE_UPSTREAM_ZETA changes node-b inputs and drops OMEGA', async () => {
    const received = await recordInputs('UNIQUE_UPSTREAM_ZETA')
    expect(received.get('node-a')).toEqual([])
    const downstream = received.get('node-b')
    expect(downstream).toEqual([{ from: 'node-a', text: 'UNIQUE_UPSTREAM_ZETA' }])
    expect(JSON.stringify(downstream)).not.toContain('UNIQUE_UPSTREAM_OMEGA')
  })
})

type PlanEdge = {
  id: string
  source: string
  target: string
  kind: 'data' | 'check' | 'field-map'
  fieldMap?: Record<string, string>
}

function threeNodeGraph(edges: PlanEdge[]): GraphDefT {
  const node = (id: string, label: string) => ({
    id,
    agent: 'zcode' as const,
    label,
    prompt: 'p',
    inputs: [],
    output: { id: `${id}-out`, kind: 'json' as const },
  })
  return {
    id: 'graph-payload-edges',
    nodes: [node('node-a', 'A'), node('node-b', 'B'), node('node-c', 'C')],
    edges,
  } as GraphDefT
}

async function recordGraphInputs(
  graph: GraphDefT,
  logs: Record<string, string>,
): Promise<Map<string, Array<{ from: string; text: string }>>> {
  const received = new Map<string, Array<{ from: string; text: string }>>()
  const driver: RunDriver = {
    async runNode(emit, _signal, nodeId, _attempt, inputs) {
      received.set(nodeId, inputs ?? [])
      const line = logs[nodeId]
      if (line !== undefined) {
        emit(log(nodeId, line) as unknown as DriverEventT)
      }
      emit(status(nodeId, 'ok') as unknown as DriverEventT)
    },
  }
  const engine = createRunEngine(graph, driver, { runId: RUN_ID, now: () => 1725300000000 })
  await engine.start()
  return received
}

describe('run engine — edge routing (M2)', () => {
  it('does not leak UNIQUE_UNRELATED_BETA from a sibling when only a data edge exists', async () => {
    const received = await recordGraphInputs(
      threeNodeGraph([{ id: 'e-ac', source: 'node-a', target: 'node-c', kind: 'data' }]),
      { 'node-a': 'UNIQUE_UPSTREAM_OMEGA', 'node-b': 'UNIQUE_UNRELATED_BETA' },
    )
    expect(received.get('node-a')).toEqual([])
    expect(Array.isArray(received.get('node-c'))).toBe(true)
    expect(received.get('node-c')).toEqual([{ from: 'node-a', text: 'UNIQUE_UPSTREAM_OMEGA' }])
    expect(JSON.stringify(received.get('node-c'))).not.toContain('UNIQUE_UNRELATED_BETA')
  })

  it('projects a field-map edge onto title and drops UNIQUE_SECRET_ZETA', async () => {
    const received = await recordGraphInputs(
      threeNodeGraph([
        {
          id: 'e-fm',
          source: 'node-a',
          target: 'node-c',
          kind: 'field-map',
          fieldMap: { title: 'headline' },
        },
      ]),
      { 'node-a': '{"headline":"UNIQUE_TITLE_OMEGA","secret":"UNIQUE_SECRET_ZETA"}' },
    )
    const downstream = received.get('node-c')
    expect(downstream).toHaveLength(1)
    expect(downstream![0]!.from).toBe('node-a')
    expect(JSON.parse(downstream![0]!.text)).toEqual({ title: 'UNIQUE_TITLE_OMEGA' })
    expect(downstream![0]!.text).not.toContain('UNIQUE_SECRET_ZETA')
    expect(downstream![0]!.text).not.toContain('headline')
    expect(JSON.stringify(downstream)).not.toContain('UNIQUE_SECRET_ZETA')
  })

  it('emits {} on a field-map edge when upstream text is not JSON', async () => {
    const received = await recordGraphInputs(
      threeNodeGraph([
        {
          id: 'e-fm',
          source: 'node-a',
          target: 'node-c',
          kind: 'field-map',
          fieldMap: { title: 'headline' },
        },
      ]),
      { 'node-a': 'UNIQUE_NOT_JSON' },
    )
    const downstream = received.get('node-c')
    expect(downstream).toEqual([{ from: 'node-a', text: '{}' }])
    expect(JSON.stringify(downstream)).not.toContain('UNIQUE_NOT_JSON')
  })
})

