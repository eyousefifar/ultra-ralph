import { createRunEngine, type RunDriver } from './run-engine'
import type { DriverEventT, RunEventT } from '../contracts/run'
import type { GraphDefT } from '../contracts/graph'
import { RUN_ID, status, log } from './run-engine.harness'

function agent(id: string, label: string) {
  return {
    id,
    agent: 'zcode' as const,
    label,
    prompt: 'p',
    inputs: [],
    output: { id: `${id}-out`, kind: 'json' as const },
  }
}

function reduceGraph(): GraphDefT {
  return {
    id: 'graph-reduce',
    nodes: [
      agent('node-a', 'A'),
      agent('node-b', 'B'),
      {
        id: 'node-r',
        kind: 'reduce',
        label: 'Join',
        inputs: [
          { id: 'rin-a', kind: 'json' },
          { id: 'rin-b', kind: 'json' },
        ],
        output: { id: 'rout', kind: 'json' },
      },
      agent('node-d', 'D'),
    ],
    edges: [
      { id: 'e-ar', source: 'node-a', target: 'node-r', kind: 'fan-in' },
      { id: 'e-br', source: 'node-b', target: 'node-r', kind: 'fan-in' },
      { id: 'e-rd', source: 'node-r', target: 'node-d', kind: 'data' },
    ],
  } as GraphDefT
}

describe('run engine — fan-in reduce concat merge (M2)', () => {
  it('overlaps independent workers, host-merges, and delivers one reduce payload', { timeout: 2000 }, async () => {
    let releaseA!: () => void
    let releaseB!: () => void
    const aStarted = new Promise<void>((resolve) => {
      releaseA = resolve
    })
    const bStarted = new Promise<void>((resolve) => {
      releaseB = resolve
    })
    let aFinished = false
    let bFinished = false
    const runNodeIds: string[] = []
    const received = new Map<string, Array<{ from: string; text: string }>>()
    const delivered: RunEventT[] = []

    const driver: RunDriver = {
      async runNode(emit, _signal, nodeId, _attempt, inputs) {
        runNodeIds.push(nodeId)
        received.set(nodeId, inputs ?? [])
        if (nodeId === 'node-a') {
          releaseA()
          await bStarted
          emit(log('node-a', 'UNIQUE_UPSTREAM_OMEGA') as unknown as DriverEventT)
          emit(status('node-a', 'ok') as unknown as DriverEventT)
          aFinished = true
          return
        }
        if (nodeId === 'node-b') {
          releaseB()
          await aStarted
          emit(log('node-b', 'UNIQUE_FANOUT_ZETA') as unknown as DriverEventT)
          emit(status('node-b', 'ok') as unknown as DriverEventT)
          bFinished = true
          return
        }
        expect(nodeId).toBe('node-d')
        expect(aFinished).toBe(true)
        expect(bFinished).toBe(true)
        emit(status('node-d', 'ok') as unknown as DriverEventT)
      },
    }

    const engine = createRunEngine(reduceGraph(), driver, { runId: RUN_ID, now: () => 1725300000000 })
    engine.onEvent((event) => delivered.push(event))
    await engine.start()

    expect(runNodeIds).toEqual(['node-a', 'node-b', 'node-d'])
    expect(runNodeIds).not.toContain('node-r')
    expect(received.has('node-r')).toBe(false)

    const down = received.get('node-d')
    expect(down).toHaveLength(1)
    expect(down![0]!.from).toBe('node-r')
    expect(down![0]!.text).toContain('UNIQUE_UPSTREAM_OMEGA')
    expect(down![0]!.text).toContain('UNIQUE_FANOUT_ZETA')
    expect(down!.some((input) => input.from === 'node-a')).toBe(false)
    expect(down!.some((input) => input.from === 'node-b')).toBe(false)
    expect(delivered.some((e) => e.type === 'node-complete' && e.nodeId === 'node-r')).toBe(true)
  })
})
