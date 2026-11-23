import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { ipcMain } from 'electron'
import { selectedProjectDir, type PersistedStateT } from './persistence'
import { listTopLevelGraphs, loadWorkingState, openGraphFile, openRecentProject } from './project-catalog'

/** A directory project-select already stored. Same bounds as `SelectedProjectPath`. */
export const RecentProjectPath = Type.String({ minLength: 1, maxLength: 4096 })

/** Top-level graph filename: no slash, no NUL, ends in `.graph`. */
export const GraphOpenName = Type.String({
  minLength: 1,
  maxLength: 255,
  pattern: '^[^/\\\\\\u0000]+\\.[Gg][Rr][Aa][Pp][Hh]$',
})

export interface ProjectCatalogDeps {
  userDataDir(): string
  getState(): PersistedStateT | null
  setState(state: PersistedStateT): void
}

function currentState(deps: ProjectCatalogDeps): PersistedStateT | null {
  return deps.getState() ?? loadWorkingState(deps.userDataDir())
}

/** Prefs reads the shell needs: recent dirs, top-level graphs, open a graph file. */
export function registerProjectCatalog(deps: ProjectCatalogDeps): void {
  ipcMain.handle('ultra:project-recent', () => currentState(deps)?.recentProjects ?? [])

  ipcMain.handle('ultra:project-open-recent', (_event, payload: unknown) => openRecentFromIpc(deps, payload))

  ipcMain.handle('ultra:graph-list', () => {
    try {
      const root = selectedProjectDir(currentState(deps))
      if (!root) return []
      return listTopLevelGraphs(root)
    } catch (err) {
      console.error('[project] graph list failed:', err)
      return []
    }
  })

  ipcMain.handle('ultra:graph-open', (_event, payload: unknown) => openGraphFromIpc(deps, payload))
}

/** IPC body for `ultra:project-open-recent`. A payload that fails TypeBox is refused. */
export function openRecentFromIpc(deps: ProjectCatalogDeps, payload: unknown): string | null {
  if (!Value.Check(RecentProjectPath, payload)) return null
  try {
    const next = openRecentProject(deps.userDataDir(), currentState(deps), payload)
    const dir = selectedProjectDir(next)
    if (!next || !dir) return null
    deps.setState(next)
    return dir
  } catch (err) {
    console.error('[project] open recent failed:', err)
    return null
  }
}

/** IPC body for `ultra:graph-open`. A payload that fails TypeBox is refused. */
export function openGraphFromIpc(deps: ProjectCatalogDeps, payload: unknown): string | null {
  if (!Value.Check(GraphOpenName, payload)) return null
  try {
    const next = openGraphFile(deps.userDataDir(), currentState(deps), payload)
    if (!next?.open) return null
    deps.setState(next)
    return next.open.graphFile
  } catch (err) {
    console.error('[project] graph open failed:', err)
    return null
  }
}
