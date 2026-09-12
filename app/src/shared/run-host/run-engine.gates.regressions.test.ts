import { createRunEngine, type RunDriver } from './run-engine'
import type { DriverEventT, RunEventT } from '../contracts/run'
import type { GraphDefT } from '../contracts/graph'
import { RUN_ID, nodeDriver, baseGraph, makeEngine, status, usage, result, type Step } from './run-engine.harness'

describe('run engine — P5 review r2 regressions', () => {
  const gated = baseGraph({ gates: [{ at: 'node-b', blocks: 'node-c', minScore: 8 }] })

  it('a late emission from a completed segment cannot forge another node’s verdict', async () => {
    let stale: ((event: DriverEventT) => void) | null = null
    const driver: RunDriver = {
      async runNode(emit, _signal, nodeId) {
        if (nodeId === 'node-a') {
          emit(status('node-a', 'ok') as unknown as DriverEventT)
          stale = emit // the segment's callback outlives its invocation
          return
        }
        if (nodeId === 'node-b') {
          // replay the stale callback mid-run of node-b, forging a passing score
          stale?.({ type: 'node-result', nodeId: 'node-b', score: 9 })
          emit(status('node-b', 'running') as unknown as DriverEventT)
          emit(result('node-b', 6) as unknown as DriverEventT)
          emit(status('node-b', 'ok') as unknown as DriverEventT)
        }
      },
    }
    const delivered: RunEventT[] = []
    const engine = createRunEngine(gated, driver, { runId: RUN_ID, now: () => 1725300000000 })
    engine.onEvent((e: RunEventT) => delivered.push(e))
    await expect(engine.start()).rejects.toThrow(/completed/)
    // the forged 9 never released Publish
    expect(delivered.some((e) => e.type === 'node-status' && 'nodeId' in e && e.nodeId === 'node-c' && e.status === 'ok')).toBe(false)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
  })

  it('a failed execution never releases its gate even with a passing score', async () => {
    const { engine, delivered } = makeEngine(
      {
        'node-a': [status('node-a', 'ok')],
        // the node reports failed, then a passing score — the gate must not open
        'node-b': [status('node-b', 'failed'), result('node-b', 9), status('node-b', 'ok')],
        'node-c': [status('node-c', 'ok')],
      },
      gated,
    )
    await engine.start()
    // no scored verdict passed the gate; the fail-closed outcome carries its reason
    expect(delivered.some((e) => e.type === 'gate-eval' && e.passed)).toBe(false)
    expect(delivered).toContainEqual(expect.objectContaining({ type: 'gate-eval', passed: false, reason: 'node-failed' }))
    expect(delivered).toContainEqual(expect.objectContaining({ type: 'node-status', nodeId: 'node-c', status: 'skipped' }))
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
    void engine
  })

  it('a boundary violation settles failed even when the driver never returns', async () => {
    let release!: () => void
    const never = new Promise<void>((resolve) => (release = resolve))
    const driver: RunDriver = {
      async runNode(emit, _signal, nodeId) {
        if (nodeId === 'node-a') {
          emit({ type: 'run-started' } as unknown as DriverEventT) // boundary violation
          await never // a wedged driver
        }
      },
    }
    const delivered: RunEventT[] = []
    const engine = createRunEngine(baseGraph(), driver, { runId: RUN_ID, now: () => 1725300000000 })
    engine.onEvent((e: RunEventT) => delivered.push(e))
    await expect(engine.start()).rejects.toThrow(/engine-owned/)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
    release()
  })

  it('a contract-valid graph with duplicate node ids is refused at construction', () => {
    const dup = baseGraph()
    dup.nodes = [dup.nodes[0], dup.nodes[0], dup.nodes[1], dup.nodes[2]]
    expect(() => createRunEngine(dup, nodeDriver({}), {})).toThrow(/duplicate node ids/)
  })
})

