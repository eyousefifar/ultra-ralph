import { graphStore } from './graph-store'
import { promptStore } from './prompt-store'

// Each test gets a pristine store: the module singleton is reset through its
// loadGraph action so tests stay independent without reaching into internals.
function freshStore() {
  graphStore.loadGraph({ nodes: [], edges: [] })
  return graphStore
}

const AGENT_NODE = {
  kind: 'agent' as const,
  agent: 'zcode' as const,
  label: 'Spec',
  inputs: [{ id: 'in', kind: 'json' as const }],
  output: { id: 'out', kind: 'json' as const },
}

const REDUCE_NODE = {
  kind: 'reduce' as const,
  agent: null,
  label: 'Merge',
  inputs: [
    { id: 'in-0', kind: 'json' as const },
    { id: 'in-1', kind: 'json' as const },
  ],
  output: { id: 'out', kind: 'json' as const },
}

describe('graph store — node CRUD', () => {
  it('creates agent nodes with typed ports and harness defaults', () => {
    const store = freshStore()
    const id = store.addNode(AGENT_NODE) as string
    const node = store.nodes.get(id)
    expect(node).toBeDefined()
    expect(node?.kind).toBe('agent')
    expect(node?.agent).toBe('zcode')
    expect(node?.inputs[0].kind).toBe('json')
    expect(node?.output.kind).toBe('json')
  })

  it('honors the 40-node contract ceiling', () => {
    const store = freshStore()
    for (let i = 0; i < 40; i++) store.addNode(AGENT_NODE)
    expect(store.addNode(AGENT_NODE)).toBeNull()
    expect(store.nodes.size).toBe(40)
  })

  it('updates node position and label', () => {
    const store = freshStore()
    const id = store.addNode(AGENT_NODE) as string
    store.moveNode(id, 120, 240)
    store.renameNode(id, 'Spec v2')
    const node = store.nodes.get(id)
    expect(node?.position).toEqual({ x: 120, y: 240 })
    expect(node?.label).toBe('Spec v2')
  })

  it('removes a node and cascades its edges', () => {
    const store = freshStore()
    const a = store.addNode(AGENT_NODE) as string
    const b = store.addNode(AGENT_NODE) as string
    const edgeId = store.connect(a, b, 'data') as string
    expect(store.edges.has(edgeId)).toBe(true)
    store.selectEdge(edgeId)
    store.removeNode(a)
    expect(store.nodes.has(a)).toBe(false)
    // cascade removal also clears a stale edge selection
    expect(store.selectedEdgeId).toBeNull()
    expect(store.edges.has(edgeId)).toBe(false)
  })

  it('selection tracks the last clicked node and clears on deselect', () => {
    const store = freshStore()
    const a = store.addNode(AGENT_NODE) as string
    store.selectNode(a)
    expect(store.selectedNodeId).toBe(a)
    store.clearSelection()
    expect(store.selectedNodeId).toBeNull()
  })
})

describe('graph store — edges and kinds', () => {
  it('accepts all five edge kinds between compatible nodes', () => {
    const store = freshStore()
    const a = store.addNode(AGENT_NODE) as string
    const b = store.addNode(AGENT_NODE) as string
    for (const kind of ['data', 'check', 'field-map', 'fan-in', 'branch'] as const) {
      const source: string = kind === 'data' ? a : (store.addNode(AGENT_NODE) as string)
      const target: string = kind === 'data' ? b : (store.addNode(AGENT_NODE) as string)
      const id = store.connect(source, target, kind)
      expect(id).not.toBeNull()
      expect(store.edges.get(id as string)?.kind).toBe(kind)
    }
  })

  it('blocks self-loops and duplicate edges with reasons', () => {
    const store = freshStore()
    const a = store.addNode(AGENT_NODE) as string
    expect(store.connect(a, a, 'data')).toBeNull()
    expect(store.lastError).toMatch(/self/i)
    store.addNode(AGENT_NODE)
    const b = store.addNode(AGENT_NODE) as string
    store.connect(a, b, 'data')
    store.connect(a, b, 'data')
    expect(store.lastError).toMatch(/duplicate|already/i)
  })

  it('blocks edges whose port kinds disagree', () => {
    const store = freshStore()
    const textOut: string = store.addNode({ ...AGENT_NODE, output: { id: 'out', kind: 'text' } }) as string
    const jsonIn: string = store.addNode(AGENT_NODE) as string
    expect(store.connect(textOut, jsonIn, 'data')).toBeNull()
    expect(store.lastError).toMatch(/kind/i)
  })

  it('records the on-the-wire contract and run history placeholder per edge', () => {
    const store = freshStore()
    const a = store.addNode(AGENT_NODE) as string
    const b = store.addNode(AGENT_NODE) as string
    const id = store.connect(a, b, 'data') as string
    const edge = store.edges.get(id)
    expect(edge?.onTheWire).toBe('json → json')
    expect(edge?.runStatus).toBe('idle')
  })
})

