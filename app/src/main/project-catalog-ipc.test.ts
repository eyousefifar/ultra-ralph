import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Value } from '@sinclair/typebox/value'
import { describe, expect, it } from 'vitest'
import {
  GraphOpenName,
  RecentProjectPath,
  openGraphFromIpc,
  openRecentFromIpc,
  type ProjectCatalogDeps,
} from './project-catalog-ipc'
import type { PersistedStateT as State } from './persistence'
import { rememberSelectedProject } from './project-catalog'

function tmp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function depsFor(state: State | null): ProjectCatalogDeps & { writes: State[]; dir: string } {
  const writes: State[] = []
  const dir = tmp('ultra-ipc-ud-')
  return {
    writes,
    dir,
    userDataDir: () => dir,
    getState: () => state,
    setState: (next) => {
      writes.push(next)
    },
  }
}

describe('project catalog IPC payloads', () => {
  it('TypeBox refuses a recent-project payload that is not a stored path string', () => {
    expect(Value.Check(RecentProjectPath, '/tmp/content-pipeline')).toBe(true)
    expect(Value.Check(RecentProjectPath, '')).toBe(false)
    expect(Value.Check(RecentProjectPath, 'x'.repeat(4097))).toBe(false)
    expect(Value.Check(RecentProjectPath, { dir: '/tmp/content-pipeline' })).toBe(false)
    expect(Value.Check(RecentProjectPath, null)).toBe(false)
    expect(Value.Check(RecentProjectPath, 1)).toBe(false)

    const project = tmp('ultra-ipc-recent-')
    const storedDir = tmp('ultra-ipc-recent-ud-')
    const stored = rememberSelectedProject(storedDir, null, project)
    const deps = depsFor(stored)
    expect(openRecentFromIpc(deps, { dir: project })).toBeNull()
    expect(openRecentFromIpc(deps, '')).toBeNull()
    expect(openRecentFromIpc(deps, null)).toBeNull()
    expect(deps.writes).toEqual([])
    expect(openRecentFromIpc(deps, project)).toBe(project)
    expect(deps.writes).toHaveLength(1)
    fs.rmSync(project, { recursive: true, force: true })
    fs.rmSync(storedDir, { recursive: true, force: true })
    fs.rmSync(deps.dir, { recursive: true, force: true })
  })

  it('TypeBox refuses a graph-open payload that is not a top-level graph name', () => {
    expect(Value.Check(GraphOpenName, 'notes.graph')).toBe(true)
    expect(Value.Check(GraphOpenName, 'Notes.GRAPH')).toBe(true)
    expect(Value.Check(GraphOpenName, 'my file.graph')).toBe(true)
    expect(Value.Check(GraphOpenName, '../notes.graph')).toBe(false)
    expect(Value.Check(GraphOpenName, 'nested/notes.graph')).toBe(false)
    expect(Value.Check(GraphOpenName, 'notes.md')).toBe(false)
    expect(Value.Check(GraphOpenName, '')).toBe(false)
    expect(Value.Check(GraphOpenName, { name: 'notes.graph' })).toBe(false)
    expect(Value.Check(GraphOpenName, 'notes.graph\0')).toBe(false)

    const userData = tmp('ultra-ipc-graph-ud-')
    const project = tmp('ultra-ipc-graph-')
    fs.writeFileSync(path.join(project, 'pipe.graph'), '{}')
    const stored = rememberSelectedProject(userData, null, project)
    const deps = depsFor(stored)
    expect(openGraphFromIpc(deps, '../pipe.graph')).toBeNull()
    expect(openGraphFromIpc(deps, { name: 'pipe.graph' })).toBeNull()
    expect(openGraphFromIpc(deps, 'nested/pipe.graph')).toBeNull()
    expect(deps.writes).toEqual([])
    expect(openGraphFromIpc(deps, 'pipe.graph')).toBe('pipe.graph')
    expect(deps.writes[0]?.open).toEqual({ projectPath: project, graphFile: 'pipe.graph' })
    fs.rmSync(userData, { recursive: true, force: true })
    fs.rmSync(project, { recursive: true, force: true })
    fs.rmSync(deps.dir, { recursive: true, force: true })
  })
})