describe('run engine — P5 review r3 regressions', () => {
  it('a recovered retry does not poison the run: failed attempt then passing gate → ok', async () => {
    const gated = baseGraph({ gates: [{ at: 'node-b', blocks: 'node-c', minScore: 8 }] })
    const { engine, delivered } = makeEngine(
      {
        'node-a': [status('node-a', 'ok')],
        'node-b': [status('node-b', 'failed'), result('node-b', 6)],
        'node-b@2': [status('node-b', 'running'), result('node-b', 9), status('node-b', 'ok')],
        'node-c': [status('node-c', 'ok')],
      },
      gated,
    )
    await engine.start()
    expect(delivered.some((e) => e.type === 'node-status' && 'nodeId' in e && e.nodeId === 'node-c' && e.status === 'ok')).toBe(true)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'ok' })
  })

  it('a falsy driver rejection still fails the run', async () => {
    const driver: RunDriver = {
      async runNode() {
        throw undefined
      },
    }
    const delivered: RunEventT[] = []
    const engine = createRunEngine(baseGraph(), driver, { runId: RUN_ID, now: () => 1725300000000 })
    engine.onEvent((e: RunEventT) => delivered.push(e))
    await expect(engine.start()).rejects.toThrow(/driver failed the run/)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
  })

  it('a forged emission during the cancel grace window does not override cancelled', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let hijacked: ((event: unknown) => void) | null = null
    const driver: RunDriver = {
      async runNode(emit, signal, nodeId) {
        if (nodeId === 'node-a') {
          hijacked = emit as (event: unknown) => void
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true })
            gate.then(resolve)
          })
        }
      },
    }
    const delivered: RunEventT[] = []
    const engine = createRunEngine(baseGraph(), driver, { runId: RUN_ID, now: () => 1725300000000, cancelGraceMs: 20 })
    engine.onEvent((e: RunEventT) => delivered.push(e))
    const done = engine.start()
    engine.cancel()
    // during the grace window the parked driver "emits" a forged failure
    ;(hijacked as ((event: unknown) => void) | null)?.({ type: 'node-status', nodeId: 'node-a', status: 'failed' })
    release()
    await done
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'cancelled' })
  })

  it('drivers cannot forge engine-owned skipped/reused statuses', async () => {
    const gated = baseGraph({ gates: [{ at: 'node-b', blocks: 'node-c', minScore: 8 }] })
    const { engine, delivered } = makeEngine(
      {
        'node-a': [status('node-a', 'ok')],
        'node-b': [{ type: 'node-status', nodeId: 'node-b', status: 'skipped' } as Step, result('node-b', 10) as Step],
        'node-c': [status('node-c', 'ok')],
      },
      gated,
    )
    await expect(engine.start()).rejects.toThrow(/engine-owned status/)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
  })

  it('chained gates are refused until the P7 run-plan compiler exists', () => {
    const chained = baseGraph({ gates: [{ at: 'node-a', blocks: 'node-b', minScore: 8 }, { at: 'node-b', blocks: 'node-c', minScore: 8 }] })
    expect(() => createRunEngine(chained, nodeDriver({}), {})).toThrow(/chained eval gate/)
  })
})

