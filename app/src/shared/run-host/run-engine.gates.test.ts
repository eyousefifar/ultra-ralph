import { createRunEngine, type RunDriver } from './run-engine'
import type { RunEventT } from '../contracts/run'
import { RUN_ID, nodeDriver, baseGraph, makeEngine, status, result, type Step } from './run-engine.harness'

describe('run engine — eval gate + refine loop (inv.rows 5-6)', () => {
  const gatedGraph = baseGraph({
    gates: [{ at: 'node-b', blocks: 'node-c', minScore: 8 }],
  })

  it('a passing gate releases the blocked node: gate-eval emitted, downstream runs', async () => {
    const { engine, delivered } = makeEngine(
      {
        'node-a': [status('node-a', 'ok')],
        'node-b': [status('node-b', 'running'), result('node-b', 9), status('node-b', 'ok')],
        'node-c': [status('node-c', 'ok')],
      },
      gatedGraph,
    )
    await engine.start()

    expect(delivered.filter((e) => e.type === 'gate-eval')).toHaveLength(1)
    expect(delivered).toContainEqual(expect.objectContaining({ type: 'gate-eval', nodeId: 'node-b', blocks: 'node-c', score: 9, threshold: 8, passed: true }))
    expect(delivered.some((e) => e.type === 'node-status' && 'nodeId' in e && e.nodeId === 'node-c' && e.status === 'ok')).toBe(true)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'ok' })
  })

  it('the refine loop retries a failed gate up to 2 times, stamping attempts (inv.row6)', async () => {
    const { engine, delivered } = makeEngine(
      {
        'node-a': [status('node-a', 'ok')],
        'node-b': [status('node-b', 'running'), result('node-b', 6), status('node-b', 'ok')],
        'node-b@2': [status('node-b', 'running'), result('node-b', 7), status('node-b', 'ok')],
        'node-b@3': [status('node-b', 'running'), result('node-b', 9), status('node-b', 'ok')],
        'node-c': [status('node-c', 'ok')],
      },
      gatedGraph,
    )
    await engine.start()

    const gateEvals = delivered.filter((e) => e.type === 'gate-eval')
    expect(gateEvals).toHaveLength(3)
    expect(gateEvals.map((e) => (e as { attempt: number }).attempt)).toEqual([1, 2, 3])
    expect(gateEvals.map((e) => (e as { passed: boolean }).passed)).toEqual([false, false, true])
    // retried segments' events carry the attempt stamp; attempt 1 stays unstamped
    const attempt2Events = delivered.filter((e) => 'attempt' in e && e.attempt === 2)
    expect(attempt2Events.length).toBeGreaterThan(0)
    expect(delivered.some((e) => e.type === 'node-status' && 'nodeId' in e && e.nodeId === 'node-c' && e.status === 'ok')).toBe(true)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'ok' })
  })

  it('exhausted retries block the downstream node and fail the run terminally', async () => {
    const { engine, delivered } = makeEngine(
      {
        'node-a': [status('node-a', 'ok')],
        'node-b': [status('node-b', 'running'), result('node-b', 6), status('node-b', 'ok')],
        'node-b@2': [result('node-b', 7)],
        'node-b@3': [result('node-b', 7)],
        'node-c': [status('node-c', 'ok')],
      },
      gatedGraph,
    )
    await engine.start()

    // publish never runs: it is skipped by the engine
    expect(delivered.some((e) => e.type === 'node-status' && 'nodeId' in e && e.nodeId === 'node-c' && e.status === 'ok')).toBe(false)
    expect(delivered).toContainEqual(expect.objectContaining({ type: 'node-status', nodeId: 'node-c', status: 'skipped' }))
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
    expect(engine.stats().status).toBe('failed')
  })

  it('a node-result without a gate never emits gate-eval', async () => {
    const { engine, delivered } = makeEngine({
      'node-a': [result('node-a', 2), status('node-a', 'ok')],
      'node-b': [status('node-b', 'ok')],
      'node-c': [status('node-c', 'ok')],
    })
    await engine.start()
    expect(delivered.some((e) => e.type === 'gate-eval')).toBe(false)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'ok' })
  })

  it('a gate on an unknown node is refused at construction', () => {
    expect(() =>
      createRunEngine(baseGraph({ gates: [{ at: 'node-ghost', blocks: 'node-c', minScore: 8 }] }), nodeDriver({}), {}),
    ).toThrow(/unknown node/)
  })

  it('a driver cannot forge engine-owned events (fail-closed boundary)', async () => {
    const { engine, delivered } = makeEngine({
      'node-a': [status('node-a', 'ok'), { type: 'run-finished', status: 'ok', totalTokens: 0, totalCostUsd: 0, dropped: 0, ackedThrough: 0 } as Step],
      'node-b': [status('node-b', 'ok')],
      'node-c': [status('node-c', 'ok')],
    })
    await expect(engine.start()).rejects.toThrow(/engine-owned/)
    expect(delivered.filter((e) => e.type === 'run-finished')).toHaveLength(1) // only the engine's terminal
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
  })

  it('a driver cannot emit for a different node than the one being executed', async () => {
    const { engine, delivered } = makeEngine({
      'node-a': [status('node-b', 'running')],
      'node-b': [status('node-b', 'ok')],
      'node-c': [status('node-c', 'ok')],
    })
    await expect(engine.start()).rejects.toThrow(/while running "node-a"/)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
  })

  it('a gated node without a verdict fails closed: blocked node skipped, run failed', async () => {
    const gated = baseGraph({ gates: [{ at: 'node-b', blocks: 'node-c', minScore: 8 }] })
    const { engine, delivered } = makeEngine(
      {
        'node-a': [status('node-a', 'ok')],
        'node-b': [status('node-b', 'ok')], // no node-result at all
        'node-c': [status('node-c', 'ok')],
      },
      gated,
    )
    await engine.start()
    expect(delivered).toContainEqual(expect.objectContaining({ type: 'node-status', nodeId: 'node-c', status: 'skipped' }))
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
  })

  it('the engine stamps attempts exclusively — a driver-supplied attempt is stripped', async () => {
    const { engine, delivered } = makeEngine({
      'node-a': [status('node-a', 'ok'), { type: 'node-log', nodeId: 'node-a', level: 'info', line: 'forged', attempt: 7 } as Step],
      'node-b': [status('node-b', 'ok')],
      'node-c': [status('node-c', 'ok')],
    })
    await engine.start()
    const forged = delivered.find((e) => e.type === 'node-log' && 'line' in e && e.line === 'forged')
    expect(forged).toBeDefined()
    // the initial attempt stays unstamped; a driver cannot self-stamp attempt 7
    expect('attempt' in forged! ? forged.attempt : undefined).toBeUndefined()
  })

  it('a hung driver still settles cancelled within the grace window', async () => {
    const driver: RunDriver = {
      async runNode(_emit: Parameters<RunDriver['runNode']>[0], signal: Parameters<RunDriver['runNode']>[1]) {
        await new Promise<void>(() => {
          signal.addEventListener('abort', () => {}, { once: true }) // ignores abort
        })
      },
    }
    const delivered: RunEventT[] = []
    const engine = createRunEngine(baseGraph(), driver, { runId: RUN_ID, now: () => 1725300000000, cancelGraceMs: 20 })
    engine.onEvent((e: RunEventT) => delivered.push(e))
    const done = engine.start()
    engine.cancel()
    await done
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'cancelled' })
  })

  it('duplicate and reversed eval gates are refused at construction', () => {
    expect(() =>
      createRunEngine(
        baseGraph({ gates: [{ at: 'node-b', blocks: 'node-c', minScore: 8 }, { at: 'node-b', blocks: 'node-a', minScore: 5 }] }),
        nodeDriver({}),
        {},
      ),
    ).toThrow(/duplicate eval gate/)
    expect(() =>
      createRunEngine(baseGraph({ gates: [{ at: 'node-c', blocks: 'node-a', minScore: 8 }] }), nodeDriver({}), {}),
    ).toThrow(/topological order/)
  })

  it('replay into a gate-blocked node is refused (it would bypass the gate)', async () => {
    const gated = baseGraph({ gates: [{ at: 'node-b', blocks: 'node-c', minScore: 8 }] })
    const { engine } = makeEngine({ 'node-a': [], 'node-b': [], 'node-c': [] }, gated)
    await expect(engine.start({ fromNode: 'node-c', completedNodes: ['node-a', 'node-b'] })).rejects.toThrow(/bypass the gate/)
  })
})

