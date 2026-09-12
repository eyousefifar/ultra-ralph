import { describe, expect, it } from 'vitest'
import { Value } from '@sinclair/typebox/value'
import { HostMessage } from '../shared/contracts/protocol'
import {
  CRASH_LOOP_ERROR,
  CRASH_LOOP_LIMIT,
  CRASH_LOOP_WINDOW_MS,
  HOST_EXIT_ERROR,
  admitStart,
  createRunHostLifecycle,
  hostExitNotice,
  nextGeneration,
  restartDelayMs,
  shouldRestart,
} from './run-host-lifecycle'

// M0 host crash recovery: generation fence, duplicate-start guard, crash-loop
// cap. Pure helpers — no Electron in this file.

describe('nextGeneration', () => {
  it('bumps the generation counter on host exit', () => {
    expect(nextGeneration(0)).toBe(1)
    expect(nextGeneration(1)).toBe(2)
    expect(nextGeneration(41)).toBe(42)
  })
})

describe('shouldRestart — crash-loop cap', () => {
  it('restarts after the first crash', () => {
    expect(shouldRestart([], 0)).toBe(true)
  })

  it('allows up to CRASH_LOOP_LIMIT restarts inside the window', () => {
    const previous = [0, 1_000]
    expect(previous).toHaveLength(CRASH_LOOP_LIMIT - 1)
    expect(shouldRestart(previous, 2_000)).toBe(true)
  })

  it('trips once CRASH_LOOP_LIMIT crashes have already been recorded in the window', () => {
    const previous = [0, 1_000, 2_000]
    expect(previous).toHaveLength(CRASH_LOOP_LIMIT)
    expect(shouldRestart(previous, 3_000)).toBe(false)
  })

  it('allows a restart once older crashes fall outside the 30s window', () => {
    const previous = [0, 1_000, 2_000]
    expect(shouldRestart(previous, CRASH_LOOP_WINDOW_MS)).toBe(true)
  })
})

describe('admitStart — duplicate-start guard', () => {
  it('refuses a start while a run is already executing on a live host', () => {
    expect(admitStart(true, true)).toBe('refuse-active')
  })

  it('admits a start on a live host with no active run', () => {
    expect(admitStart(true, false)).toBe('admit')
  })

  it('refuses a start while the host is down (reconnect window)', () => {
    expect(admitStart(false, false)).toBe('refuse-host-down')
    expect(admitStart(false, true)).toBe('refuse-host-down')
  })
})

describe('createRunHostLifecycle', () => {
  it('bumps generation on host exit so stale frames from the dead host are dropped', () => {
    const life = createRunHostLifecycle()
    expect(life.generation).toBe(0)
    expect(life.isCurrentGeneration(0)).toBe(true)

    life.markSpawned()
    const outcome = life.onHostExit(1_000)
    expect(outcome.generation).toBe(1)
    expect(life.generation).toBe(1)
    expect(life.isCurrentGeneration(0)).toBe(false)
    expect(life.isCurrentGeneration(1)).toBe(true)
  })

  it('refuses a second start-run for the same attempt while the host is live', () => {
    const life = createRunHostLifecycle()
    life.markSpawned()
    expect(life.admitStart()).toBe('admit')
    expect(life.runActive).toBe(true)
    expect(life.admitStart()).toBe('refuse-active')
  })

  it('admits a new start after the previous run settles — that is a new attempt', () => {
    const life = createRunHostLifecycle()
    life.markSpawned()
    expect(life.admitStart()).toBe('admit')
    life.markRunSettled()
    expect(life.admitStart()).toBe('admit')
  })

  it('does not auto-readmit the dead run after host exit (no duplicate execution)', () => {
    const life = createRunHostLifecycle()
    life.markSpawned()
    expect(life.admitStart()).toBe('admit')
    life.onHostExit(500)
    expect(life.runActive).toBe(false)
    expect(life.hostLive).toBe(false)
    // a start during reconnect is refused; spawning a new host is a new attempt
    expect(life.admitStart()).toBe('refuse-host-down')
    life.markSpawned()
    expect(life.admitStart()).toBe('admit')
  })

  it('trips crash-loop after 3 restarts within 30s and then refuses further forks', () => {
    const life = createRunHostLifecycle()
    life.markSpawned()
    expect(life.onHostExit(0).kind).toBe('restart')
    life.markSpawned()
    expect(life.onHostExit(1_000).kind).toBe('restart')
    life.markSpawned()
    expect(life.onHostExit(2_000).kind).toBe('restart')
    life.markSpawned()
    const tripped = life.onHostExit(3_000)
    expect(tripped.kind).toBe('crash-loop')
    expect(life.shouldRestart(4_000)).toBe(false)
  })

  it('applies capped backoff across successive crashes in the window', () => {
    const life = createRunHostLifecycle()
    life.markSpawned()
    const first = life.onHostExit(0)
    expect(first).toEqual({ kind: 'restart', generation: 1, delayMs: 0 })
    life.markSpawned()
    const second = life.onHostExit(1_000)
    expect(second).toEqual({ kind: 'restart', generation: 2, delayMs: restartDelayMs(1) })
    life.markSpawned()
    const third = life.onHostExit(2_000)
    expect(third).toEqual({ kind: 'restart', generation: 3, delayMs: restartDelayMs(2) })
  })
})

describe('hostExitNotice — TypeBox-valid error channel', () => {
  it('surfaces a crash-loop error instead of forking forever', () => {
    const notice = hostExitNotice('crash-loop', false)
    expect(notice).toEqual({ kind: 'error', message: CRASH_LOOP_ERROR })
    expect(Value.Check(HostMessage, notice)).toBe(true)
  })

  it('surfaces an error when a run was in flight so the renderer unsticks, without re-issuing start-run', () => {
    const notice = hostExitNotice('restart', true)
    expect(notice).toEqual({ kind: 'error', message: HOST_EXIT_ERROR })
    expect(Value.Check(HostMessage, notice)).toBe(true)
  })

  it('is silent when an idle host restarts (no duplicate start to suppress)', () => {
    expect(hostExitNotice('restart', false)).toBeNull()
  })
})
