import { createRunEngine, type RunDriver } from './run-engine'
import type { RunEventT } from '../contracts/run'
import type { DriverEventT } from '../contracts/run'
import { RUN_ID, baseGraph, makeEngine, status, log, usage } from './run-engine.harness'


describe('run engine — per-node execution (P5 refactor)', () => {
  it('stamps run-started first, monotonic seqs, and run-finished with totals', async () => {
    const { engine, delivered } = makeEngine({
      'node-a': [status('node-a', 'running'), usage('node-a', 1284, 0.42), status('node-a', 'ok')],
      'node-b': [status('node-b', 'ok')],
      'node-c': [status('node-c', 'ok')],
    })
    await engine.start()

    expect(delivered[0].type).toBe('run-started')
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'ok', totalTokens: 1284, totalCostUsd: 0.42, dropped: 0 })
    const seqs = delivered.map((e) => e.seq)
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
    expect(engine.stats().droppedLogs).toBe(0)
  })

  it('fails the run when a payload violates the run-event contract', async () => {
    const { engine, delivered } = makeEngine({
      'node-a': [status('node-a', 'vibes')],
      'node-b': [status('node-b', 'ok')],
      'node-c': [status('node-c', 'ok')],
    })
    // an invalid status is refused at the driver boundary (fail-closed) and the
    // run settles failed
    await expect(engine.start()).rejects.toThrow(/engine-owned status/)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
  })

  it('drops only logs under backpressure and always delivers the terminal event', async () => {
    const steps = Array.from({ length: 20 }, (_, i) => log('node-a', `line-${i}`))
    const { engine, delivered } = makeEngine({ 'node-a': steps }, baseGraph(), { logWindow: 8 })
    await engine.start()

    expect(engine.stats().droppedLogs).toBe(20 - 8)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished' })
    const seqs = delivered.map((e) => e.seq)
    expect(seqs).toEqual(Array.from({ length: delivered.length }, (_, i) => i + 1))
  })

  it('sustains 100 ev/s playback with the renderer ack cadence at zero drops (inv.budget)', async () => {
    const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
    const driver: RunDriver = {
      async runNode(emit, signal, nodeId) {
        if (nodeId !== 'node-a') return
        for (let i = 0; i < 100; i++) {
          emit(log('node-a', `tick-${i}`) as unknown as DriverEventT)
          await delay(10) // 100 events per second
          void signal
        }
      },
    }
    const delivered: RunEventT[] = []
    const engine = createRunEngine(baseGraph(), driver, { logWindow: 256, runId: RUN_ID, now: () => 1725300000000 })
    let ackedThrough = 0
    engine.onEvent((e) => {
      delivered.push(e)
      if (e.seq - ackedThrough >= 16) {
        ackedThrough = e.seq
        engine.ack(RUN_ID, e.seq)
      }
    })
    const began = Date.now()
    await engine.start()
    const elapsedMs = Date.now() - began

    const logs = delivered.filter((e) => e.type === 'node-log')
    expect(logs).toHaveLength(100)
    expect(engine.stats().droppedLogs).toBe(0)
    expect(engine.stats().ackedThrough).toBeGreaterThanOrEqual(96)
    const seqs = delivered.map((e) => e.seq)
    expect(seqs).toEqual(Array.from({ length: delivered.length }, (_, i) => i + 1))
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'ok' })
    expect(elapsedMs).toBeLessThan(5_000)
  })

  it('a partial ack frees only the covered logs; stale and duplicate acks are no-ops', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const driver: RunDriver = {
      async runNode(emit, _signal, nodeId) {
        if (nodeId !== 'node-a') return
        for (let i = 0; i < 12; i++) {
          if (i === 8) await gate
          emit(log('node-a', `l${i}`) as unknown as DriverEventT)
        }
      },
    }
    const engine = createRunEngine(baseGraph(), driver, { logWindow: 8, runId: RUN_ID, now: () => 1725300000000 })
    const done = engine.start()
    expect(engine.stats().lastSeq).toBe(9) // started + 8 admitted logs
    expect(engine.stats().pending).toBe(9)

    engine.ack('run-other', 99) // foreign run: ignored
    expect(engine.stats().ackedThrough).toBe(0)
    engine.ack(RUN_ID, 99) // clamped to lastSeq
    expect(engine.stats().ackedThrough).toBe(9)
    engine.ack(RUN_ID, 4) // stale: no-op
    engine.ack(RUN_ID, 9) // duplicate: no-op
    expect(engine.stats().ackedThrough).toBe(9)

    release()
    await done
    expect(engine.stats().droppedLogs).toBe(0)
    // started + 12 logs + 3 node-completes + finished
    expect(engine.stats().lastSeq).toBe(17)
  })

  it('a partial ack releases only covered logs; newer logs still hit the window', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const driver: RunDriver = {
      async runNode(emit, _signal, nodeId) {
        if (nodeId !== 'node-a') return
        for (let i = 0; i < 8; i++) {
          if (i === 4) {
            engine.ack(RUN_ID, 3)
            await gate
          }
          emit(log('node-a', `l${i}`) as unknown as DriverEventT)
        }
      },
    }
    const engine = createRunEngine(baseGraph(), driver, { logWindow: 4, runId: RUN_ID, now: () => 1725300000000 })
    const done = engine.start()
    release()
    await done

    // window 4 admitted logs 2-5; ack(3) freed exactly 2 slots → logs 6-7
    // admitted, logs 8-9 correctly dropped.
    expect(engine.stats().droppedLogs).toBe(2)
    expect(engine.stats().unackedWindow).toBe(4)
  })

  it('refuses a second start', async () => {
    const { engine } = makeEngine({
      'node-a': [], 'node-b': [], 'node-c': [],
    })
    await expect(engine.start()).resolves.toBeUndefined()
    await expect(engine.start()).rejects.toThrow(/already started/)
  })

  it('cancel finishes the run as cancelled and drops late driver events', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const driver: RunDriver = {
      async runNode(emit, signal) {
        emit(status('node-a', 'running') as unknown as DriverEventT)
        await new Promise<void>((resolveGate) => {
          signal.addEventListener('abort', () => resolveGate(), { once: true })
          gate.then(resolveGate)
        })
        emit(status('node-a', 'ok') as unknown as DriverEventT)
      },
    }
    const delivered: RunEventT[] = []
    const engine = createRunEngine(baseGraph(), driver, {})
    engine.onEvent((e: RunEventT) => delivered.push(e))
    const done = engine.start()
    engine.cancel()
    release()
    await done

    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'cancelled' })
    expect(delivered.filter((e) => e.type === 'node-status' && e.status === 'ok')).toHaveLength(0)
  })

  it('a driver that ignores abort cannot push undelivered usage into the totals', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const driver: RunDriver = {
      async runNode(emit, signal) {
        emit(usage('node-a', 10, 0.1) as unknown as DriverEventT)
        await new Promise<void>((resolveGate) => {
          signal.addEventListener('abort', () => resolveGate(), { once: true })
          gate.then(resolveGate)
        })
        emit(usage('node-a', 999, 9.99) as unknown as DriverEventT)
      },
    }
    const delivered: RunEventT[] = []
    const engine = createRunEngine(baseGraph(), driver, {})
    engine.onEvent((e: RunEventT) => delivered.push(e))
    const done = engine.start()
    engine.cancel()
    release()
    await done
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'cancelled', totalTokens: 10 })
  })
})


