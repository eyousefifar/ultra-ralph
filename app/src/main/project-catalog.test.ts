import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { graphStore } from '../renderer/src/stores/graph-store'
import { hydratePersistedState } from '../renderer/src/stores/persistence'
import { projectStore } from '../renderer/src/stores/project-store'
import { ensureGraphFromIpc, readGraphFromIpc } from './graph-file-ipc'
import type { PersistedStateT } from './persistence'
import {
  listTopLevelGraphs,
  loadWorkingState,
  openGraphFile,
  openRecentProject,
  rememberSelectedProject,
  withSingleGraphOpen,
} from './project-catalog'

function tmp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

describe('project catalog', () => {
  it('lists only top-level regular *.graph files', () => {
    const root = tmp('ultra-graphs-')
    fs.writeFileSync(path.join(root, 'b.graph'), '{}')
    fs.writeFileSync(path.join(root, 'a.graph'), '{}')
    fs.writeFileSync(path.join(root, 'notes.md'), '#')
    fs.mkdirSync(path.join(root, 'nested'))
    fs.writeFileSync(path.join(root, 'nested', 'hidden.graph'), '{}')
    fs.mkdirSync(path.join(root, 'node_modules'))
    fs.writeFileSync(path.join(root, 'node_modules', 'skip.graph'), '{}')
    fs.symlinkSync(path.join(root, 'a.graph'), path.join(root, 'link.graph'))
    expect(listTopLevelGraphs(root)).toEqual(['a.graph', 'b.graph'])
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('opens the single top-level graph on a version-1 prefs file and otherwise does not', () => {
    const root = tmp('ultra-one-graph-')
    const only = path.join(root, 'only.graph')
    const canvas = '{"version":2,"name":"only"}'
    fs.writeFileSync(only, canvas)
    const legacy = {
      version: 1 as const,
      projectPath: root,
      skills: [{ id: 'skill-a' }],
      graph: { nodes: [{ id: 'node-old', label: 'from prefs' }] },
      attachments: { 'node-old': [] },
      budgets: { 'node-old': 40 },
      prompts: [],
      retained: { runId: 'run-abc', summary: 'diff' },
    }
    const opened = withSingleGraphOpen(legacy)
    expect(opened.version).toBe(2)
    expect(opened.open).toEqual({ projectPath: root, graphFile: 'only.graph' })
    expect(opened).not.toHaveProperty('projectPath')
    expect(opened).not.toHaveProperty('skills')
    expect(opened).not.toHaveProperty('graph')
    expect(fs.readdirSync(root)).toEqual(['only.graph'])
    expect(fs.readFileSync(only, 'utf8')).toBe(canvas)
    const kept = withSingleGraphOpen({ ...legacy, open: { projectPath: root, graphFile: 'kept.graph' } })
    expect(kept.version).toBe(2)
    expect(kept.open?.graphFile).toBe('kept.graph')
    expect(kept).not.toHaveProperty('skills')
    fs.writeFileSync(path.join(root, 'second.graph'), '{}')
    const many = withSingleGraphOpen(legacy)
    expect(many.open).toBeUndefined()
    expect(many.version).toBe(2)
    expect(fs.readFileSync(only, 'utf8')).toBe(canvas)
    const empty = tmp('ultra-no-graph-')
    const none = withSingleGraphOpen({ version: 1 as const, projectPath: empty, graph: { nodes: [{ id: 'node-old' }] } })
    expect(none.open).toBeUndefined()
    expect(fs.readdirSync(empty)).toEqual([])
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(empty, { recursive: true, force: true })
  })

  it('launch hydrates one existing graph and does not create or choose when there are zero or many', async () => {
    const disk = {
      version: 2,
      name: 'only',
      authoredVersion: 0,
      order: ['node-disk'],
      nodes: [
        {
          id: 'node-disk',
          label: 'Disk',
          agent: 'zcode',
          model: '',
          md: 'disk.md',
          purpose: 'From the file.',
          position: { x: 1, y: 2 },
        },
      ],
      edges: [],
    }
    const legacyGraph = { nodes: [{ id: 'node-prefs', label: 'from prefs' }] }

    const launch = async (legacy: Record<string, unknown>): Promise<void> => {
      const userData = tmp('ultra-launch-ud-')
      fs.writeFileSync(path.join(userData, 'ultra-state.json'), JSON.stringify(legacy))
      let state: PersistedStateT | null = null
      const deps = {
        userDataDir: () => userData,
        getState: () => state,
        setState: (next: PersistedStateT) => {
          state = next
        },
      }
      ;(window as unknown as { ultra: unknown }).ultra = {
        state: {
          load: async () => {
            state = loadWorkingState(userData)
            return state
          },
        },
        graph: {
          ensure: async () => ensureGraphFromIpc(deps, undefined),
          read: async (name: string) => readGraphFromIpc(deps, name),
        },
      }
      projectStore.setPath(null)
      projectStore.setGraphFile(null)
      graphStore.loadGraph({ nodes: [], edges: [] })
      await hydratePersistedState()
      fs.rmSync(userData, { recursive: true, force: true })
    }

    const empty = tmp('ultra-launch-none-')
    await launch({ version: 1, projectPath: empty, graph: legacyGraph, skills: [{ id: 'skill-a' }] })
    expect(projectStore.graphFile).toBeNull()
    expect(fs.readdirSync(empty)).toEqual([])
    expect(graphStore.node('node-prefs')).toBeUndefined()

    const many = tmp('ultra-launch-many-')
    fs.writeFileSync(path.join(many, 'b.graph'), '{"kept":"b"}')
    fs.writeFileSync(path.join(many, 'a.graph'), '{"kept":"a"}')
    await launch({ version: 1, projectPath: many, graph: legacyGraph })
    expect(projectStore.graphFile).toBeNull()
    expect(fs.readdirSync(many).sort()).toEqual(['a.graph', 'b.graph'])
    expect(fs.readFileSync(path.join(many, 'a.graph'), 'utf8')).toBe('{"kept":"a"}')

    const one = tmp('ultra-launch-one-')
    const only = path.join(one, 'only.graph')
    const bytes = JSON.stringify(disk)
    fs.writeFileSync(only, bytes)
    await launch({ version: 1, projectPath: one, graph: legacyGraph, budgets: { 'node-prefs': 9 } })
    expect(projectStore.graphFile).toBe('only.graph')
    expect(fs.readFileSync(only, 'utf8')).toBe(bytes)
    expect(fs.readdirSync(one)).toEqual(['only.graph'])
    expect(graphStore.node('node-disk')?.label).toBe('Disk')
    expect(graphStore.node('node-prefs')).toBeUndefined()

    fs.rmSync(empty, { recursive: true, force: true })
    fs.rmSync(many, { recursive: true, force: true })
    fs.rmSync(one, { recursive: true, force: true })
    projectStore.setPath(null)
    projectStore.setGraphFile(null)
  })

  it('prepends a selected project, caps at 8, and drops the open graph when the project changes', () => {
    const userData = tmp('ultra-recent-')
    const first = rememberSelectedProject(userData, null, '/tmp/one')
    expect(first.recentProjects).toEqual(['/tmp/one'])
    const withGraph: PersistedStateT = {
      ...first,
      open: { projectPath: '/tmp/one', graphFile: 'one.graph' },
    }
    const again = rememberSelectedProject(userData, withGraph, '/tmp/one')
    expect(again.open?.graphFile).toBe('one.graph')
    expect(again.recentProjects).toEqual(['/tmp/one'])
    let current = again
    for (let i = 2; i <= 10; i++) current = rememberSelectedProject(userData, current, `/tmp/p${i}`)
    expect(current.recentProjects).toHaveLength(8)
    expect(current.recentProjects?.[0]).toBe('/tmp/p10')
    expect(current.recentProjects).not.toContain('/tmp/one')
    expect(current.open).toBeUndefined()
    fs.rmSync(userData, { recursive: true, force: true })
  })

  it('opens a recent directory and refuses a path that was not stored', () => {
    const userData = tmp('ultra-open-recent-')
    const project = tmp('ultra-open-recent-proj-')
    const stored = rememberSelectedProject(userData, null, project)
    const opened = openRecentProject(userData, stored, project)
    expect(opened?.recentProjects[0]).toBe(project)
    expect(opened).not.toHaveProperty('projectPath')
    expect(openRecentProject(userData, stored, path.join(project, 'nope'))).toBeNull()
    fs.rmSync(userData, { recursive: true, force: true })
    fs.rmSync(project, { recursive: true, force: true })
  })

  it('records the graph name main wrote and refuses traversal, symlinks, and missing files', () => {
    const userData = tmp('ultra-graph-open-')
    const project = tmp('ultra-graph-open-proj-')
    fs.writeFileSync(path.join(project, 'pipe.graph'), '{}')
    fs.symlinkSync(path.join(project, 'pipe.graph'), path.join(project, 'link.graph'))
    const state = rememberSelectedProject(userData, null, project)
    const opened = openGraphFile(userData, state, 'pipe.graph')
    expect(opened?.open).toEqual({ projectPath: project, graphFile: 'pipe.graph' })
    expect(openGraphFile(userData, state, '../pipe.graph')).toBeNull()
    expect(openGraphFile(userData, state, 'link.graph')).toBeNull()
    expect(openGraphFile(userData, state, 'missing.graph')).toBeNull()
    fs.rmSync(userData, { recursive: true, force: true })
    fs.rmSync(project, { recursive: true, force: true })
  })
})
