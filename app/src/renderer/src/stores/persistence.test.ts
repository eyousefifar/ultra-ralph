import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

// P8 review r14: renderer persistence must stay OFF the interaction hot path —
// a burst of mutations (e.g. a graph drag) produces exactly ONE debounced
// serialize+IPC after quiescence, and a pending snapshot flushes synchronously
// at beforeunload so the quit path cannot lose the debounce window's edits.
// (The global setup deletes window.ultra after each test, so the bridge is
// (re-)installed in beforeEach.)

const stateSave = vi.fn((_snapshot?: unknown) => {})
const stateFlushSync = vi.fn((_snapshot?: unknown) => true)

function installUltra(): void {
  ;(window as unknown as Record<string, unknown>).ultra = {
    flags: { test: true, mock: false, live: false, mockScript: null },
    config: { liveConfig: async () => ({ available: false }) },
    appearance: { sync: () => false, subscribe: () => () => {} },
    state: {
      load: vi.fn(async () => null),
      save: stateSave,
      flushSync: stateFlushSync,
    },
    setWindowBackground: () => {},
    library: { importFromDir: async () => ({ files: [], rejected: [] }) },
    run: { start: () => {}, ack: () => {}, cancel: () => {}, onEvent: () => () => {} },
    project: { select: async () => null },
  }
}

const { hydratePersistedState, watchPersistedState, snapshotPersistedState } = await import('./persistence')
const { forgeStore } = await import('./forge-store')
const { graphStore } = await import('./graph-store')
const { promptStore } = await import('./prompt-store')
const { projectStore } = await import('./project-store')
const { runStore } = await import('./run-store')

