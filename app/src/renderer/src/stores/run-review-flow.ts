import { runInAction } from 'mobx'
import { compiledAuthoredGraph, refuseWith } from './live-graph'
import type { RunStore } from './run-store'

/** Review-flow implementations (frame 3, run-review) — split from run-store
 *  to honor the file-length ratchet. The store exposes thin delegates. */

/** The Run control opens the BLOCKING pre-run review: live graphs are compiled
 *  HERE — confirmation runs the reviewed artifact unchanged. The cache is a
 *  module variable: MobX would deep-wrap the plain payload into proxies that
 *  cannot cross the IPC clone (P8 r2). */
export function openReview(store: RunStore): void {
  if (!store.canRun) return
  if (store.liveAvailable) {
    const compiled = compiledAuthoredGraph(refuseWith((m) => (store.errorMessage = m)))
    if (compiled === null) return // refusal recorded in errorMessage
    setCompiledCache(compiled)
    runInAction(() => {
      store.reviewOpen = true
    })
    return
  }
  setCompiledCache(null)
  runInAction(() => {
    store.reviewOpen = true
  })
}

/** Confirm on the review sheet: start the reviewed run with the sign-off. */
export function confirmRun(store: RunStore): void {
  if (!store.canRun) {
    cancelReview(store)
    return
  }
  runInAction(() => {
    store.reviewOpen = false
  })
  if (store.liveAvailable) {
    const compiled = takeCompiledCache()
    if (compiled === null) return // no reviewed artifact: nothing to run
    store.startLive(compiled.graph, compiled.skillsByNode, true)
    return
  }
  setCompiledCache(null)
  store.startFixture('graph-run.json', true)
}

export function cancelReview(store: RunStore): void {
  setCompiledCache(null)
  runInAction(() => {
    store.reviewOpen = false
  })
}

let compiledCache: { graph: unknown; skillsByNode: unknown } | null = null

function setCompiledCache(compiled: { graph: unknown; skillsByNode: unknown } | null): void {
  compiledCache = compiled
}

function takeCompiledCache(): { graph: unknown; skillsByNode: unknown } | null {
  const compiled = compiledCache
  compiledCache = null
  return compiled
}
