import { createRunEngine, type RunDriver } from './run-engine'
import type { DriverEventT, RunEventT } from '../contracts/run'
import type { GraphDefT } from '../contracts/graph'
import { RUN_ID, status, log } from './run-engine.harness'

function agent(id: string) {
  return {
    id,
    agent: 'zcode' as const,
    label: id,
    prompt: 'p',
    inputs: [],
    output: { id: `${id}-out`, kind: 'json' as const },
  }
}

function branchGraph(): GraphDefT {
  return {
    id: 'graph-branch',
    nodes: [agent('node-source'), agent('node-left'), agent('node-right')],
    edges: [
      { id: 'e-left', source: 'node-source', target: 'node-left', kind: 'branch', when: 'UNIQUE_ARM_LEFT' },
      { id: 'e-right', source: 'node-source', target: 'node-right', kind: 'branch', when: 'UNIQUE_ARM_RIGHT' },
    ],
  } as GraphDefT
}

async function runBranch(sourceLine: string) {
  const runNodeIds: string[] = []
  const received = new Map<string, Array<{ from: string; text: string }>>()
  const delivered: RunEventT[] = []
  const driver: RunDriver = {
    async runNode(emit, _signal, nodeId, _attempt, inputs) {
      runNodeIds.push(nodeId)
      received.set(nodeId, inputs ?? [])
      if (nodeId === 'node-source') {
        emit(log('node-source', sourceLine) as unknown as DriverEventT)
      }
      emit(status(nodeId, 'ok') as unknown as DriverEventT)
    },
  }
  const engine = createRunEngine(branchGraph(), driver, { runId: RUN_ID, now: () => 1725300000000 })
  engine.onEvent((event) => delivered.push(event))
  await engine.start()
  return { runNodeIds, received, delivered }
}

describe('run engine — host-validated branch selection (M2)', () => {
  it('runs only node-left when the source payload is UNIQUE_ARM_LEFT', async () => {
    const { runNodeIds, received, delivered } = await runBranch('UNIQUE_ARM_LEFT')
    expect(runNodeIds).toContain('node-source')
    expect(runNodeIds).toContain('node-left')
    expect(runNodeIds).not.toContain('node-right')
    expect(received.get('node-left')).toEqual([{ from: 'node-source', text: 'UNIQUE_ARM_LEFT' }])
    expect(JSON.stringify(received.get('node-left'))).toContain('UNIQUE_ARM_LEFT')
    expect(JSON.stringify(received.get('node-left'))).not.toContain('UNIQUE_ARM_RIGHT')
    expect(delivered).toContainEqual(expect.objectContaining({ type: 'node-status', nodeId: 'node-right', status: 'skipped' }))
    expect(delivered.some((e) => e.type === 'node-complete' && 'nodeId' in e && e.nodeId === 'node-left')).toBe(true)
    expect(delivered.some((e) => e.type === 'node-complete' && 'nodeId' in e && e.nodeId === 'node-right')).toBe(false)
  })

  it('runs only node-right when the source payload is UNIQUE_ARM_RIGHT', async () => {
    const { runNodeIds, received, delivered } = await runBranch('UNIQUE_ARM_RIGHT')
    expect(runNodeIds).toContain('node-source')
    expect(runNodeIds).toContain('node-right')
    expect(runNodeIds).not.toContain('node-left')
    expect(received.get('node-right')).toEqual([{ from: 'node-source', text: 'UNIQUE_ARM_RIGHT' }])
    expect(JSON.stringify(received.get('node-right'))).toContain('UNIQUE_ARM_RIGHT')
    expect(JSON.stringify(received.get('node-right'))).not.toContain('UNIQUE_ARM_LEFT')
    expect(received.has('node-left')).toBe(false)
    expect(delivered).toContainEqual(expect.objectContaining({ type: 'node-status', nodeId: 'node-left', status: 'skipped' }))
    expect(delivered.some((e) => e.type === 'node-complete' && 'nodeId' in e && e.nodeId === 'node-right')).toBe(true)
    expect(delivered.some((e) => e.type === 'node-complete' && 'nodeId' in e && e.nodeId === 'node-left')).toBe(false)
  })

  it('skips every branch target when no when matches the source payload', async () => {
    const { runNodeIds, delivered } = await runBranch('UNIQUE_ARM_NEITHER')
    expect(runNodeIds).toEqual(['node-source'])
    expect(runNodeIds).not.toContain('node-left')
    expect(runNodeIds).not.toContain('node-right')
    expect(delivered).toContainEqual(expect.objectContaining({ type: 'node-status', nodeId: 'node-left', status: 'skipped' }))
    expect(delivered).toContainEqual(expect.objectContaining({ type: 'node-status', nodeId: 'node-right', status: 'skipped' }))
    expect(delivered.some((e) => e.type === 'node-complete' && 'nodeId' in e && e.nodeId === 'node-left')).toBe(false)
    expect(delivered.some((e) => e.type === 'node-complete' && 'nodeId' in e && e.nodeId === 'node-right')).toBe(false)
  })
})
