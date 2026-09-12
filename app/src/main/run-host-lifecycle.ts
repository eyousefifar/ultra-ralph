/**
 * M0 host crash recovery: generation fence, duplicate-start guard, crash-loop
 * cap + capped backoff. Pure state — Electron stays in run-host.ts.
 */

export const CRASH_LOOP_LIMIT = 3
export const CRASH_LOOP_WINDOW_MS = 30_000
export const CRASH_LOOP_ERROR = 'run host crashed repeatedly'
export const HOST_EXIT_ERROR = 'run host exited'

const BACKOFF_MS = 250
const BACKOFF_CAP_MS = 2_000

export type StartGuard = 'admit' | 'refuse-active' | 'refuse-host-down'

export type ExitOutcome =
  | { kind: 'restart'; generation: number; delayMs: number }
  | { kind: 'crash-loop'; generation: number }

/** Generation starts at 0 for the first fork; each host exit bumps it so stale
 *  frames from the dead utility are dropped (docs/platform/engine-and-skills.md). */
export function nextGeneration(current: number): number {
  return current + 1
}

function recentCrashes(previousCrashes: readonly number[], now: number): number[] {
  return previousCrashes.filter((t) => now - t < CRASH_LOOP_WINDOW_MS)
}

/** Cap restarts at CRASH_LOOP_LIMIT within CRASH_LOOP_WINDOW_MS. `previousCrashes`
 *  is the history *before* the crash being decided. */
export function shouldRestart(previousCrashes: readonly number[], now: number): boolean {
  return recentCrashes(previousCrashes, now).length < CRASH_LOOP_LIMIT
}

/** Duplicate-start guard: a second start-run for the same attempt on a live
 *  host is refused. A start while the host is down is also refused so main
 *  never posts start-run into a dead child. */
export function admitStart(hostLive: boolean, runActive: boolean): StartGuard {
  if (!hostLive) return 'refuse-host-down'
  if (runActive) return 'refuse-active'
  return 'admit'
}

/** Capped exponential backoff: 0ms, 250ms, 500ms, … up to 2s. */
export function restartDelayMs(previousCrashesInWindow: number): number {
  if (previousCrashesInWindow <= 0) return 0
  return Math.min(BACKOFF_MS * 2 ** (previousCrashesInWindow - 1), BACKOFF_CAP_MS)
}

/** Error notices that main may relay after host exit. Crash-loop always
 *  surfaces; a mid-run crash unsticks the renderer without re-issuing start-run. */
export function hostExitNotice(
  kind: ExitOutcome['kind'],
  runWasActive: boolean,
): { kind: 'error'; message: string } | null {
  if (kind === 'crash-loop') return { kind: 'error', message: CRASH_LOOP_ERROR }
  if (runWasActive) return { kind: 'error', message: HOST_EXIT_ERROR }
  return null
}

export interface RunHostLifecycle {
  readonly generation: number
  readonly hostLive: boolean
  readonly runActive: boolean
  nextGeneration(): number
  shouldRestart(now: number): boolean
  admitStart(): StartGuard
  markSpawned(): void
  markRunSettled(): void
  isCurrentGeneration(gen: number): boolean
  onHostExit(now: number): ExitOutcome
}

export function createRunHostLifecycle(): RunHostLifecycle {
  let generation = 0
  let hostLive = false
  let runActive = false
  const crashAt: number[] = []

  return {
    get generation() {
      return generation
    },
    get hostLive() {
      return hostLive
    },
    get runActive() {
      return runActive
    },
    nextGeneration() {
      generation = nextGeneration(generation)
      return generation
    },
    shouldRestart(now: number) {
      return shouldRestart(crashAt, now)
    },
    admitStart() {
      const decision = admitStart(hostLive, runActive)
      if (decision === 'admit') runActive = true
      return decision
    },
    markSpawned() {
      hostLive = true
    },
    markRunSettled() {
      runActive = false
    },
    isCurrentGeneration(gen: number) {
      return gen === generation
    },
    onHostExit(now: number) {
      const restart = shouldRestart(crashAt, now)
      const delayMs = restartDelayMs(recentCrashes(crashAt, now).length)
      crashAt.push(now)
      const kept = recentCrashes(crashAt, now)
      crashAt.length = 0
      crashAt.push(...kept)
      generation = nextGeneration(generation)
      hostLive = false
      runActive = false
      if (!restart) return { kind: 'crash-loop', generation }
      return { kind: 'restart', generation, delayMs }
    },
  }
}