describe('run engine — P5 review r4 regressions', () => {
  const gated = baseGraph({ gates: [{ at: 'node-b', blocks: 'node-c', minScore: 8 }] })

  it('replay from a node BETWEEN checker and blocked node is refused', async () => {
    // baseGraph nodes: a, b, c. Gate b→c. Replaying from b (the checker) is legal;
    // there is no node between b and c here, so use a 4-node graph for the case.
    const four = baseGraph()
    four.nodes = [...four.nodes, { id: 'node-d', agent: 'zcode', label: 'D', prompt: 'p', inputs: [], output: { id: 'd-out', kind: 'json' } }]
    const chained = { ...four, gates: [{ at: 'node-b', blocks: 'node-d', minScore: 8 }] }
    const driver = nodeDriver({ 'node-c': [status('node-c', 'ok')], 'node-d': [status('node-d', 'ok')] })
    const engine = createRunEngine(chained, driver, { runId: RUN_ID, now: () => 1725300000000 })
    // node-c sits between the checker (b) and the blocked node (d)
    await expect(engine.start({ fromNode: 'node-c', completedNodes: ['node-a', 'node-b'] })).rejects.toThrow(/bypass the gate/)
    // replaying from the checker itself stays legal
    const engine2 = createRunEngine(chained, driver, { runId: RUN_ID, now: () => 1725300000000 })
    await expect(engine2.start({ fromNode: 'node-b', completedNodes: ['node-a'] })).resolves.toBeUndefined()
  })

  it('cancellation during a failed verdict does not start another retry', async () => {
    const attempts: number[] = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const driver: RunDriver = {
      async runNode(emitCb, _signal, nodeId, attempt) {
        if (nodeId === 'node-b') attempts.push(attempt)
        if (nodeId === 'node-a') {
          emitCb(status('node-a', 'ok') as unknown as DriverEventT)
          return
        }
        // attempt 1: failing verdict — the harness cancels from the verdict callback
        emitCb(status('node-b', 'running') as unknown as DriverEventT)
        emitCb(result('node-b', 6) as unknown as DriverEventT)
        if (attempt === 1) {
          engine.cancel()
        }
        void gate
        release()
      },
    }
    const delivered: RunEventT[] = []
    const engine = createRunEngine(gated, driver, { runId: RUN_ID, now: () => 1725300000000 })
    engine.onEvent((e: RunEventT) => delivered.push(e))
    await engine.start()
    expect(attempts).toEqual([1]) // no second attempt after cancellation
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'cancelled' })
  })

  it('contract-bounded usage keeps cumulative totals finite and the terminal intact', async () => {
    // the contract caps per-event costUsd at 1e6, so the aggregate can never
    // overflow — the old suppression path (Infinity terminal) is unreachable
    const { engine, delivered } = makeEngine(
      {
        'node-a': [usage('node-a', 1, 1e6), usage('node-a', 1, 1e6), status('node-a', 'ok')],
        'node-b': [status('node-b', 'ok')],
        'node-c': [status('node-c', 'ok')],
      },
    )
    await engine.start()
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'ok', totalCostUsd: 2e6 })
    expect(delivered.filter((e) => e.type === 'run-finished')).toHaveLength(1)
    // and a contract-invalid huge cost is refused at the boundary
    const bad = makeEngine({ 'node-a': [usage('node-a', 1, 1e308)], 'node-b': [], 'node-c': [] })
    await expect(bad.engine.start()).rejects.toThrow(/contract/)
  })

  it('a driver that REJECTS on abort settles cancelled without rejecting start', async () => {
    const driver: RunDriver = {
      async runNode(emit, signal) {
        emit(status('node-a', 'running') as unknown as DriverEventT)
        await new Promise<void>((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted spawn')), { once: true })
        })
      },
    }
    const delivered: RunEventT[] = []
    const engine = createRunEngine(baseGraph(), driver, { runId: RUN_ID, now: () => 1725300000000 })
    engine.onEvent((e: RunEventT) => delivered.push(e))
    const done = engine.start()
    engine.cancel()
    await expect(done).resolves.toBeUndefined()
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'cancelled' })
  })
})

describe('run engine — P5 review r6 regressions', () => {
  it('a FAILED node that resolves is never certified complete (inv.row5)', async () => {
    const { engine, delivered } = makeEngine({
      'node-a': [status('node-a', 'ok')],
      'node-b': [status('node-b', 'failed')],
      'node-c': [status('node-c', 'ok')],
    })
    await engine.start()
    // node-a and node-c completed; the failed node-b did not
    const completed = delivered.filter((e) => e.type === 'node-complete').map((e) => ('nodeId' in e ? e.nodeId : ''))
    expect(completed).toEqual(['node-a', 'node-c'])
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
  })

  it('a gated node whose driver rejects after emitting ok is not certified either', async () => {
    const gated = baseGraph({ gates: [{ at: 'node-b', blocks: 'node-c', minScore: 8 }] })
    const driver: RunDriver = {
      async runNode(emit, _signal, nodeId) {
        if (nodeId === 'node-a') {
          emit(status('node-a', 'ok') as unknown as DriverEventT)
          return
        }
        if (nodeId === 'node-b') {
          emit(result('node-b', 9) as unknown as DriverEventT)
          emit(status('node-b', 'ok') as unknown as DriverEventT)
          return
        }
        // publish: emits ok, THEN rejects — the invocation failed
        emit(status('node-c', 'running') as unknown as DriverEventT)
        emit(status('node-c', 'ok') as unknown as DriverEventT)
        throw new Error('cli exited non-zero')
      },
    }
    const delivered: RunEventT[] = []
    const engine = createRunEngine(gated, driver, { runId: RUN_ID, now: () => 1725300000000 })
    engine.onEvent((e: RunEventT) => delivered.push(e))
    await expect(engine.start()).rejects.toThrow(/cli exited non-zero/)
    const completed = delivered.filter((e) => e.type === 'node-complete').map((e) => ('nodeId' in e ? e.nodeId : ''))
    expect(completed).toEqual(['node-a', 'node-b']) // node-c's ok was not authoritative
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
  })
})

