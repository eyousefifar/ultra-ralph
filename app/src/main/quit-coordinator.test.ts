import { describe, expect, it, vi } from 'vitest'
import { createQuitCoordinator } from './quit-coordinator'

// P1-R10-01: the quit latch must survive a SECOND quit arriving during the
// reaping window — both early quits prevented, shutdown requested exactly
// once, and only the post-ack re-quit proceeds.

function makeCoordinator() {
  const requestShutdown = vi.fn((done: () => void) => {
    // capture done so tests control when the handshake completes
    coordinatorDeps.done = done
  })
  const quitApp = vi.fn()
  const flush = vi.fn()
  const coordinatorDeps: { done: (() => void) | null } = { done: null }
  const coordinator = createQuitCoordinator({ requestShutdown, quitApp, flush })
  return { coordinator, requestShutdown, quitApp, flush, coordinatorDeps }
}

describe('quit coordinator (P8 review r9/r10)', () => {
  it('prevents both the first quit and a second quit during the handshake, then allows the re-quit', () => {
    const { coordinator, requestShutdown, quitApp, flush, coordinatorDeps } = makeCoordinator()

    expect(coordinator.state).toBe('idle')

    // first Cmd-Q: prevented, handshake starts, flush ran
    expect(coordinator.beforeQuit()).toBe(false)
    expect(coordinator.state).toBe('waiting')
    expect(requestShutdown).toHaveBeenCalledTimes(1)
    expect(flush).toHaveBeenCalledTimes(1)

    // second Cmd-Q DURING the reaping window: prevented again — this is the
    // exact process-orphaning regression (a second quit must not let Electron
    // tear the tree down before reaping completes)
    expect(coordinator.beforeQuit()).toBe(false)
    expect(coordinator.state).toBe('waiting')
    expect(requestShutdown).toHaveBeenCalledTimes(1) // never restarted
    expect(quitApp).toHaveBeenCalledTimes(0)

    // handshake completes: re-quit is issued
    coordinatorDeps.done?.()
    expect(quitApp).toHaveBeenCalledTimes(1)

    // the resulting before-quit proceeds
    expect(coordinator.beforeQuit()).toBe(true)
    expect(coordinator.state).toBe('ready')
    expect(flush).toHaveBeenCalledTimes(3) // flush runs on every before-quit; saving is idempotent
  })

  it('the shutdown deadline path is idempotent: a double done() quits exactly once', () => {
    const requestShutdown = vi.fn((done: () => void) => {
      done()
      done() // main's 3s hard deadline and the ack can both invoke done
    })
    const quitApp = vi.fn()
    const coordinator = createQuitCoordinator({ requestShutdown, quitApp, flush: () => {} })
    expect(coordinator.beforeQuit()).toBe(false)
    expect(quitApp).toHaveBeenCalledTimes(1) // the second done() is ignored
    expect(coordinator.beforeQuit()).toBe(true)
  })
})
