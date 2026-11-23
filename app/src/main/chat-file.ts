import fs from 'node:fs'
import path from 'node:path'
import { Value } from '@sinclair/typebox/value'
import { ipcMain } from 'electron'
import { ChatFile, type ChatFileT } from '../shared/contracts/chat'
import { graphDestination } from './graph-file'
import { selectedProjectDir } from './persistence'
import { loadWorkingState } from './project-catalog'
import type { ProjectCatalogDeps } from './project-catalog-ipc'

const MAX_CHAT_BYTES = 200_000

function openGraph(deps: ProjectCatalogDeps): { root: string; name: string } | null {
  const state = deps.getState() ?? loadWorkingState(deps.userDataDir())
  const root = selectedProjectDir(state)
  const name = state?.open?.graphFile
  if (!root || !name || state?.open?.projectPath !== root) return null
  return { root, name }
}

/** `<graph-basename>.chat.json` beside the open graph. Refuses a symlink. */
export function chatDestination(root: string, graphName: string): string | null {
  if (!graphName.endsWith('.graph')) return null
  const graph = graphDestination(root, graphName)
  if (!graph) return null
  const dest = `${graph.slice(0, -'.graph'.length)}.chat.json`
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

export function emptyChatFile(): ChatFileT {
  return { version: 1, active: 'c-new', threads: [{ id: 'c-new', messages: [] }] }
}

export function readChatFile(root: string, graphName: string): ChatFileT {
  const dest = chatDestination(root, graphName)
  if (!dest || !fs.existsSync(dest)) return emptyChatFile()
  try {
    const stat = fs.lstatSync(dest)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_CHAT_BYTES) return emptyChatFile()
    const parsed: unknown = JSON.parse(fs.readFileSync(dest, 'utf8'))
    if (!Value.Check(ChatFile, parsed)) return emptyChatFile()
    return parsed
  } catch {
    return emptyChatFile()
  }
}

export function writeChatFile(root: string, graphName: string, payload: unknown): { ok: true } | { refused: string } {
  if (!Value.Check(ChatFile, payload)) return { refused: 'chat file does not match the contract' }
  const text = JSON.stringify(payload)
  if (Buffer.byteLength(text, 'utf8') > MAX_CHAT_BYTES) return { refused: 'chat file is too large' }
  const dest = chatDestination(root, graphName)
  if (!dest) return { refused: 'chat file is not a regular file beside the graph' }
  const tmp = `${dest}.tmp`
  const fd = fs.openSync(tmp, 'w')
  try {
    fs.writeFileSync(fd, text, 'utf8')
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, dest)
  return { ok: true }
}

export function registerChatFiles(deps: ProjectCatalogDeps): void {
  ipcMain.handle('ultra:chat-read', () => {
    const open = openGraph(deps)
    if (!open) return emptyChatFile()
    return readChatFile(open.root, open.name)
  })
  ipcMain.on('ultra:chat-write', (_event, payload: unknown) => {
    const open = openGraph(deps)
    if (!open) return
    writeChatFile(open.root, open.name, payload)
  })
}