describe('watchPersistedState — burst coalescing (P8 review r14)', () => {
  beforeEach(() => {
    installUltra()
    projectStore.setPath(null)
    vi.useFakeTimers()
    stateSave.mockClear()
    stateFlushSync.mockClear()
  })

  it('a burst of mutations produces exactly ONE debounced save with the latest state', async () => {
    await hydratePersistedState()
    const dispose = watchPersistedState()

    for (let i = 0; i < 20; i++) {
      forgeStore.addSkill({ name: `burst ${i}`, content: `# burst ${i}\nbody` })
    }
    // nothing written before quiescence
    await vi.advanceTimersByTimeAsync(199)
    expect(stateSave).not.toHaveBeenCalled()
    // one write 200ms after the last mutation, carrying ALL 20 skills
    await vi.advanceTimersByTimeAsync(1)
    expect(stateSave).toHaveBeenCalledTimes(1)
    const snapshot = stateSave.mock.calls[0][0] as { skills: Array<{ name: string }> }
    expect(snapshot.skills).toHaveLength(20)

    dispose()
  })

  it('in-place mutations (attach, budget, label, version) each trigger a save (R15-01)', async () => {
    await hydratePersistedState()
    const dispose = watchPersistedState()

    // seed one node + one skill on disk
    forgeStore.addSkill({ name: 's1', content: '# s1' })
    forgeStore.addSkill({ name: 's2', content: '# s2' })
    forgeStore.attach('node-1', 'skill-s1', 'pinned')
    const writes: Array<{ savedState: unknown }> = []
    stateSave.mockImplementation((snapshot: unknown) => writes.push({ savedState: snapshot }))
    await vi.advanceTimersByTimeAsync(250)
    const baselineSaves = stateSave.mock.calls.length
    expect(baselineSaves).toBeGreaterThan(0)

    // each of these mutates IN PLACE — no slice reference changes
    forgeStore.attach('node-1', 'skill-s2', 'available') // attachment list grows
    await vi.advanceTimersByTimeAsync(250)
    expect(stateSave.mock.calls.length).toBe(baselineSaves + 1)

    forgeStore.setBudget('node-1', 777) // budget record written in place
    await vi.advanceTimersByTimeAsync(250)
    expect(stateSave.mock.calls.length).toBe(baselineSaves + 2)

    graphStore.bumpVersion() // authored version bumped in place
    await vi.advanceTimersByTimeAsync(250)
    expect(stateSave.mock.calls.length).toBe(baselineSaves + 3)

    dispose()
  })

  it('in-place fieldMap edits persist the new mapping', async () => {
    await hydratePersistedState()
    const dispose = watchPersistedState()
    try {
      graphStore.loadGraph({
        nodes: [
          {
            id: 'node-a',
            kind: 'agent',
            agent: 'zcode',
            label: 'A',
            position: { x: 0, y: 0 },
            inputs: [{ id: 'in', kind: 'json' }],
            output: { id: 'out', kind: 'json' },
          },
          {
            id: 'node-b',
            kind: 'agent',
            agent: 'codex',
            label: 'B',
            position: { x: 200, y: 0 },
            inputs: [{ id: 'in', kind: 'json' }],
            output: { id: 'out', kind: 'json' },
          },
        ],
        edges: [
          {
            id: 'edge-map',
            source: 'node-a',
            sourcePort: 'out',
            target: 'node-b',
            targetPort: 'in',
            kind: 'field-map',
            fieldMap: { summary: 'body' },
            onTheWire: 'json → json',
            runStatus: 'idle',
          },
        ],
      })
      await vi.advanceTimersByTimeAsync(250)
      const baselineSaves = stateSave.mock.calls.length
      expect(baselineSaves).toBeGreaterThan(0)

      const edge = graphStore.edges.get('edge-map')
      expect(edge?.fieldMap).toEqual({ summary: 'body' })
      edge!.fieldMap!.title = 'headline'

      await vi.advanceTimersByTimeAsync(250)
      expect(stateSave.mock.calls.length).toBe(baselineSaves + 1)
      const snapshot = stateSave.mock.calls[stateSave.mock.calls.length - 1][0] as {
        graph: { edges: Array<{ id: string; fieldMap?: Record<string, string> }> }
      }
      expect(snapshot.graph.edges.find((e) => e.id === 'edge-map')?.fieldMap).toEqual({
        summary: 'body',
        title: 'headline',
      })
    } finally {
      dispose()
    }
  })

  it('in-place model edits persist UNIQUE_MODEL_OMEGA', async () => {
    await hydratePersistedState()
    const dispose = watchPersistedState()
    try {
      graphStore.loadGraph({
        nodes: [
          {
            id: 'node-a',
            kind: 'agent',
            agent: 'zcode',
            label: 'A',
            position: { x: 0, y: 0 },
            inputs: [{ id: 'in', kind: 'json' }],
            output: { id: 'out', kind: 'json' },
          },
        ],
        edges: [],
      })
      await vi.advanceTimersByTimeAsync(250)
      const baselineSaves = stateSave.mock.calls.length
      expect(baselineSaves).toBeGreaterThan(0)

      graphStore.setNodeModel('node-a', 'UNIQUE_MODEL_OMEGA')

      await vi.advanceTimersByTimeAsync(250)
      expect(stateSave.mock.calls.length).toBe(baselineSaves + 1)
      const snapshot = stateSave.mock.calls[stateSave.mock.calls.length - 1][0] as {
        graph: { nodes: Array<{ id: string; model?: string }> }
      }
      expect(snapshot.graph.nodes.find((n) => n.id === 'node-a')?.model).toBe('UNIQUE_MODEL_OMEGA')
    } finally {
      dispose()
    }
  })

  it('in-place setNodePromptRef persists the prompt ref', async () => {
    await hydratePersistedState()
    const dispose = watchPersistedState()
    try {
      promptStore.resetForTest()
      graphStore.loadGraph({
        nodes: [
          {
            id: 'node-a',
            kind: 'agent',
            agent: 'zcode',
            label: 'A',
            position: { x: 0, y: 0 },
            inputs: [{ id: 'in', kind: 'json' }],
            output: { id: 'out', kind: 'json' },
          },
        ],
        edges: [],
      })
      await vi.advanceTimersByTimeAsync(250)
      const baselineSaves = stateSave.mock.calls.length
      expect(baselineSaves).toBeGreaterThan(0)

      graphStore.setNodePromptRef('node-a', 5)
      const frozen = promptStore.versions.find((v) => v.version === 5)
      expect(frozen?.label).toBe('frozen')

      await vi.advanceTimersByTimeAsync(250)
      expect(stateSave.mock.calls.length).toBe(baselineSaves + 1)
      const snapshot = stateSave.mock.calls[stateSave.mock.calls.length - 1][0] as {
        graph: { nodes: Array<{ id: string; promptRef?: { version: number; hash: string } }> }
      }
      expect(snapshot.graph.nodes.find((n) => n.id === 'node-a')?.promptRef).toEqual({
        version: 5,
        hash: frozen!.hash,
      })
    } finally {
      promptStore.resetForTest()
      dispose()
    }
  })

  it('a pending snapshot flushes synchronously at beforeunload', async () => {
    await hydratePersistedState()
    const dispose = watchPersistedState()

    forgeStore.addSkill({ name: 'pending skill', content: '# pending\nbody' })
    // quit path: beforeunload fires while the debounce timer is pending
    window.dispatchEvent(new Event('beforeunload'))
    expect(stateFlushSync).toHaveBeenCalledTimes(1)
    const snapshot = stateFlushSync.mock.calls[0][0] as { skills: Array<{ name: string }> }
    expect(snapshot.skills.some((s) => s.name === 'pending skill')).toBe(true)
    // the async save never fires for the flushed window
    await vi.advanceTimersByTimeAsync(1_000)
    expect(stateSave).not.toHaveBeenCalled()

    dispose()
  })
})

