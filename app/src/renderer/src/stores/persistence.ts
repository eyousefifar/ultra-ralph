import { autorun } from 'mobx'
import { Value } from '@sinclair/typebox/value'
import { MemoryPrefs } from '@shared/contracts/memory'
import { RunSummary, type RunSummaryT } from '@shared/contracts/run'
import { memorySession } from '@/features/memory/session'
import { graphStore } from './graph-store'
import { projectStore } from './project-store'
import { runStore } from './run-store'
import { flushStudioFile, studioStore, watchStudioFile } from './studio-store'

let hydrated = false

/** Test/diagnostic accessor. */
export function getHydrated(): boolean {
  return hydrated
}

/**
 * Persistence hydration (inv.row18): pulls the persisted state blob through the
 * preload bridge on startup and restores runs, the project, and the open graph.
 * Only contract-valid slices are restored — a corrupt
 * slice is dropped, never crashy, and a slice that throws mid-restore is
 * abandoned without killing the rest of hydration (fail-open, P8 review r2).
 * The persistence watcher must not be registered until this resolves, so
 * boot-time restores cannot race a save.
 */
export async function hydratePersistedState(): Promise<void> {
  hydrated = false
  const state = (await window.ultra?.state.load()) as
    | {
        runs?: unknown
        recentProjects?: unknown
        open?: { projectPath?: unknown; graphFile?: unknown }
        memory?: unknown
      }
    | undefined
  if (state) {
    if (state.runs && typeof state.runs === 'object') {
      try {
        if (Array.isArray(state.runs)) {
          const restored = state.runs.filter((row): row is RunSummaryT => Value.Check(RunSummary, row))
          if (restored.length > 0) runStore.restoreHistory(restored)
        } else {
          const record: Record<string, RunSummaryT[]> = {}
          for (const [key, list] of Object.entries(state.runs as Record<string, unknown>)) {
            if (!Array.isArray(list)) continue
            const valid = list.filter((row): row is RunSummaryT => Value.Check(RunSummary, row)).slice(-20)
            if (valid.length > 0) record[key] = valid
          }
          if (Object.keys(record).length > 0) runStore.restoreHistory(record)
        }
      } catch (err) {
        console.error('[persistence] runs slice dropped:', err)
      }
    }
    if (Array.isArray(state.recentProjects)) {
      try {
        projectStore.setRecent(
          state.recentProjects.filter((dir): dir is string => typeof dir === 'string' && dir.trim() !== '').slice(0, 8),
        )
      } catch (err) {
        console.error('[persistence] recentProjects slice dropped:', err)
      }
    }
    const open = state.open
    const openPath = open && typeof open.projectPath === 'string' ? open.projectPath : ''
    const selected = projectStore.recent[0] || openPath
    if (selected) {
      try {
        projectStore.setPath(selected)
      } catch (err) {
        console.error('[persistence] project slice dropped:', err)
      }
    }
    try {
      const graphFile =
        open && typeof open.graphFile === 'string' && openPath === projectStore.path ? open.graphFile : null
      projectStore.setGraphFile(graphFile)
    } catch (err) {
      console.error('[persistence] open graph slice dropped:', err)
    }
  }
  try {
    // Launch reads an already-open graph. It does not create one or pick the
    // first sorted name. Choosing a folder in this session still ensures.
    const { readOpenGraph } = await import('./graph-io')
    if (projectStore.graphFile) await readOpenGraph()
  } catch (err) {
    console.error('[persistence] graph file load dropped:', err)
  }
  try {
    await studioStore.loadFromDisk()
  } catch (err) {
    console.error('[persistence] studio file load dropped:', err)
  }
  if (state?.memory && Value.Check(MemoryPrefs, state.memory)) {
    try {
      memorySession.hydrate(state.memory)
    } catch (err) {
      console.error('[persistence] memory provider slice dropped:', err)
    }
  }
  hydrated = true
}

