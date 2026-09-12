/**
 * Quit coordinator (P8 review r9/r10): the main process must not let Electron
 * proceed while the run-host handshake is still reaping CLI process groups.
 * Three states: idle → (first before-quit) → waiting — every quit event is
 * prevented while waiting, however many arrive — → (shutdown ack) → ready —
 * the next quit proceeds. Extracted as a pure state machine so the sequence
 * first-quit / second-quit-while-waiting / completion is unit-testable
 * (P1-R10-01).
 */
export type QuitState = 'idle' | 'waiting' | 'ready'

export interface QuitCoordinatorDeps {
  /** Starts the run-host shutdown handshake; invokes done when (or if) safe. */
  requestShutdown: (done: () => void) => void
  /** Asks the app to quit again once the handshake completed. */
  quitApp: () => void
  /** Durable pre-quit flush (main-owned state snapshot). */
  flush: () => void
}

export interface QuitCoordinator {
  readonly state: QuitState
  /** Handles one before-quit event. Returns true when the quit may proceed. */
  beforeQuit(): boolean
}

export function createQuitCoordinator(deps: QuitCoordinatorDeps): QuitCoordinator {
  let state: QuitState = 'idle'
  return {
    get state() {
      return state
    },
    beforeQuit(): boolean {
      deps.flush()
      if (state === 'ready') return true
      if (state === 'waiting') return false
      state = 'waiting'
      deps.requestShutdown(() => {
        // R11-01: only the FIRST completion acts — the 3s deadline and the ack
        // can both invoke done; a second must not re-enter quit.
        if (state !== 'waiting') return
        state = 'ready'
        deps.quitApp()
      })
      return false
    },
  }
}
