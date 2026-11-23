import { graphStore } from './graph-store'
import { projectStore } from './project-store'

function isRefusal(value: unknown): value is { refused: string } {
  return !!value && typeof value === 'object' && typeof (value as { refused?: unknown }).refused === 'string'
}

function applyGraphResult(result: unknown): void {
  if (isRefusal(result)) {
    graphStore.holdFile()
    graphStore.setLastError(result.refused)
    return
  }
  if (!graphStore.replaceCanvas(result)) {
    graphStore.holdFile()
    return
  }
  graphStore.releaseFile()
}

/** Read `prefs.open.graphFile`. A refusal stays on lastError and keeps the editing copy. */
export async function readOpenGraph(): Promise<void> {
  const name = projectStore.graphFile
  const read = window.ultra?.graph?.read
  if (!name || !read) return
  graphStore.holdFile()
  try {
    applyGraphResult(await read(name))
  } catch (err) {
    console.error('[graph] read failed:', err)
    graphStore.setLastError('graph read failed')
  }
}

function graphName(result: unknown): string | null {
  if (!result || typeof result !== 'object') return null
  const name = (result as { name?: unknown }).name
  return typeof name === 'string' ? name : null
}

/** Create a graph when the project has none, or open prefs / the first sorted name.
 *  Main returns `{ name, graph }` on success. The canvas is `graph`, not the wrapper. */
export async function ensureOpenGraph(): Promise<void> {
  const ensure = window.ultra?.graph?.ensure
  if (!ensure || !projectStore.path) return
  graphStore.holdFile()
  try {
    const result: unknown = await ensure()
    const name = graphName(result)
    if (name) projectStore.setGraphFile(name)
    if (isRefusal(result)) {
      graphStore.setLastError(result.refused)
      return
    }
    const graph = result && typeof result === 'object' ? (result as { graph?: unknown }).graph : undefined
    applyGraphResult(graph)
  } catch (err) {
    console.error('[graph] ensure failed:', err)
    graphStore.setLastError('graph ensure failed')
  }
}
