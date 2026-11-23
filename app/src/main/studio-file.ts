import fs from 'node:fs'
import path from 'node:path'
import { Value } from '@sinclair/typebox/value'
import { ipcMain } from 'electron'
import { StudioFile, type StudioFileT } from '../shared/contracts/studio'
import { graphDestination } from './graph-file'
import { selectedProjectDir } from './persistence'
import { loadWorkingState } from './project-catalog'
import type { ProjectCatalogDeps } from './project-catalog-ipc'

function openGraph(deps: ProjectCatalogDeps): { root: string; name: string } | null {
  const state = deps.getState() ?? loadWorkingState(deps.userDataDir())
  const root = selectedProjectDir(state)
  const name = state?.open?.graphFile
  if (!root || !name || state?.open?.projectPath !== root) return null
  return { root, name }
}

/** `<graph-basename>.studio.json` beside the open graph. Refuses a symlink. */
export function studioDestination(root: string, graphName: string): string | null {
  if (!graphName.endsWith('.graph')) return null
  const graph = graphDestination(root, graphName)
  if (!graph) return null
  const dest = `${graph.slice(0, -'.graph'.length)}.studio.json`
  if (path.dirname(dest) !== path.dirname(graph)) return null
  if (!fs.existsSync(dest)) return dest
  try {
    const stat = fs.lstatSync(dest)
    if (stat.isSymbolicLink() || !stat.isFile()) return null
    return dest
  } catch {
    return null
  }
}

export function readStudioFile(root: string, graphName: string): { file: StudioFileT } | { refused: string } {
  const dest = studioDestination(root, graphName)
  if (!dest) return { refused: 'studio file is not a regular file beside the graph' }
  if (!fs.existsSync(dest)) return { file: { version: 1, agents: {} } }
  let text: string
  try {
    const stat = fs.lstatSync(dest)
    if (stat.isSymbolicLink() || !stat.isFile()) return { refused: 'studio file is not a regular file' }
    text = fs.readFileSync(dest, 'utf8')
  } catch {
    return { refused: 'studio file could not be read' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { refused: 'studio file is not valid JSON' }
  }
  if (!Value.Check(StudioFile, parsed)) return { refused: 'studio file does not match the contract' }
  return { file: parsed }
}

/** Atomic temp + fsync + rename. An invalid payload writes nothing. */
export function writeStudioFile(root: string, graphName: string, payload: unknown): { ok: true } | { refused: string } {
  if (!Value.Check(StudioFile, payload)) return { refused: 'studio file does not match the contract' }
  const dest = studioDestination(root, graphName)
  if (!dest) return { refused: 'studio file is not a regular file beside the graph' }
  const tmp = `${dest}.tmp`
  const fd = fs.openSync(tmp, 'w')
  try {
    fs.writeFileSync(fd, JSON.stringify(payload), 'utf8')
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, dest)
  return { ok: true }
}

export function registerStudioFiles(deps: ProjectCatalogDeps): void {
  ipcMain.handle('ultra:studio-read', () => {
    const open = openGraph(deps)
    if (!open) return { refused: 'no graph file is open' }
    return readStudioFile(open.root, open.name)
  })
  ipcMain.on('ultra:studio-write', (event, payload: unknown) => {
    const open = openGraph(deps)
    const result = open ? writeStudioFile(open.root, open.name, payload) : { refused: 'no graph file is open' }
    if ('refused' in result) event.sender.send('ultra:studio-session', { kind: 'text', text: result.refused })
  })
}
