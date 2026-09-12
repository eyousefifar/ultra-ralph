import { createRunEngine, type RunDriver } from './run-engine'
import type { DriverEventT } from '../contracts/run'
import type { GraphDefT } from '../contracts/graph'
import { RUN_ID, status, log } from './run-engine.harness'

function node(id: string, label: string) {
  return {
    id,
    agent: 'zcode' as const,
    label,
    prompt: 'p',
    inputs: [],
    output: { id: `${id}-out`, kind: 'json' as const },
  }
}

function diamondGraph(): GraphDefT {
  return {
    id: 'graph-fanout',
    nodes: [node('node-a', 'A'), node('node-b', 'B'), node('node-c', 'C')],
    edges: [
      { id: 'e-ac', source: 'node-a', target: 'node-c', kind: 'data' },
      { id: 'e-bc', source: 'node-b', target: 'node-c', kind: 'data' },
    ],
  }
}

describe('run engine — overlapping fan-out + payload join (M2)', () => {
  it('starts independent predecessors together and joins both UNIQUE payloads', { timeout: 2000 }, async () => {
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
    const received = new Map<string, Array<{ from: string; text: string }>>()

    const driver: RunDriver = {
      async runNode(emit, _signal, nodeId, _attempt, inputs) {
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
        expect(aFinished).toBe(true)
        expect(bFinished).toBe(true)
        emit(status('node-c', 'ok') as unknown as DriverEventT)
      },
    }

    const engine = createRunEngine(diamondGraph(), driver, { runId: RUN_ID, now: () => 1725300000000 })
    await engine.start()

    expect(received.get('node-a')).toEqual([])
    expect(received.get('node-b')).toEqual([])
    const join = received.get('node-c')
    expect(join).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: 'node-a', text: expect.stringContaining('UNIQUE_UPSTREAM_OMEGA') }),
        expect.objectContaining({ from: 'node-b', text: expect.stringContaining('UNIQUE_FANOUT_ZETA') }),
      ]),
    )
    expect(join).toHaveLength(2)
    expect(JSON.stringify(join)).toContain('UNIQUE_UPSTREAM_OMEGA')
    expect(JSON.stringify(join)).toContain('UNIQUE_FANOUT_ZETA')
  })
})