describe('graph store — snapshot authored version (P8 review r5/r6)', () => {
  const twoNodes = [
    { id: 'node-v1', kind: 'agent' as const, agent: 'zcode' as const, label: 'V1', position: { x: 0, y: 0 }, inputs: [], output: { id: 'v1out', kind: 'json' as const } },
    { id: 'node-v2', kind: 'agent' as const, agent: 'zcode' as const, label: 'V2', position: { x: 1, y: 0 }, inputs: [], output: { id: 'v2out', kind: 'json' as const } },
  ]

  it('a clean snapshot load carries the authored version forward', () => {
    graphStore.loadGraph({ nodes: twoNodes.map((n) => ({ ...n })), edges: [] })
    const before = graphStore.version
    graphStore.loadGraphSnapshot({ version: 1, authoredVersion: before + 3, nodes: twoNodes.map((n) => ({ ...n })), edges: [] })
    expect(graphStore.version).toBe(before + 3)
  })

  it('a rejected snapshot (duplicate ids) never advances the version', () => {
    graphStore.loadGraph({ nodes: twoNodes.map((n) => ({ ...n })), edges: [] })
    const before = graphStore.version
    graphStore.loadGraphSnapshot({
      version: 1,
      authoredVersion: 999,
      nodes: [
        { ...twoNodes[0], id: 'node-dup' },
        { ...twoNodes[1], id: 'node-dup' },
      ],
      edges: [],
    })
    expect(graphStore.version).toBe(before)
    expect(graphStore.lastError).toContain('duplicate')
  })
})

