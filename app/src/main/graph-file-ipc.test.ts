import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { Value } from '@sinclair/typebox/value'
import { CanvasGraph, emptyCanvasGraph, type CanvasGraphT } from '@shared/contracts/graph'
import { ensureGraphFromIpc, readGraphFromIpc, writeGraphFromIpc, type GraphEnsureResult } from './graph-file-ipc'
import type { ProjectCatalogDeps } from './project-catalog-ipc'
import { rememberSelectedProject } from './project-catalog'
import type { PersistedStateT } from './persistence'

function tmp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function depsFor(state: PersistedStateT | null): ProjectCatalogDeps & { writes: PersistedStateT[] } {
  const writes: PersistedStateT[] = []
  const dir = tmp('ultra-graph-ud-')
  return {
    writes,
    userDataDir: () => dir,
    getState: () => state,
    setState: (next) => {
      writes.push(next)
      state = next
    },
  }
}

function agentGraph(name: string): CanvasGraphT {
  return {
    version: 2,
    name,
    authoredVersion: 0,
    order: ['node-a'],
    nodes: [
      {
        id: 'node-a',
        label: 'A',
        agent: 'zcode',
        model: '',
        md: 'a.md',
        purpose: 'One.',
        position: { x: 1, y: 2 },
      },
    ],
    edges: [],
  }
}

describe('graph file IPC', () => {
  it('TypeBox refuses a graph-read payload that is not a top-level name', () => {
    const project = tmp('ultra-graph-read-')
    const stored = rememberSelectedProject(tmp('ultra-graph-read-ud-'), null, project)
    const deps = depsFor(stored)
    expect(readGraphFromIpc(deps, '../secret.graph')).toEqual({ refused: 'graph name is not a top-level .graph file' })
    expect(readGraphFromIpc(deps, { name: 'notes.graph' })).toEqual({ refused: 'graph name is not a top-level .graph file' })
    fs.rmSync(project, { recursive: true, force: true })
  })

  it('refuses a version-1 graph file and does not rewrite it', () => {
    const project = tmp('ultra-graph-v1-')
    const file = path.join(project, 'old.graph')
    fs.writeFileSync(file, JSON.stringify({ version: 1, nodes: [{ id: 'node-a' }], edges: [] }))
    const before = fs.readFileSync(file)
    const stored = rememberSelectedProject(tmp('ultra-graph-v1-ud-'), null, project)
    const read = readGraphFromIpc(depsFor(stored), 'old.graph')
    expect(read).toMatchObject({ refused: expect.stringContaining('CanvasGraph') })
    expect(fs.readFileSync(file)).toEqual(before)
    fs.rmSync(project, { recursive: true, force: true })
  })

  it('refuses a write that fails Check or makes a self-loop, and leaves the file', () => {
    const project = tmp('ultra-graph-write-')
    const file = path.join(project, 'notes.graph')
    const original = emptyCanvasGraph('notes')
    fs.writeFileSync(file, JSON.stringify(original))
    const stored = rememberSelectedProject(tmp('ultra-graph-write-ud-'), null, project)
    const open: PersistedStateT = { ...stored, open: { projectPath: project, graphFile: 'notes.graph' } }
    const deps = depsFor(open)
    const extra = writeGraphFromIpc(deps, { ...agentGraph('notes'), path: project })
    expect(extra).toMatchObject({ refused: expect.stringContaining('CanvasGraph') })
    const loop = agentGraph('notes')
    loop.edges = [{ id: 'edge-loop', source: 'node-a', target: 'node-a' }]
    expect(writeGraphFromIpc(deps, loop)).toMatchObject({ refused: expect.stringContaining('feed itself') })
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(original)
    expect(writeGraphFromIpc(deps, agentGraph('notes'))).toEqual({ ok: true })
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as CanvasGraphT
    expect(Value.Check(CanvasGraph, saved)).toBe(true)
    expect(saved.nodes[0]?.label).toBe('A')
    expect(fs.existsSync(`${file}.tmp`)).toBe(false)
    fs.rmSync(project, { recursive: true, force: true })
  })

  it('creates a version-2 file when the project has none, and picks prefs or the first sorted name', () => {
    const project = tmp('ultra-graph-ensure-')
    const stored = rememberSelectedProject(tmp('ultra-graph-ensure-ud-'), null, project)
    const deps = depsFor(stored)
    expect(ensureGraphFromIpc(deps, { extra: true })).toEqual({ refused: 'invalid ensure payload' })
    expect(fs.readdirSync(project)).toEqual([])
    const created = ensureGraphFromIpc(deps, undefined) as GraphEnsureResult & { graph?: CanvasGraphT }
    expect(created).toMatchObject({ graph: { version: 2, authoredVersion: 0, nodes: [], edges: [], order: [] } })
    expect(fs.existsSync(path.join(project, created.name!))).toBe(true)

    const many = tmp('ultra-graph-many-')
    fs.writeFileSync(path.join(many, 'b.graph'), JSON.stringify(agentGraph('B')))
    fs.writeFileSync(path.join(many, 'a.graph'), JSON.stringify(agentGraph('A')))
    const manyState = rememberSelectedProject(tmp('ultra-graph-many-ud-'), null, many)
    const first = ensureGraphFromIpc(depsFor(manyState), null)
    expect(first).toMatchObject({ name: 'a.graph' })

    const preferred = depsFor({ ...manyState, open: { projectPath: many, graphFile: 'b.graph' } })
    expect(ensureGraphFromIpc(preferred, undefined)).toMatchObject({ name: 'b.graph' })
    fs.rmSync(project, { recursive: true, force: true })
    fs.rmSync(many, { recursive: true, force: true })
  })

  it('refuses a symlinked graph file', () => {
    const project = tmp('ultra-graph-link-')
    const real = path.join(project, 'real.graph')
    fs.writeFileSync(real, JSON.stringify(agentGraph('Real')))
    fs.symlinkSync(real, path.join(project, 'link.graph'))
    const stored = rememberSelectedProject(tmp('ultra-graph-link-ud-'), null, project)
    const read = readGraphFromIpc(depsFor(stored), 'link.graph')
    expect(read).toMatchObject({ refused: expect.stringContaining('not in the project') })
    fs.rmSync(project, { recursive: true, force: true })
  })
})
