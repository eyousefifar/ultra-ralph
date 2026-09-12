import { autorun } from 'mobx'
import { Value } from '@sinclair/typebox/value'
import { SkillSpec, type SkillSpecT } from '@shared/contracts/skills'
import { PromptVersion, type PromptVersionT } from '@shared/contracts/prompt'
import { RunSummary, type RunSummaryT } from '@shared/contracts/run'
import { forgeStore } from './forge-store'
import { graphStore } from './graph-store'
import { promptStore } from './prompt-store'
import { projectStore } from './project-store'
import { runStore } from './run-store'

let hydrated = false

/** Test/diagnostic accessor. */
export function getHydrated(): boolean {
  return hydrated
}

/**
 * Persistence hydration (inv.row18): pulls the persisted state blob through the
 * preload bridge on startup and restores the library skills, prompt versions,
 * graph and attachments. Only contract-valid slices are restored — a corrupt
 * slice is dropped, never crashy, and a slice that throws mid-restore is
 * abandoned without killing the rest of hydration (fail-open, P8 review r2).
 * The persistence watcher must not be registered until this resolves, so
 * boot-time restores cannot race a save.
 */
export async function hydratePersistedState(): Promise<void> {
  hydrated = false
  const state = (await window.ultra?.state.load()) as
    | {
        skills?: unknown
        prompts?: unknown
        graph?: unknown
        attachments?: unknown
        budgets?: unknown
        runs?: unknown
        projectPath?: unknown
        retained?: { runId?: unknown; summary?: unknown }
      }
    | undefined
  if (state) {
    if (Array.isArray(state.skills)) {
      try {
        const restored: SkillSpecT[] = state.skills.filter(
          (s): s is SkillSpecT => Value.Check(SkillSpec, s),
        )
        if (restored.length > 0) forgeStore.restoreSkills(restored)
      } catch (err) {
        console.error('[persistence] skills slice dropped:', err)
      }
    }
    if (Array.isArray(state.prompts)) {
      try {
        const restored: PromptVersionT[] = state.prompts.filter(
          (p): p is PromptVersionT => Value.Check(PromptVersion, p),
        )
        if (restored.length > 0) promptStore.restoreVersions(restored)
      } catch (err) {
        console.error('[persistence] prompts slice dropped:', err)
      }
    }
    if (state.graph) {
      try {
        graphStore.loadGraphSnapshot(state.graph)
      } catch (err) {
        console.error('[persistence] graph slice dropped:', err)
      }
    }
    if (state.attachments && typeof state.attachments === 'object') {
      try {
        forgeStore.restoreAttachments(
          state.attachments as Record<string, Array<{ skillId: string; mode: 'pinned' | 'available' }>>,
        )
      } catch (err) {
        console.error('[persistence] attachments slice dropped:', err)
      }
    }
    if (state.budgets && typeof state.budgets === 'object') {
      try {
        for (const [nodeId, tokens] of Object.entries(state.budgets as Record<string, number>)) {
          forgeStore.setBudget(nodeId, tokens)
        }
      } catch (err) {
        console.error('[persistence] budgets slice dropped:', err)
      }
    }
    if (Array.isArray(state.runs)) {
      try {
        const restored: RunSummaryT[] = state.runs.filter(
          (r): r is RunSummaryT => Value.Check(RunSummary, r),
        )
        if (restored.length > 0) runStore.restoreHistory(restored)
      } catch (err) {
        console.error('[persistence] runs slice dropped:', err)
      }
    }
    if (typeof state.projectPath === 'string' && state.projectPath.trim() !== '') {
      try {
        projectStore.setPath(state.projectPath)
      } catch (err) {
        console.error('[persistence] projectPath slice dropped:', err)
      }
    }
    if (typeof state.retained?.runId === 'string' && typeof state.retained?.summary === 'string') {
      try {
        runStore.restoreRetained({ runId: state.retained.runId, summary: state.retained.summary })
      } catch (err) {
        console.error('[persistence] retained slice dropped:', err)
      }
    }
  }
  hydrated = true
}

/** Overlay live edge fieldMaps onto an exportGraph() snapshot. The canvas
 *  export in this worktree may omit them; persistence still has to save
 *  in-place mapping edits. */
function graphSnapshotWithLiveFieldMaps(): unknown {
  const graph = graphStore.exportGraph() as {
    edges?: Array<{ id: string; fieldMap?: Record<string, string> }>
  }
  if (!Array.isArray(graph.edges)) return graph
  return {
    ...graph,
    edges: graph.edges.map((e) => {
      const live = graphStore.edges.get(e.id)
      if (!live?.fieldMap) return e
      return { ...e, fieldMap: { ...live.fieldMap } }
    }),
  }
}

/** Serializes the persisted slices for the state bridge. Returns PLAIN data —
 *  MobX proxies do not survive the IPC structured clone (P8). */
export function snapshotPersistedState(): unknown {
  const retained =
    runStore.retainedWorkspace && typeof runStore.currentRunId === 'string'
      ? { runId: runStore.currentRunId, summary: runStore.retainedWorkspace.summary }
      : undefined
  return JSON.parse(
    JSON.stringify({
      version: 1,
      skills: forgeStore.skills,
      prompts: promptStore.versions,
      graph: graphSnapshotWithLiveFieldMaps(),
      attachments: forgeStore.attachments,
      budgets: forgeStore.nodeBudgets,
      runs: runStore.history,
      projectPath: projectStore.path ?? undefined,
      retained,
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
  let dirty = false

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
  const onBeforeUnload = (): void => flushPending(true)

  const disposer = autorun(() => {
    // CHEAP tracked reads — any persisted slice change re-runs this autorun
    // and marks dirty. No full-state serialization here. In-place-mutated
    // records (attachments, budgets, edge fieldMaps) are fingerprinted by
    // VALUE because their container reference is stable (P8 review r15).
    const fingerprint = [
      forgeStore.skills,
      promptStore.versions,
      runStore.history,
      projectStore.path ?? '',
      runStore.retainedWorkspace?.summary ?? '',
      runStore.currentRunId ?? '',
      JSON.stringify(forgeStore.attachments),
      JSON.stringify(forgeStore.nodeBudgets),
      graphStore.version,
      [...graphStore.nodes.values()].map((n) => `${n.id}@${n.label}@${n.agent ?? ''}@${n.model ?? ''}@${n.promptRef ? `${n.promptRef.version}:${n.promptRef.hash}` : ''}@${Math.round(n.position.x)},${Math.round(n.position.y)}`).join('|'),
      [...graphStore.edges.values()].map((e) => `${e.id}:${e.runStatus}:${JSON.stringify(e.fieldMap)}`).join('|'),
    ].join('\u0001')
    void fingerprint
    dirty = true
    // TRUE trailing debounce: the timer resets on every change.
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => flushPending(false), SAVE_DEBOUNCE_MS)
  })

  window.addEventListener('beforeunload', onBeforeUnload)
  ;(window as unknown as { __ultraWatchRan: boolean }).__ultraWatchRan = true
  return () => {
    disposer()
    window.removeEventListener('beforeunload', onBeforeUnload)
    if (saveTimer) clearTimeout(saveTimer)
  }
}