/** Serializes the persisted slices for the state bridge. Returns PLAIN data —
 *  MobX proxies do not survive the IPC structured clone (P8). */
export function snapshotPersistedState(): unknown {
  const recent = projectStore.path
    ? [projectStore.path, ...projectStore.recent.filter((dir) => dir !== projectStore.path)].slice(0, 8)
    : projectStore.recent.slice(0, 8)
  const runs = runStore.summaries
  const memory = memorySession.prefs()
  return JSON.parse(
    JSON.stringify({
      version: 2,
      recentProjects: recent,
      ...(projectStore.path && projectStore.graphFile
        ? { open: { projectPath: projectStore.path, graphFile: projectStore.graphFile } }
        : {}),
      ...(Object.keys(runs).length > 0 ? { runs } : {}),
      ...(Value.Check(MemoryPrefs, memory) ? { memory } : {}),
    }),
  )
}

/** Debounce window for renderer-side persistence (P8 review r14). */
const SAVE_DEBOUNCE_MS = 200

/**
 * Watches every persisted slice but keeps persistence OFF the interaction hot
 * path (P8 review r14): the autorun reads only a CHEAP fingerprint (positions,
 * slice references) to detect change; the expensive full snapshot is built
 * once per burst in the debounced flush — a drag produces exactly one
 * serialize+IPC after 200ms of quiescence. The watcher is registered only
 * after hydration completes, and a pending snapshot is flushed synchronously
 * at beforeunload so quitting cannot lose the debounce window's edits.
 */
export function watchPersistedState(): () => void {
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  let graphTimer: ReturnType<typeof setTimeout> | null = null
  let dirty = false
  let graphDirty = false

  /** Debounced path: async IPC. Quit path (`sync`): blocking sendSync so the
   *  pending snapshot is durable before the tree dies. */
  const flushPending = (sync = false): void => {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    if (dirty && hydrated) {
      dirty = false
      const snapshot = snapshotPersistedState()
      if (sync) window.ultra?.state.flushSync?.(snapshot)
      else window.ultra?.state.save(snapshot)
    }
  }
  const flushGraph = (): void => {
    if (graphTimer) {
      clearTimeout(graphTimer)
      graphTimer = null
    }
    if (!graphDirty || !hydrated) return
    graphDirty = false
    if (!projectStore.graphFile || !graphStore.fileWritable) return
    window.ultra?.graph?.write?.(graphStore.toCanvas())
  }
  const onBeforeUnload = (): void => {
    flushPending(true)
    flushGraph()
    flushStudioFile()
  }

  const disposer = autorun(() => {
    // CHEAP tracked reads. The graph file is a separate writer.
    const fingerprint = [
      runStore.summaries,
      projectStore.path ?? '',
      projectStore.graphFile ?? '',
      projectStore.recent.join('\n'),
      runStore.currentRunId ?? '',
      JSON.stringify(memorySession.prefs()),
    ].join('\u0001')
    void fingerprint
    dirty = true
    // TRUE trailing debounce: the timer resets on every change.
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => flushPending(false), SAVE_DEBOUNCE_MS)
  })

  const studioDisposer = watchStudioFile()
  const graphDisposer = autorun(() => {
    const print = graphStore.graphFingerprint
    void print
    graphDirty = true
    if (graphTimer) clearTimeout(graphTimer)
    graphTimer = setTimeout(() => flushGraph(), SAVE_DEBOUNCE_MS)
  })

  const offRefused = window.ultra?.graph?.onRefused?.((message) => {
    if (typeof message === 'string') graphStore.setLastError(message)
  })

  window.addEventListener('beforeunload', onBeforeUnload)
  ;(window as unknown as { __ultraWatchRan: boolean }).__ultraWatchRan = true
  return () => {
    disposer()
    studioDisposer()
    graphDisposer()
    offRefused?.()
    window.removeEventListener('beforeunload', onBeforeUnload)
    if (saveTimer) clearTimeout(saveTimer)
    if (graphTimer) clearTimeout(graphTimer)
  }
}
