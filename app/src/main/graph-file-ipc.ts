import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { ipcMain } from 'electron'
import { canvasGraphRefusal, type CanvasGraphT } from '@shared/contracts/graph'
import { emptyGraphForFolder, readGraphFile, writeGraphFile } from './graph-file'
import { selectedProjectDir, type PersistedStateT } from './persistence'
import { listTopLevelGraphs, loadWorkingState, openGraphFile } from './project-catalog'
import { GraphOpenName, type ProjectCatalogDeps } from './project-catalog-ipc'

const EnsurePayload = Type.Object({}, { additionalProperties: false })

export type GraphReadResult = CanvasGraphT | { refused: string }
export type GraphEnsureResult = { name: string; graph: CanvasGraphT } | { refused: string; name?: string }

function currentState(deps: ProjectCatalogDeps): PersistedStateT | null {
  return deps.getState() ?? loadWorkingState(deps.userDataDir())
}

export function readGraphFromIpc(deps: ProjectCatalogDeps, payload: unknown): GraphReadResult {
  if (!Value.Check(GraphOpenName, payload)) return { refused: 'graph name is not a top-level .graph file' }
  const state = currentState(deps)
  const root = selectedProjectDir(state)
  if (!root) return { refused: 'no project is open' }
  return readGraphFile(root, payload)
}

/** Writes only `prefs.open.graphFile`. The renderer does not choose the path. */
export function writeGraphFromIpc(deps: ProjectCatalogDeps, payload: unknown): { ok: true } | { refused: string } {
  const reason = canvasGraphRefusal(payload)
  if (reason) return { refused: reason }
  const state = currentState(deps)
  const root = selectedProjectDir(state)
  const name = state?.open?.graphFile
  if (!root || !name || state?.open?.projectPath !== root) return { refused: 'no graph file is open' }
  return writeGraphFile(root, name, payload)
}

export function ensureGraphFromIpc(deps: ProjectCatalogDeps, payload: unknown): GraphEnsureResult {
  if (payload !== undefined && payload !== null && !Value.Check(EnsurePayload, payload)) {
    return { refused: 'invalid ensure payload' }
  }
  const state = currentState(deps)
  const root = selectedProjectDir(state)
  if (!root) return { refused: 'no project is open' }
  const names = listTopLevelGraphs(root)
  if (names.length === 0) {
    const created = emptyGraphForFolder(root)
    const wrote = writeGraphFile(root, created.name, created.graph)
    if ('refused' in wrote) return wrote
    const next = openGraphFile(deps.userDataDir(), state, created.name)
    if (!next) return { refused: 'could not record the new graph' }
    deps.setState(next)
    return created
  }
  const preferred = state?.open?.projectPath === root ? state?.open.graphFile : undefined
  const name = preferred && names.includes(preferred) ? preferred : names[0]!
  const next = openGraphFile(deps.userDataDir(), state, name)
  if (next) deps.setState(next)
  const read = readGraphFile(root, name)
  if ('refused' in read) return { refused: read.refused, name }
  return { name, graph: read }
}

export function registerGraphFiles(deps: ProjectCatalogDeps): void {
  ipcMain.handle('ultra:graph-read', (_event, payload: unknown) => readGraphFromIpc(deps, payload))
  ipcMain.handle('ultra:graph-ensure', (_event, payload: unknown) => ensureGraphFromIpc(deps, payload))
  ipcMain.on('ultra:graph-write', (event, payload: unknown) => {
    const result = writeGraphFromIpc(deps, payload)
    if ('refused' in result) event.sender.send('ultra:graph-refused', result.refused)
  })
}