describe('run engine — replay from any node (inv.row9)', () => {
  it('upstream nodes report reused without driver execution; the rest re-runs', async () => {
    const executed: string[] = []
    const driver: RunDriver = {
      async runNode(_emit, _signal, nodeId) {
        executed.push(nodeId)
      },
    }
    const delivered: RunEventT[] = []
    const engine = createRunEngine(baseGraph(), driver, { runId: RUN_ID, now: () => 1725300000000 })
    engine.onEvent((e: RunEventT) => delivered.push(e))
    await engine.start({ fromNode: 'node-b', completedNodes: ['node-a'] })

    expect(executed).toEqual(['node-b', 'node-c']) // node-a never re-executed
    const reused = delivered.filter((e) => e.type === 'node-status' && 'status' in e && e.status === 'reused')
    expect(reused).toHaveLength(1)
    expect(reused[0]).toMatchObject({ nodeId: 'node-a' })
    expect(delivered[0].type).toBe('run-started')
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'ok' })
  })

  it('an unknown replay node is refused before anything is emitted', async () => {
    const { engine, delivered } = makeEngine({ 'node-a': [], 'node-b': [], 'node-c': [] })
    await expect(engine.start({ fromNode: 'node-ghost' })).rejects.toThrow(/unknown replay node/)
    expect(delivered).toHaveLength(0)
  })
})

