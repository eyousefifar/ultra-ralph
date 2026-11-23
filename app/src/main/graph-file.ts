import fs from 'node:fs'
import path from 'node:path'
import { type CanvasGraphT, canvasGraphRefusal, emptyCanvasGraph } from '@shared/contracts/graph'
import { isPlainDirectory, isSafeGraphName } from './project-catalog'

const MAX_GRAPH_BYTES = 1_000_000

/** Resolved path of a top-level graph. Refuses symlinks and paths that leave the project. */
export function graphDestination(root: string, name: string): string | null {
  if (!isSafeGraphName(name) || !isPlainDirectory(root)) return null
  let rootReal: string
  try {
    rootReal = fs.realpathSync(root)
  } catch {
    return null
  }
  const full = path.join(rootReal, name)
  if (path.dirname(full) !== rootReal) return null
  if (!fs.existsSync(full)) return full
  try {
    const fileStat = fs.lstatSync(full)
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) return null
    const fileReal = fs.realpathSync(full)
    const prefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep
    if (!fileReal.startsWith(prefix)) return null
    return full
  } catch {
    return null
  }
}

export function readGraphFile(root: string, name: string): CanvasGraphT | { refused: string } {
  const dest = graphDestination(root, name)
  if (!dest || !fs.existsSync(dest)) return { refused: 'graph file is not in the project' }
  let text: string
  try {
    const stat = fs.lstatSync(dest)
    if (stat.isSymbolicLink() || !stat.isFile()) return { refused: 'graph file is not a regular file' }
    if (stat.size > MAX_GRAPH_BYTES) return { refused: 'graph file is too large' }
    text = fs.readFileSync(dest, 'utf8')
  } catch {
    return { refused: 'graph file could not be read' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { refused: 'graph file is not valid JSON' }
  }
  const reason = canvasGraphRefusal(parsed)
  if (reason) return { refused: reason }
  return parsed as CanvasGraphT
}

/** Atomic write: temp + fsync + rename. A refusal writes nothing. */
export function writeGraphFile(root: string, name: string, graph: unknown): { ok: true } | { refused: string } {
  const reason = canvasGraphRefusal(graph)
  if (reason) return { refused: reason }
  const dest = graphDestination(root, name)
  if (!dest) return { refused: 'graph path is not a regular file inside the project' }
  const tmp = `${dest}.tmp`
  const data = JSON.stringify(graph, null, 2)
  const fd = fs.openSync(tmp, 'w')
  try {
    fs.writeFileSync(fd, data, 'utf8')
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, dest)
  return { ok: true }
}

export function emptyGraphForFolder(root: string): { name: string; graph: CanvasGraphT } {
  const base = path.basename(root).replace(/[/\\]/g, '').slice(0, 74) || 'graph'
  const candidate = `${base}.graph`
  const name = isSafeGraphName(candidate) ? candidate : 'graph.graph'
  return { name, graph: emptyCanvasGraph(base) }
}