describe('graph store — node model snapshot persistence', () => {
  it('round-trips UNIQUE_MODEL_OMEGA through exportGraph and loadGraphSnapshot', () => {
    const store = freshStore()
    const id = store.addNode(AGENT_NODE) as string
    store.setNodeModel(id, 'UNIQUE_MODEL_OMEGA')
    expect(store.node(id)?.model).toBe('UNIQUE_MODEL_OMEGA')

    const snap = store.exportGraph()
    const ipcClone = JSON.parse(JSON.stringify(snap)) as {
      nodes: Array<{ id: string; model?: string }>
    }
    expect(ipcClone.nodes.find((n) => n.id === id)?.model).toBe('UNIQUE_MODEL_OMEGA')

    store.loadGraph({ nodes: [], edges: [] })
    expect(store.node(id)).toBeUndefined()
    store.loadGraphSnapshot(snap)
    expect(store.node(id)?.model).toBe('UNIQUE_MODEL_OMEGA')
  })

  it('loads an old snapshot that omitted model as an empty string', () => {
    const store = freshStore()
    store.loadGraphSnapshot({
      version: 1,
      authoredVersion: 7,
      nodes: [
        {
          id: 'node-old-model',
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
    expect(store.lastError).toBe('')
    expect(store.node('node-old-model')?.model).toBe('')
  })

  it('new agent nodes start with an empty model until set', () => {
    const store = freshStore()
    const id = store.addNode(AGENT_NODE) as string
    expect(store.node(id)?.model).toBe('')
  })
})

describe('graph store — per-node prompt ref snapshot', () => {
  it('setNodePromptRef captures the frozen version hash and round-trips through export/load', () => {
    promptStore.resetForTest()
    const store = freshStore()
    const id = store.addNode(AGENT_NODE) as string
    store.setNodePromptRef(id, 5)
    const frozen = promptStore.versions.find((v) => v.version === 5)
    expect(frozen?.label).toBe('frozen')
    expect(store.lastError).toBe('')
    expect(store.node(id)?.promptRef).toEqual({ version: 5, hash: frozen!.hash })

    const snap = store.exportGraph()
    const ipcClone = JSON.parse(JSON.stringify(snap)) as {
      nodes: Array<{ id: string; promptRef?: { version: number; hash: string } }>
    }
    expect(ipcClone.nodes.find((n) => n.id === id)?.promptRef).toEqual({ version: 5, hash: frozen!.hash })

    store.loadGraph({ nodes: [], edges: [] })
    expect(store.node(id)).toBeUndefined()
    store.loadGraphSnapshot(snap)
    expect(store.node(id)?.promptRef).toEqual({ version: 5, hash: frozen!.hash })
    promptStore.resetForTest()
  })

  it('setNodePromptRef refuses draft, archived, and unknown versions', () => {
    promptStore.resetForTest()
    const store = freshStore()
    const id = store.addNode(AGENT_NODE) as string
    expect(store.node(id)?.promptRef).toBeUndefined()

    store.setNodePromptRef(id, 7)
    expect(store.node(id)?.promptRef).toBeUndefined()
    expect(store.lastError).toMatch(/frozen|draft/i)

    store.setNodePromptRef(id, 4)
    expect(store.node(id)?.promptRef).toBeUndefined()
    expect(store.lastError).toMatch(/frozen|archived/i)

    store.setNodePromptRef(id, 99)
    expect(store.node(id)?.promptRef).toBeUndefined()
    expect(store.lastError).toMatch(/unknown|frozen/i)
    promptStore.resetForTest()
  })

  it('loads an old snapshot that omitted promptRef without inventing one', () => {
    const store = freshStore()
    store.loadGraphSnapshot({
      version: 1,
      authoredVersion: 7,
      nodes: [
        {
          id: 'node-old-ref',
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
    expect(store.lastError).toBe('')
    expect(store.node('node-old-ref')?.promptRef).toBeUndefined()
  })
})

describe('graph store — field-map snapshot persistence', () => {
  it('round-trips authored fieldMap through exportGraph and loadGraphSnapshot', () => {
    const store = freshStore()
    const sourceId = store.addNode(AGENT_NODE) as string
    const targetId = store.addNode(AGENT_NODE) as string
    const source = store.node(sourceId)!
    const target = store.node(targetId)!
    store.loadGraph({
      nodes: [
        {
          ...source,
          position: { ...source.position },
          inputs: source.inputs.map((p) => ({ ...p })),
          output: { ...source.output },
        },
        {
          ...target,
          position: { ...target.position },
          inputs: target.inputs.map((p) => ({ ...p })),
          output: { ...target.output },
        },
      ],
      edges: [
        {
          id: 'edge-field-map',
          source: sourceId,
          sourcePort: source.output.id,
          target: targetId,
          targetPort: target.inputs[0].id,
          kind: 'field-map',
          fieldMap: { summary: 'body' },
          onTheWire: 'json → json',
          runStatus: 'idle',
        },
      ],
    })

    const snap = store.exportGraph()
    const ipcClone = JSON.parse(JSON.stringify(snap)) as {
      edges: Array<{ fieldMap?: Record<string, string> }>
    }
    expect(ipcClone.edges[0].fieldMap?.summary).toBe('body')

    store.loadGraph({ nodes: [], edges: [] })
    store.loadGraphSnapshot(snap)

    const restored = [...store.edges.values()][0]
    expect(restored.fieldMap?.summary).toBe('body')
  })

  it('loads an old snapshot that omitted fieldMap without inventing mappings', () => {
    const store = freshStore()
    store.loadGraphSnapshot({
      version: 1,
      authoredVersion: 7,
      nodes: [
        {
          id: 'node-old-a',
          kind: 'agent',
          agent: 'zcode',
          label: 'A',
          position: { x: 0, y: 0 },
          inputs: [{ id: 'in', kind: 'json' }],
          output: { id: 'out', kind: 'json' },
        },
        {
          id: 'node-old-b',
          kind: 'agent',
          agent: 'zcode',
          label: 'B',
          position: { x: 1, y: 0 },
          inputs: [{ id: 'in', kind: 'json' }],
          output: { id: 'out', kind: 'json' },
        },
      ],
      edges: [
        {
          id: 'edge-old',
          source: 'node-old-a',
          sourcePort: 'out',
          target: 'node-old-b',
          targetPort: 'in',
          kind: 'field-map',
          onTheWire: 'json → json',
        },
      ],
    })
    expect(store.lastError).toBe('')
    const restored = store.edge('edge-old')
    expect(restored).toBeDefined()
    expect(restored?.fieldMap).toBeUndefined()
  })
})

describe('graph store — fan-in rule at reduce nodes', () => {
  it('blocks a reduce fan-in whose input kinds disagree, with a reason', () => {
    const store = freshStore()
    const jsonNode = store.addNode(AGENT_NODE) as string
    const textNode = store.addNode({ ...AGENT_NODE, output: { id: 'out', kind: 'text' } }) as string
    const reduce = store.addNode(REDUCE_NODE) as string

    expect(store.connect(jsonNode, reduce, 'fan-in')).not.toBeNull()
    expect(store.connect(textNode, reduce, 'fan-in')).toBeNull()
    expect(store.lastError).toMatch(/fan-in|mismatch|kind/i)
  })

  it('allows a reduce fan-in whose input kinds agree', () => {
    const store = freshStore()
    const n1 = store.addNode(AGENT_NODE) as string
    const n2 = store.addNode(AGENT_NODE) as string
    const reduce = store.addNode(REDUCE_NODE) as string
    expect(store.connect(n1, reduce, 'fan-in')).not.toBeNull()
    expect(store.connect(n2, reduce, 'fan-in')).not.toBeNull()
  })

  it('rejects edges into a node with no free input port beyond capacity', () => {
    const store = freshStore()
    const sources = Array.from({ length: 9 }, () => store.addNode(AGENT_NODE) as string)
    const reduce = store.addNode(REDUCE_NODE) as string
    for (let i = 0; i < 8; i++) {
      expect(store.connect(sources[i], reduce, 'fan-in')).not.toBeNull()
    }
    expect(store.connect(sources[8], reduce, 'fan-in')).toBeNull()
    expect(store.lastError).toMatch(/capacity|input/i)
  })
})