describe('run engine — P5 review r7 regressions', () => {
  const five = baseGraph()
  five.nodes = [
    ...five.nodes,
    { id: 'node-d', agent: 'zcode' as const, label: 'D', prompt: 'p', inputs: [], output: { id: 'd-out', kind: 'json' as const } },
    { id: 'node-e', agent: 'zcode' as const, label: 'E', prompt: 'p', inputs: [], output: { id: 'e-out', kind: 'json' as const } },
  ]
  const chain = { ...five, gates: [{ at: 'node-b', blocks: 'node-d', minScore: 8 }] as NonNullable<GraphDefT['gates']> }

  it('a skipped node is never a certified checkpoint: replay past it is refused', async () => {
    // first run: gate b→d fails (d skipped, never completed) and the run settles failed
    const first = makeEngine(
      {
        'node-a': [status('node-a', 'ok')],
        'node-b': [result('node-b', 6)],
        'node-c': [status('node-c', 'ok')],
        'node-e': [status('node-e', 'ok')],
      },
      chain,
    )
    await first.engine.start()
    // the host would only certify a, b, c — replaying from e needs d's checkpoint
    const replay = makeEngine(
      { 'node-d': [status('node-d', 'ok')], 'node-e': [status('node-e', 'ok')] },
      chain,
    )
    await expect(
      replay.engine.start({ fromNode: 'node-e', completedNodes: ['node-a', 'node-b', 'node-c'] }),
    ).rejects.toThrow(/no certified checkpoint for node-d/)
  })

  it('a fully certified prefix replays with reused statuses and no re-execution', async () => {
    // gate-free: the certification rule is independent of the gate-bypass rule
    const driverInvocations: string[] = []
    const driver: RunDriver = {
      async runNode(_emit, _signal, nodeId) {
        driverInvocations.push(nodeId)
      },
    }
    const gateFree = baseGraph()
    gateFree.nodes = [
      ...gateFree.nodes,
      { id: 'node-d', agent: 'zcode' as const, label: 'D', prompt: 'p', inputs: [], output: { id: 'd-out', kind: 'json' as const } },
      { id: 'node-e', agent: 'zcode' as const, label: 'E', prompt: 'p', inputs: [], output: { id: 'e-out', kind: 'json' as const } },
    ]
    const engine = createRunEngine(gateFree, driver, { runId: RUN_ID, now: () => 1725300000000 })
    const delivered: RunEventT[] = []
    engine.onEvent((e: RunEventT) => delivered.push(e))
    // replay from c with a and b certified: c + downstream execute; a and b reused
    await expect(
      engine.start({ fromNode: 'node-c', completedNodes: ['node-a', 'node-b'] }),
    ).resolves.toBeUndefined()
    expect(driverInvocations).toEqual(['node-c', 'node-d', 'node-e'])
    const reused = delivered.filter((e) => e.type === 'node-status' && 'status' in e && e.status === 'reused')
    expect(reused.map((e) => ('nodeId' in e ? e.nodeId : ''))).toEqual(['node-a', 'node-b'])
  })

  it('a cancelled run certifies only the nodes that actually completed', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let cancelledDuringRun = false
    const driver: RunDriver = {
      async runNode(emit, signal, nodeId) {
        if (nodeId === 'node-a') {
          emit(status('node-a', 'ok') as unknown as DriverEventT)
          return
        }
        if (nodeId === 'node-b') {
          engine.cancel()
          cancelledDuringRun = true
          emit(status('node-b', 'running') as unknown as DriverEventT)
          await gate
          void signal
        }
      },
    }
    const delivered: RunEventT[] = []
    const engine = createRunEngine(chain, driver, { runId: RUN_ID, now: () => 1725300000000 })
    engine.onEvent((e: RunEventT) => delivered.push(e))
    const done = engine.start()
    release()
    await done
    expect(cancelledDuringRun).toBe(true)
    const completed = delivered.filter((e) => e.type === 'node-complete').map((e) => ('nodeId' in e ? e.nodeId : ''))
    expect(completed).toEqual(['node-a'])
    // replaying from node-c needs a AND b checkpoints — b never completed
    const replay = makeEngine(
      { 'node-c': [status('node-c', 'ok')], 'node-d': [status('node-d', 'ok')], 'node-e': [status('node-e', 'ok')] },
      chain,
    )
    await expect(
      replay.engine.start({ fromNode: 'node-c', completedNodes: ['node-a'] }),
    ).rejects.toThrow(/bypass the gate/)
  })
})
