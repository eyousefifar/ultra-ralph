import { createRunEngine, type RunDriver } from './run-engine'
import type { DriverEventT, RunEventT } from '../contracts/run'
import type { GraphDefT } from '../contracts/graph'
import { RUN_ID, status, log } from './run-engine.harness'

type PortSchema = {
  type: 'object'
  properties?: Record<string, { type: 'string' | 'number' | 'boolean' }>
  required?: string[]
  additionalProperties?: boolean
}

function schemaGraph(output: {
  id: string
  kind: 'json' | 'text'
  required?: string[]
  schema?: PortSchema
}): GraphDefT {
  return {
    id: 'graph-schema',
    nodes: [
      {
        id: 'node-a',
        agent: 'zcode' as const,
        label: 'A',
        prompt: 'p',
        inputs: [],
        output,
      },
      {
        id: 'node-b',
        agent: 'zcode' as const,
        label: 'B',
        prompt: 'p',
        inputs: [],
        output: { id: 'node-b-out', kind: 'json' as const },
      },
    ],
    edges: [{ id: 'e-ab', source: 'node-a', target: 'node-b', kind: 'data' as const }],
  } as GraphDefT
}

async function runSchema(output: {
  id: string
  kind: 'json' | 'text'
  required?: string[]
  schema?: PortSchema
}, upstreamLine: string) {
  const runNodeIds: string[] = []
  const received = new Map<string, Array<{ from: string; text: string }>>()
  const delivered: RunEventT[] = []
  const driver: RunDriver = {
    async runNode(emit, _signal, nodeId, _attempt, inputs) {
      runNodeIds.push(nodeId)
      received.set(nodeId, inputs ?? [])
      if (nodeId === 'node-a') {
        emit(log('node-a', upstreamLine) as unknown as DriverEventT)
      }
      emit(status(nodeId, 'ok') as unknown as DriverEventT)
    },
  }
  const engine = createRunEngine(schemaGraph(output), driver, { runId: RUN_ID, now: () => 1725300000000 })
  engine.onEvent((event) => delivered.push(event))
  await engine.start()
  return { runNodeIds, received, delivered, engine }
}

const jsonRequired = { id: 'node-a-out', kind: 'json' as const, required: ['UNIQUE_REQUIRED_KEY'] }

describe('run engine — JSON required-key blocking (M2)', () => {
  it('fails a json+required node whose payload is UNIQUE_NOT_JSON and does not run downstream', async () => {
    const { runNodeIds, received, delivered } = await runSchema(jsonRequired, 'UNIQUE_NOT_JSON')
    expect(runNodeIds).toContain('node-a')
    expect(runNodeIds).not.toContain('node-b')
    expect(received.has('node-b')).toBe(false)
    expect(delivered).toContainEqual(expect.objectContaining({ type: 'node-status', nodeId: 'node-a', status: 'failed' }))
    expect(delivered.some((e) => e.type === 'node-complete' && 'nodeId' in e && e.nodeId === 'node-a')).toBe(false)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
    expect(JSON.stringify(received.get('node-b') ?? [])).not.toContain('UNIQUE_ARTIFACT_OMEGA')
  })

  it('fails a json+required node missing UNIQUE_REQUIRED_KEY and does not run downstream', async () => {
    const { runNodeIds, received, delivered } = await runSchema(jsonRequired, '{"other":"UNIQUE_ARTIFACT_OMEGA"}')
    expect(runNodeIds).toContain('node-a')
    expect(runNodeIds).not.toContain('node-b')
    expect(received.has('node-b')).toBe(false)
    expect(delivered).toContainEqual(expect.objectContaining({ type: 'node-status', nodeId: 'node-a', status: 'failed' }))
    expect(delivered.some((e) => e.type === 'node-complete' && 'nodeId' in e && e.nodeId === 'node-a')).toBe(false)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
    expect(JSON.stringify(received.get('node-b') ?? [])).not.toContain('UNIQUE_ARTIFACT_OMEGA')
  })

  it('delivers UNIQUE_ARTIFACT_OMEGA downstream when JSON includes UNIQUE_REQUIRED_KEY', async () => {
    const { runNodeIds, received, delivered } = await runSchema(
      jsonRequired,
      '{"UNIQUE_REQUIRED_KEY":"UNIQUE_ARTIFACT_OMEGA"}',
    )
    expect(runNodeIds).toContain('node-a')
    expect(runNodeIds).toContain('node-b')
    expect(received.get('node-b')).toEqual([
      { from: 'node-a', text: '{"UNIQUE_REQUIRED_KEY":"UNIQUE_ARTIFACT_OMEGA"}' },
    ])
    expect(JSON.stringify(received.get('node-b'))).toContain('UNIQUE_ARTIFACT_OMEGA')
    expect(delivered.some((e) => e.type === 'node-complete' && 'nodeId' in e && e.nodeId === 'node-a')).toBe(true)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'ok' })
  })

  it('does not schema-check a text port or a json port that omits required', async () => {
    const omitted = await runSchema({ id: 'node-a-out', kind: 'json' }, 'UNIQUE_UPSTREAM_OMEGA')
    expect(omitted.runNodeIds).toContain('node-b')
    expect(omitted.received.get('node-b')).toEqual([{ from: 'node-a', text: 'UNIQUE_UPSTREAM_OMEGA' }])
    expect(omitted.delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'ok' })

    const textKind = await runSchema(
      { id: 'node-a-out', kind: 'text', required: ['UNIQUE_REQUIRED_KEY'] },
      'UNIQUE_NOT_JSON',
    )
    expect(textKind.runNodeIds).toContain('node-b')
    expect(textKind.received.get('node-b')).toEqual([{ from: 'node-a', text: 'UNIQUE_NOT_JSON' }])
    expect(textKind.delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'ok' })
  })
})

