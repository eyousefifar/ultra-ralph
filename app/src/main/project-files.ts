import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { ipcMain } from 'electron'
import { ProjectReadRequest, ProjectWriteRequest } from '../shared/contracts/project-file'
import { deleteMarkdown, listMarkdown, readMarkdown, writeMarkdown } from '../shared/studio/project-files'
import { selectedProjectDir } from './persistence'
import { loadWorkingState } from './project-catalog'
import type { ProjectCatalogDeps } from './project-catalog-ipc'

const EmptyPayload = Type.Object({}, { additionalProperties: false })

function projectRoot(deps: ProjectCatalogDeps): string | null {
  const state = deps.getState() ?? loadWorkingState(deps.userDataDir())
  const root = selectedProjectDir(state)
  return typeof root === 'string' && root !== '' ? root : null
}

export function registerProjectFiles(deps: ProjectCatalogDeps): void {
  ipcMain.handle('ultra:project-list', (_event, payload: unknown) => {
    if (payload !== undefined && payload !== null && !Value.Check(EmptyPayload, payload)) {
      return { refused: 'invalid list request' }
    }
    const root = projectRoot(deps)
    if (!root) return { refused: 'no project is open' }
    return { paths: listMarkdown(root) }
  })
  ipcMain.handle('ultra:project-read', (_event, payload: unknown) => {
    if (!Value.Check(ProjectReadRequest, payload)) return { path: '', reason: 'invalid read request' }
    const root = projectRoot(deps)
    if (!root) return { path: payload.path, reason: 'no project is open' }
    return readMarkdown(root, payload.path)
  })
  ipcMain.handle('ultra:project-write', (_event, payload: unknown) => {
    if (!Value.Check(ProjectWriteRequest, payload)) return { path: '', reason: 'invalid write request' }
    const root = projectRoot(deps)
    if (!root) return { path: payload.path, reason: 'no project is open' }
    return writeMarkdown(root, payload.path, payload.text, payload.createOnly === true)
  })
  ipcMain.handle('ultra:project-delete', (_event, payload: unknown) => {
    if (!Value.Check(ProjectReadRequest, payload)) return { path: '', reason: 'invalid delete request' }
    const root = projectRoot(deps)
    if (!root) return { path: payload.path, reason: 'no project is open' }
    return deleteMarkdown(root, payload.path)
  })
}