describe('persistence — project path', () => {
  beforeEach(() => {
    vi.useRealTimers()
    installUltra()
    projectStore.setPath(null)
  })

  afterEach(() => {
    projectStore.setPath(null)
    vi.useRealTimers()
  })

  it('hydrates projectPath into the project store and snapshots it back', async () => {
    window.ultra!.state.load = vi.fn(async () => ({
      version: 1,
      projectPath: '/tmp/content-pipeline',
    }))
    await hydratePersistedState()
    expect(projectStore.path).toBe('/tmp/content-pipeline')
    const snapshot = snapshotPersistedState() as { projectPath?: string }
    expect(snapshot.projectPath).toBe('/tmp/content-pipeline')
  })

  it('fingerprint includes project path so a selection is saved', async () => {
    vi.useFakeTimers()
    await hydratePersistedState()
    const dispose = watchPersistedState()
    await vi.advanceTimersByTimeAsync(250)
    const baseline = stateSave.mock.calls.length
    projectStore.setPath('/tmp/fingerprint-project')
    await vi.advanceTimersByTimeAsync(250)
    expect(stateSave.mock.calls.length).toBe(baseline + 1)
    const snapshot = stateSave.mock.calls.at(-1)?.[0] as { projectPath?: string }
    expect(snapshot.projectPath).toBe('/tmp/fingerprint-project')
    dispose()
    vi.useRealTimers()
  })
})

describe('persistence — retained workspace', () => {
  beforeEach(() => {
    vi.useRealTimers()
    installUltra()
    projectStore.setPath(null)
    runStore.handleEvent({ runId: 'run-retainreset', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({ kind: 'error', message: 'rearm' })
  })

  afterEach(() => {
    projectStore.setPath(null)
    runStore.handleEvent({ runId: 'run-retainreset2', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({ kind: 'error', message: 'rearm' })
    vi.useRealTimers()
  })

  it('snapshot includes retained summary and hydrate restores MUTATED_BETA', async () => {
    runStore.restoreRetained({ runId: 'run-relaunch', summary: 'MUTATED_BETA\nADDED_FILE' })
    const snapshot = snapshotPersistedState() as { retained?: { runId: string; summary: string } }
    expect(snapshot.retained?.runId).toBe('run-relaunch')
    expect(snapshot.retained?.summary).toContain('MUTATED_BETA')

    runStore.handleEvent({ runId: 'run-cleared', seq: 1, at: 0, type: 'run-started' })
    expect(runStore.retainedWorkspace).toBeNull()

    window.ultra!.state.load = vi.fn(async () => snapshot)
    await hydratePersistedState()
    expect(runStore.retainedWorkspace?.summary).toContain('MUTATED_BETA')
  })

  it('fingerprint includes retained so a retained workspace is saved', async () => {
    vi.useFakeTimers()
    await hydratePersistedState()
    const dispose = watchPersistedState()
    await vi.advanceTimersByTimeAsync(250)
    const baseline = stateSave.mock.calls.length
    runStore.restoreRetained({ runId: 'run-persist', summary: 'MUTATED_BETA' })
    await vi.advanceTimersByTimeAsync(250)
    expect(stateSave.mock.calls.length).toBe(baseline + 1)
    const snapshot = stateSave.mock.calls.at(-1)?.[0] as { retained?: { summary: string; runId: string } }
    expect(snapshot.retained?.summary).toContain('MUTATED_BETA')
    expect(snapshot.retained?.runId).toBe('run-persist')
    dispose()
    vi.useRealTimers()
  })
})
