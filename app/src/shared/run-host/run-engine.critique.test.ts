import { createRunEngine, type RunDriver, type RunNodeInput } from './run-engine'
import type { DriverEventT, RunEventT } from '../contracts/run'
import type { GraphDefT } from '../contracts/graph'
import { RUN_ID, status, log, result } from './run-engine.harness'

function critiqueGraph(): GraphDefT {
  const node = (id: string, label: string) => ({
    id,
    agent: 'zcode' as const,
    label,
    prompt: 'p',
    inputs: [],
    output: { id: `${id}-out`, kind: 'json' as const },
  })
  return {
    id: 'graph-critique',
    nodes: [node('node-w', 'Worker'), node('node-k', 'Checker'), node('node-p', 'Publish')],
    edges: [{ id: 'e-wk', source: 'node-w', target: 'node-k', kind: 'check' }],
    gates: [{ at: 'node-k', blocks: 'node-p', minScore: 8 }],
  }
}

type Invocation = { nodeId: string; attempt: number; inputs: RunNodeInput[] }

describe('run engine — checker critique to worker revision (M2)', () => {
  it('re-invokes the worker with checker critique and releases publish after a passing revision', async () => {
    const invocations: Invocation[] = []
    const delivered: RunEventT[] = []
    let workerRuns = 0
    let checkerRuns = 0

    const driver: RunDriver = {
      async runNode(emit, _signal, nodeId, attempt, inputs) {
        invocations.push({ nodeId, attempt, inputs: [...(inputs ?? [])] })
        if (nodeId === 'node-w') {
          workerRuns += 1
          if (workerRuns === 1) {
            emit(log('node-w', 'UNIQUE_DRAFT_ALPHA') as unknown as DriverEventT)
            emit(status('node-w', 'ok') as unknown as DriverEventT)
            return
          }
          emit(log('node-w', 'UNIQUE_REVISED_ZETA') as unknown as DriverEventT)
          emit(status('node-w', 'ok') as unknown as DriverEventT)
          return
        }
        if (nodeId === 'node-k') {
          checkerRuns += 1
          if (checkerRuns === 1) {
            emit(log('node-k', 'UNIQUE_CRITIQUE_OMEGA') as unknown as DriverEventT)
            emit(result('node-k', 6) as unknown as DriverEventT)
            emit(status('node-k', 'ok') as unknown as DriverEventT)
            return
          }
          emit(result('node-k', 9) as unknown as DriverEventT)
          emit(status('node-k', 'ok') as unknown as DriverEventT)
          return
        }
        emit(status('node-p', 'ok') as unknown as DriverEventT)
      },
    }

    const engine = createRunEngine(critiqueGraph(), driver, { runId: RUN_ID, now: () => 1725300000000 })
    engine.onEvent((event) => delivered.push(event))
    await engine.start()

    const ids = invocations.map((invocation) => invocation.nodeId)
    expect(ids.filter((id) => id === 'node-w')).toHaveLength(2)
    expect(ids.filter((id) => id === 'node-k')).toHaveLength(2)

    const secondWorker = invocations.filter((invocation) => invocation.nodeId === 'node-w')[1]
    expect(secondWorker).toBeDefined()
    expect(secondWorker!.inputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: 'node-k', text: expect.stringContaining('UNIQUE_CRITIQUE_OMEGA') }),
      ]),
    )

    const secondChecker = invocations.filter((invocation) => invocation.nodeId === 'node-k')[1]
    expect(secondChecker).toBeDefined()
    expect(JSON.stringify(secondChecker!.inputs)).toContain('UNIQUE_REVISED_ZETA')

    expect(ids).toContain('node-p')
    expect(ids.indexOf('node-p')).toBeGreaterThan(ids.lastIndexOf('node-k'))
    expect(delivered.some((event) => event.type === 'node-status' && 'nodeId' in event && event.nodeId === 'node-p' && event.status === 'ok')).toBe(true)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'ok' })
  })

  it('exhausts revision cycles by re-invoking the worker, skips publish, and fails the run', async () => {
    const invocations: Invocation[] = []
    const delivered: RunEventT[] = []
    let checkerRuns = 0

    const driver: RunDriver = {
      async runNode(emit, _signal, nodeId, attempt, inputs) {
        invocations.push({ nodeId, attempt, inputs: [...(inputs ?? [])] })
        if (nodeId === 'node-w') {
          const revised = invocations.filter((invocation) => invocation.nodeId === 'node-w').length > 1
          emit(log('node-w', revised ? 'UNIQUE_REVISED_ZETA' : 'UNIQUE_DRAFT_ALPHA') as unknown as DriverEventT)
          emit(status('node-w', 'ok') as unknown as DriverEventT)
          return
        }
        if (nodeId === 'node-k') {
          checkerRuns += 1
          if (checkerRuns === 1) {
            emit(log('node-k', 'UNIQUE_CRITIQUE_OMEGA') as unknown as DriverEventT)
          }
          emit(result('node-k', 6) as unknown as DriverEventT)
          emit(status('node-k', 'ok') as unknown as DriverEventT)
          return
        }
        throw new Error('publish must not run after exhausted critique revisions')
      },
    }

    const engine = createRunEngine(critiqueGraph(), driver, { runId: RUN_ID, now: () => 1725300000000 })
    engine.onEvent((event) => delivered.push(event))
    await engine.start()

    const ids = invocations.map((invocation) => invocation.nodeId)
    expect(ids.filter((id) => id === 'node-k')).toHaveLength(3)
    expect(ids.filter((id) => id === 'node-w').length).toBeGreaterThan(1)
    expect(ids).not.toContain('node-p')
    expect(delivered).toContainEqual(expect.objectContaining({ type: 'node-status', nodeId: 'node-p', status: 'skipped' }))
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
    expect(engine.stats().status).toBe('failed')
  })
})
