import fs from 'node:fs'
import path from 'node:path'
import { Value } from '@sinclair/typebox/value'
import {
  normalizePrefs,
  PersistedState,
  readStateFile,
  saveState,
  selectedProjectDir,
  Version1Prefs,
  type PersistedStateT,
} from './persistence'

const MAX_GRAPH_LIST = 200
const MAX_RECENT = 8

/** A single top-level graph name: relative, no `..` segment, ends in `.graph`. */
export function isSafeGraphName(name: string): boolean {
  if (name.length < 1 || name.length > 255) return false
  if (name.includes('/') || name.includes('\\') || name.includes('\0')) return false
  if (name === '.' || name === '..') return false
  if (path.basename(name) !== name) return false
  return name.toLowerCase().endsWith('.graph')
}

export function isPlainDirectory(dir: string): boolean {
  try {
    const st = fs.lstatSync(dir)
    return !st.isSymbolicLink() && st.isDirectory()
  } catch {
    return false
  }
}

/** lstat the file, refuse a symlink, and keep the real path under the project root. */
function isRegularFileInside(root: string, full: string): boolean {
  const name = path.basename(full)
  if (!isSafeGraphName(name)) return false
  if (path.resolve(full) !== path.resolve(root, name)) return false
  try {
    const rootStat = fs.lstatSync(root)
    const fileStat = fs.lstatSync(full)
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return false
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) return false
    const rootReal = fs.realpathSync(root)
    const fileReal = fs.realpathSync(full)
    const prefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep
    return fileReal.startsWith(prefix)
  } catch {
    return false
  }
}

/** Top-level `*.graph` names. Non-recursive, symlink-refusing, capped at 200. */
export function listTopLevelGraphs(root: string): string[] {
  if (!isPlainDirectory(root)) return []
  let entries: string[]
  try {
    entries = fs.readdirSync(root)
  } catch {
    return []
  }
  const names: string[] = []
  for (const name of entries) {
    if (name === 'node_modules') continue
    if (!isSafeGraphName(name)) continue
    if (!isRegularFileInside(root, path.join(root, name))) continue
    names.push(name)
  }
  names.sort((a, b) => a.localeCompare(b))
  return names.slice(0, MAX_GRAPH_LIST)
}

/**
 * Version-1 launch rule. A version-2 envelope is returned unchanged.
 * A version-1 file with `projectPath` and exactly one top-level `*.graph` opens
 * that graph. Zero or many graphs leave `open` unset. Nothing is written, and
 * the old canvas is not copied into a `.graph` file.
 */
export function withSingleGraphOpen(input: unknown): PersistedStateT {
  if (Value.Check(PersistedState, input)) return input
  const base = normalizePrefs(input)
  if (!Value.Check(Version1Prefs, input)) return base
  if (base.open) {
    const dir = base.open.projectPath
    return {
      ...base,
      recentProjects: [dir, ...base.recentProjects.filter((p) => p !== dir)].slice(0, MAX_RECENT),
      open: base.open,
    }
  }
  const projectPath = input.projectPath
  if (!projectPath) return base
  const recentProjects = [projectPath, ...base.recentProjects.filter((p) => p !== projectPath)].slice(0, MAX_RECENT)
  const graphs = listTopLevelGraphs(projectPath)
  if (graphs.length !== 1) return { ...base, recentProjects }
  return { ...base, recentProjects, open: { projectPath, graphFile: graphs[0]! } }
}

/** Version 2 from disk. A version-1 file is only an input to the launch rule. */
export function loadWorkingState(userDataDir: string): PersistedStateT | null {
  const parsed = readStateFile(userDataDir)
  if (parsed == null) return null
  if (Value.Check(PersistedState, parsed)) return parsed
  if (!Value.Check(Version1Prefs, parsed)) return null
  return withSingleGraphOpen(parsed)
}

/** Prepend `dir` to recent projects (max 8). Drop the open graph when the project changed. */
export function rememberSelectedProject(userDataDir: string, current: unknown, dir: string): PersistedStateT {
  const base = normalizePrefs(current ?? loadWorkingState(userDataDir) ?? { version: 2, recentProjects: [] })
  const recentProjects = [dir, ...base.recentProjects.filter((p) => p !== dir)].slice(0, MAX_RECENT)
  const keepOpen = base.open?.projectPath === dir ? base.open : undefined
  const next: PersistedStateT = { version: 2, recentProjects }
  if (keepOpen) next.open = keepOpen
  if (base.memory) next.memory = base.memory
  if (base.runs) next.runs = base.runs
  saveState(userDataDir, next)
  return next
}

/** Switch to a directory that project-select already stored. Refuses anything else. */
export function openRecentProject(
  userDataDir: string,
  current: PersistedStateT | null,
  dir: unknown,
): PersistedStateT | null {
  if (typeof dir !== 'string' || dir.trim() === '') return null
  const state = current ? normalizePrefs(current) : loadWorkingState(userDataDir)
  if (!(state?.recentProjects ?? []).includes(dir)) return null
  if (!isPlainDirectory(dir)) return null
  return rememberSelectedProject(userDataDir, state, dir)
}

/**
 * Record `prefs.open.graphFile` for a top-level graph in the open project.
 * The graph editor (02-graph) reads the file; this only stores the name main wrote.
 */
export function openGraphFile(
  userDataDir: string,
  state: PersistedStateT | null,
  name: unknown,
): PersistedStateT | null {
  const clean = state ? normalizePrefs(state) : null
  const root = selectedProjectDir(clean)
  if (!root) return null
  if (typeof name !== 'string' || !isSafeGraphName(name)) return null
  if (!isRegularFileInside(root, path.join(root, name))) return null
  const next: PersistedStateT = {
    ...clean!,
    open: { projectPath: root, graphFile: name },
  }
  saveState(userDataDir, next)
  return next
}
