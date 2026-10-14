import { describe, expect, it } from 'vitest'
import { createRunEngine } from './run-engine'
import type { GraphDefT } from '../contracts/graph'
import type { DriverEventT } from '../contracts/run'

/**
 * emitExternal law (agent-bus, E1): broker-originated events join the SAME
 * dense-seq stream as driver events — the engine owns every sequence — they
 * admit through the cancel grace window (teardown statuses must render) and
 * never after settle.
 */

function singleNodeGraph(): GraphDefT {
  return {
    id: 'g',
    nodes: [
      { id: 'node-a', agent: 'zcode', label: 'A', prompt: 'do a', inputs: [], output: { id: 'out', kind: 'text' } },
    ],
  }
}

function deferredDriver(): { driver: import('./run-engine').RunDriver; release: (ok: boolean) => void } {
  let releaseFn: ((ok: boolean) => void) | null = null
  const driver = {
    runNode(emit: (e: DriverEventT) => void, signal: AbortSignal) {
      return new Promise<void>((resolve) => {
        emit({ type: 'node-status', nodeId: 'node-a', status: 'queued' })
        const onAbort = (): void => {
          emit({ type: 'node-status', nodeId: 'node-a', status: 'failed' })
          resolve()
        }
        signal.addEventListener('abort', onAbort, { once: true })
        releaseFn = (ok: boolean) => {
          signal.removeEventListener('abort', onAbort)
          emit({ type: 'node-status', nodeId: 'node-a', status: ok ? 'ok' : 'failed' })
          if (!ok) return resolve()
          emit({ type: 'node-log', nodeId: 'node-a', level: 'info', line: 'payload' })
          resolve()
        }
      })
    },
  }
  return { driver, release: (ok) => releaseFn?.(ok) }
}

describe('run-engine emitExternal', () => {
  it('stamps broker events into the dense stream alongside driver events', async () => {
    const { driver, release } = deferredDriver()
    const engine = createRunEngine(singleNodeGraph(), driver, { runId: 'run-x' })
    const seen: Array<{ seq: number; type: string }> = []
    engine.onEvent((event) => seen.push({ seq: event.seq, type: event.type }))
    const pending = engine.start()
    expect(engine.emitExternal({ type: 'node-report', nodeId: 'node-a', summary: 'mid-flight', source: 'bus' })).toBe(true)
    release(true)
    await pending
    // interleaved: node-report seq sits between run-started and node-complete
    const types = seen.map((s) => s.type)
    expect(types.indexOf('node-report')).toBeGreaterThan(types.indexOf('run-started'))
    const seqs = seen.map((s) => s.seq)
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs)
  })

  it('admits through the cancel grace window, refuses after settle', async () => {
    const { driver, release } = deferredDriver()
    const engine = createRunEngine(singleNodeGraph(), driver, { runId: 'run-x', cancelGraceMs: 50 })
    const pending = engine.start()
    engine.cancel()
    expect(engine.emitExternal({ type: 'node-consult', consultId: 'consult-1', nodeId: 'node-a', agent: 'node-a', status: 'cancelled', question: 'q' })).toBe(true)
    release(true)
    await pending
    expect(engine.emitExternal({ type: 'node-report', nodeId: 'node-a', summary: 'too late', source: 'bus' })).toBe(false)
  })

  it('throws on contract violation (the broker must not emit garbage)', async () => {
    const { driver, release } = deferredDriver()
    const engine = createRunEngine(singleNodeGraph(), driver, { runId: 'run-x' })
    const pending = engine.start()
    expect(() =>
      engine.emitExternal({ type: 'node-consult', consultId: 'consult-1', nodeId: 'node-a', agent: 'node-a', status: 'running', question: '' } as never),
    ).toThrow(/run-event contract/)
    release(true)
    await pending
  })
})