const jsonTitleSchema = {
  id: 'node-a-out',
  kind: 'json' as const,
  schema: {
    type: 'object' as const,
    properties: { title: { type: 'string' as const } },
    required: ['title'],
    additionalProperties: false,
  },
}

describe('run engine — JSON Schema type / additionalProperties (M2)', () => {
  it('fails a json+schema node whose title is number 7 and does not run downstream', async () => {
    const { runNodeIds, received, delivered } = await runSchema(jsonTitleSchema, '{"title":7}')
    expect(runNodeIds).toContain('node-a')
    expect(runNodeIds).not.toContain('node-b')
    expect(received.has('node-b')).toBe(false)
    expect(delivered).toContainEqual(expect.objectContaining({ type: 'node-status', nodeId: 'node-a', status: 'failed' }))
    expect(delivered.some((e) => e.type === 'node-complete' && 'nodeId' in e && e.nodeId === 'node-a')).toBe(false)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
    expect(JSON.stringify(received.get('node-b') ?? [])).not.toContain('UNIQUE_SCHEMA_TITLE')
  })

  it('fails a json+schema node with extra UNIQUE_EXTRA_ZETA when additionalProperties is false', async () => {
    const { runNodeIds, received, delivered } = await runSchema(
      jsonTitleSchema,
      '{"title":"UNIQUE_SCHEMA_TITLE","UNIQUE_EXTRA_ZETA":true}',
    )
    expect(runNodeIds).toContain('node-a')
    expect(runNodeIds).not.toContain('node-b')
    expect(received.has('node-b')).toBe(false)
    expect(delivered).toContainEqual(expect.objectContaining({ type: 'node-status', nodeId: 'node-a', status: 'failed' }))
    expect(delivered.some((e) => e.type === 'node-complete' && 'nodeId' in e && e.nodeId === 'node-a')).toBe(false)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
    expect(JSON.stringify(received.get('node-b') ?? [])).not.toContain('UNIQUE_EXTRA_ZETA')
    expect(JSON.stringify(received.get('node-b') ?? [])).not.toContain('UNIQUE_SCHEMA_TITLE')
  })

  it('delivers UNIQUE_SCHEMA_TITLE downstream when JSON matches the schema', async () => {
    const { runNodeIds, received, delivered } = await runSchema(
      jsonTitleSchema,
      '{"title":"UNIQUE_SCHEMA_TITLE"}',
    )
    expect(runNodeIds).toContain('node-a')
    expect(runNodeIds).toContain('node-b')
    expect(received.get('node-b')).toEqual([
      { from: 'node-a', text: '{"title":"UNIQUE_SCHEMA_TITLE"}' },
    ])
    expect(JSON.stringify(received.get('node-b'))).toContain('UNIQUE_SCHEMA_TITLE')
    expect(delivered.some((e) => e.type === 'node-complete' && 'nodeId' in e && e.nodeId === 'node-a')).toBe(true)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'ok' })
  })
})
