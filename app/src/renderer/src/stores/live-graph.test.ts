import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Value } from '@sinclair/typebox/value'
import { compiledAuthoredGraph } from './live-graph'
import { graphStore } from './graph-store'
import { forgeStore } from './forge-store'
import { promptStore } from './prompt-store'
import { hashPromptText, type PromptVersionT } from '@shared/contracts/prompt'
import { GraphDef, GraphNode } from '@shared/contracts/graph'
import { RendererStartRequest } from '@shared/contracts/protocol'
import { compilePrompt } from '@shared/forge/compiler'

/** The authored-graph compiler must never silently drop authored semantics —
 *  every case it cannot honor is a visible REFUSAL, not a smaller graph
 *  (P8 review r3/r5). */

const refuseReasons: string[] = []
const refuse = (reason: string): void => {
  refuseReasons.push(reason)
}

function load(nodes: unknown[], edges: unknown[]): void {
  graphStore.loadGraph({ nodes, edges } as Parameters<typeof graphStore.loadGraph>[0])
}

describe('compiledAuthoredGraph refusals', () => {
  it('topologically orders a downstream-first graph by its edges', () => {
    load(
      [
        { id: 'node-b', kind: 'agent', agent: 'zcode', label: 'B', position: { x: 0, y: 0 }, inputs: [{ id: 'bin', kind: 'json' }], output: { id: 'bout', kind: 'json' } },
        { id: 'node-a', kind: 'agent', agent: 'codex', label: 'A', position: { x: 1, y: 0 }, inputs: [], output: { id: 'aout', kind: 'json' } },
      ],
      [{ id: 'e1', source: 'node-a', sourcePort: 'aout', target: 'node-b', targetPort: 'bin', kind: 'data', onTheWire: 'json', runStatus: 'idle' }],
    )
    const compiled = compiledAuthoredGraph(refuse)
    expect(compiled).not.toBeNull()
    const nodes = (compiled!.graph as { nodes: Array<{ id: string }> }).nodes
    expect(nodes.map((n) => n.id)).toEqual(['node-a', 'node-b'])
  })

  it('compiles agent+reduce graphs with fan-in edges and Checks GraphDef', () => {
    load(
      [
        { id: 'node-a', kind: 'agent', agent: 'zcode', label: 'A', position: { x: 0, y: 0 }, inputs: [], output: { id: 'aout', kind: 'json' } },
        { id: 'node-r', kind: 'reduce', agent: null, label: 'R', position: { x: 1, y: 0 }, inputs: [{ id: 'rin', kind: 'json' }], output: { id: 'rout', kind: 'json' } },
      ],
      [{ id: 'e-fan', source: 'node-a', sourcePort: 'aout', target: 'node-r', targetPort: 'rin', kind: 'fan-in', onTheWire: 'json', runStatus: 'idle' }],
    )
    refuseReasons.length = 0
    const compiled = compiledAuthoredGraph(refuse)
    expect(compiled).not.toBeNull()
    expect(refuseReasons).toEqual([])
    const graph = compiled!.graph as {
      nodes: Array<{ id: string; kind?: string; agent?: unknown; prompt?: unknown }>
      edges: Array<{ id: string; kind: string; source: string; target: string }>
    }
    expect(graph.nodes.some((n) => n.kind === 'reduce' && n.id === 'node-r')).toBe(true)
    const reduce = graph.nodes.find((n) => n.kind === 'reduce')
    expect(reduce).toBeDefined()
    expect(reduce).not.toHaveProperty('agent')
    expect(reduce).not.toHaveProperty('prompt')
    expect(graph.edges.some((e) => e.kind === 'fan-in' && e.source === 'node-a' && e.target === 'node-r')).toBe(true)
    expect(Value.Check(GraphDef, compiled!.graph)).toBe(true)
  })


  it('refuses cyclic graphs', () => {
    load(
      [
        { id: 'node-a', kind: 'agent', agent: 'zcode', label: 'A', position: { x: 0, y: 0 }, inputs: [{ id: 'ain', kind: 'json' }], output: { id: 'aout', kind: 'json' } },
        { id: 'node-b', kind: 'agent', agent: 'zcode', label: 'B', position: { x: 1, y: 0 }, inputs: [{ id: 'bin', kind: 'json' }], output: { id: 'bout', kind: 'json' } },
      ],
      [
        { id: 'e1', source: 'node-a', sourcePort: 'aout', target: 'node-b', targetPort: 'bin', kind: 'data', onTheWire: 'json', runStatus: 'idle' },
        { id: 'e2', source: 'node-b', sourcePort: 'bout', target: 'node-a', targetPort: 'ain', kind: 'data', onTheWire: 'json', runStatus: 'idle' },
      ],
    )
    refuseReasons.length = 0
    expect(compiledAuthoredGraph(refuse)).toBeNull()
    expect(refuseReasons.join(' ')).toContain('cyclic')
  })

  it('emits a branch edge with when and Checks GraphDef', () => {
    load(
      [
        { id: 'node-a', kind: 'agent', agent: 'zcode', label: 'A', position: { x: 0, y: 0 }, inputs: [], output: { id: 'aout', kind: 'json' } },
        { id: 'node-b', kind: 'agent', agent: 'zcode', label: 'B', position: { x: 1, y: 0 }, inputs: [{ id: 'bin', kind: 'json' }], output: { id: 'bout', kind: 'json' } },
      ],
      [{ id: 'e1', source: 'node-a', sourcePort: 'aout', target: 'node-b', targetPort: 'bin', kind: 'branch', onTheWire: 'json', runStatus: 'idle', when: 'UNIQUE_ARM_LEFT' }],
    )
    refuseReasons.length = 0
    const compiled = compiledAuthoredGraph(refuse)
    expect(compiled).not.toBeNull()
    expect(refuseReasons).toEqual([])
    const graph = compiled!.graph as {
      edges: Array<{
        id: string
        source: string
        target: string
        kind: string
        when?: string
        sourcePort?: string
        targetPort?: string
        onTheWire?: string
        runStatus?: string
      }>
    }
    const br = graph.edges.find((e) => e.id === 'e1')
    expect(br).toMatchObject({ source: 'node-a', target: 'node-b', kind: 'branch', when: 'UNIQUE_ARM_LEFT' })
    expect(br).not.toHaveProperty('sourcePort')
    expect(br).not.toHaveProperty('targetPort')
    expect(br).not.toHaveProperty('onTheWire')
    expect(br).not.toHaveProperty('runStatus')
    expect(Value.Check(GraphDef, compiled!.graph)).toBe(true)
  })

  it('refuses a branch edge with no when', () => {
    load(
      [
        { id: 'node-a', kind: 'agent', agent: 'zcode', label: 'A', position: { x: 0, y: 0 }, inputs: [], output: { id: 'aout', kind: 'json' } },
        { id: 'node-b', kind: 'agent', agent: 'zcode', label: 'B', position: { x: 1, y: 0 }, inputs: [{ id: 'bin', kind: 'json' }], output: { id: 'bout', kind: 'json' } },
      ],
      [{ id: 'e1', source: 'node-a', sourcePort: 'aout', target: 'node-b', targetPort: 'bin', kind: 'branch', onTheWire: 'json', runStatus: 'idle' }],
    )
    refuseReasons.length = 0
    expect(compiledAuthoredGraph(refuse)).toBeNull()
    expect(refuseReasons.join(' ')).toMatch(/when|branch/)
  })

  it('refuses self-loop edges', () => {
    load(
      [{ id: 'node-a', kind: 'agent', agent: 'zcode', label: 'A', position: { x: 0, y: 0 }, inputs: [{ id: 'ain', kind: 'json' }], output: { id: 'aout', kind: 'json' } }],
      [{ id: 'e1', source: 'node-a', sourcePort: 'aout', target: 'node-a', targetPort: 'ain', kind: 'data', onTheWire: 'json', runStatus: 'idle' }],
    )
    refuseReasons.length = 0
    expect(compiledAuthoredGraph(refuse)).toBeNull()
    expect(refuseReasons.join(' ')).toContain('self-loop')
  })

  it('refuses dangling edges instead of silently discarding them', () => {
    load(
      [{ id: 'node-a', kind: 'agent', agent: 'zcode', label: 'A', position: { x: 0, y: 0 }, inputs: [], output: { id: 'aout', kind: 'json' } }],
      [{ id: 'e1', source: 'node-a', sourcePort: 'aout', target: 'node-missing', targetPort: 'min', kind: 'data', onTheWire: 'json', runStatus: 'idle' }],
    )
    refuseReasons.length = 0
    expect(compiledAuthoredGraph(refuse)).toBeNull()
    expect(refuseReasons.join(' ')).toContain('dangling')
  })

  it('refuses an empty canvas instead of shipping a contract-invalid graph (R9-01)', () => {
    load([], [])
    refuseReasons.length = 0
    expect(compiledAuthoredGraph(refuse)).toBeNull()
    expect(refuseReasons.join(' ')).toContain('no agent nodes')
  })

  it('refuses an over-budget compile before it can reach IPC (R8-01)', () => {
    load(
      [{ id: 'node-ob', kind: 'agent', agent: 'zcode', label: 'OverBudget', position: { x: 0, y: 0 }, inputs: [], output: { id: 'obout', kind: 'json' } }],
      [],
    )
    // five pinned skills at the SkillSpec content ceiling (100k chars each):
    // pinned content is NEVER truncated, so compilation reports over budget
    const heavy = Array.from({ length: 5 }, (_, i) => ({
      id: `skill-heavy-${i + 1}`,
      name: `heavy ${i + 1}`,
      description: 'd',
      tokens: 25_000,
      content: `# heavy ${i + 1}\n${'x'.repeat(100_000)}`,
      source: 'builtin' as const,
    }))
    forgeStore.restoreSkills(heavy)
    for (const sk of heavy) forgeStore.attach('node-ob', sk.id, 'pinned')
    refuseReasons.length = 0
    expect(compiledAuthoredGraph(refuse)).toBeNull()
    expect(refuseReasons.join(' ')).toContain('never truncated')
  })

  it('a saturated at-budget compile still satisfies the live-start contract (R8-01 boundary)', () => {
    // compile a prompt right AT the 100_000-token budget: positive boundary
    const compiled = compilePrompt({ task: 'sat', budgetTokens: 100_000, pinnedSkills: [], availableSkills: [] })
    const padded = compiled.promptText + 'y'.repeat(400_000 - compiled.promptText.length)
    // pad lands within the contract ceiling; confirm the boundary holds
    expect(padded.length).toBe(400_000)
    const request = {
      kind: 'start-run' as const,
      mode: 'live' as const,
      graph: {
        id: 'authored',
        nodes: [
          { id: 'node-a', agent: 'zcode', label: 'A', prompt: padded, inputs: [], output: { id: 'aout', kind: 'json' } },
        ],
      },
      skillsByNode: {},
    }
    expect(Value.Check(RendererStartRequest, request)).toBe(true)
  })

  it('every within-budget compile satisfies the live-start contract (R7-02)', () => {
    // the maximum budget the forge allows (forge-store setBudget ceiling)
    const compiled = compilePrompt({ task: 'max task', budgetTokens: 100_000, pinnedSkills: [], availableSkills: [] })
    load(
      [{ id: 'node-a', kind: 'agent', agent: 'zcode', label: 'A', position: { x: 0, y: 0 }, inputs: [], output: { id: 'aout', kind: 'json' } }],
      [],
    )
    // a compiled prompt the size of a max-budget artifact must still pass
    const request = {
      kind: 'start-run' as const,
      mode: 'live' as const,
      graph: {
        id: 'authored',
        nodes: [
          { id: 'node-a', agent: 'zcode', label: 'A', prompt: compiled.promptText, inputs: [], output: { id: 'aout', kind: 'json' } },
        ],
      },
      skillsByNode: {},
    }
    expect(compiled.promptText.length).toBeLessThanOrEqual(400_000)
    expect(Value.Check(RendererStartRequest, request)).toBe(true)
  })

  it('a node refuses a 21st attachment (matches the IPC ceiling, R7-02)', () => {
    load(
      [{ id: 'node-cap', kind: 'agent', agent: 'zcode', label: 'Cap', position: { x: 0, y: 0 }, inputs: [], output: { id: 'capout', kind: 'json' } }],
      [],
    )
    const skills = Array.from({ length: 21 }, (_, i) => ({
      id: `skill-attach-${i + 1}`,
      name: `attach ${i + 1}`,
      description: 'd',
      tokens: 5,
      content: `# attach ${i + 1}
body`,
      source: 'builtin' as const,
    }))
    forgeStore.restoreSkills(skills)
    for (let i = 0; i < 20; i++) {
      forgeStore.attach('node-cap', `skill-attach-${i + 1}`, 'available')
    }
    forgeStore.attach('node-cap', 'skill-attach-21', 'available')
    expect(forgeStore.lastError).toContain('at most 20')
  })

  it('carries each node’s attached skills under its own key', () => {
    load(
      [
        { id: 'node-a', kind: 'agent', agent: 'zcode', label: 'A', position: { x: 0, y: 0 }, inputs: [], output: { id: 'aout', kind: 'json' } },
        { id: 'node-b', kind: 'agent', agent: 'zcode', label: 'B', position: { x: 1, y: 0 }, inputs: [], output: { id: 'bout', kind: 'json' } },
      ],
      [],
    )
    forgeStore.restoreSkills([
      { id: 'skill-demo-one', name: 'demo one', description: 'd', tokens: 10, content: '# demo one\nbody', source: 'builtin' },
    ])
    forgeStore.attach('node-a', 'skill-demo-one', 'pinned')
    const compiled = compiledAuthoredGraph(refuse)!
    const byNode = compiled.skillsByNode as Record<string, Array<{ id: string }>>
    expect(byNode['node-a']?.map((s) => s.id)).toEqual(['skill-demo-one'])
    expect(byNode['node-b']).toBeUndefined()
  })
})

describe('compiledAuthoredGraph node model', () => {
  it('puts UNIQUE_MODEL_OMEGA on the compiled node and satisfies the GraphNode contract', () => {
    load(
      [
        {
          id: 'node-a',
          kind: 'agent',
          agent: 'zcode',
          label: 'A',
          model: 'UNIQUE_MODEL_OMEGA',
          position: { x: 0, y: 0 },
          inputs: [],
          output: { id: 'aout', kind: 'json' },
        },
      ],
      [],
    )
    refuseReasons.length = 0
    const compiled = compiledAuthoredGraph(refuse)
    expect(compiled).not.toBeNull()
    const nodes = (compiled!.graph as { nodes: Array<{ id: string; model?: string }> }).nodes
    const authored = nodes.find((n) => n.id === 'node-a')
    expect(authored?.model).toBe('UNIQUE_MODEL_OMEGA')
    expect(Value.Check(GraphNode, authored)).toBe(true)
    const request = {
      kind: 'start-run' as const,
      mode: 'live' as const,
      graph: compiled!.graph,
      skillsByNode: compiled!.skillsByNode,
    }
    expect(Value.Check(RendererStartRequest, request)).toBe(true)
  })
})

describe('compiledAuthoredGraph plan edges (M2)', () => {
  it('puts authored data and field-map edges onto graph.edges with fieldMap', () => {
    load(
      [
        { id: 'node-a', kind: 'agent', agent: 'zcode', label: 'A', position: { x: 0, y: 0 }, inputs: [], output: { id: 'aout', kind: 'json' } },
        { id: 'node-b', kind: 'agent', agent: 'zcode', label: 'B', position: { x: 1, y: 0 }, inputs: [{ id: 'bin', kind: 'json' }], output: { id: 'bout', kind: 'json' } },
        { id: 'node-c', kind: 'agent', agent: 'zcode', label: 'C', position: { x: 2, y: 0 }, inputs: [{ id: 'cin', kind: 'json' }], output: { id: 'cout', kind: 'json' } },
      ],
      [
        { id: 'e-data', source: 'node-a', sourcePort: 'aout', target: 'node-b', targetPort: 'bin', kind: 'data', onTheWire: 'json', runStatus: 'idle' },
        {
          id: 'e-fm',
          source: 'node-b',
          sourcePort: 'bout',
          target: 'node-c',
          targetPort: 'cin',
          kind: 'field-map',
          onTheWire: 'json',
          runStatus: 'idle',
          fieldMap: { title: 'headline' },
        },
      ],
    )
    refuseReasons.length = 0
    const compiled = compiledAuthoredGraph(refuse)
    expect(compiled).not.toBeNull()
    const graph = compiled!.graph as {
      edges: Array<{
        id: string
        source: string
        target: string
        kind: string
        fieldMap?: Record<string, string>
        sourcePort?: string
        targetPort?: string
        onTheWire?: string
        runStatus?: string
      }>
    }
    const data = graph.edges.find((e) => e.id === 'e-data')
    const fm = graph.edges.find((e) => e.id === 'e-fm')
    expect(data).toMatchObject({ source: 'node-a', target: 'node-b', kind: 'data' })
    expect(fm).toMatchObject({
      source: 'node-b',
      target: 'node-c',
      kind: 'field-map',
      fieldMap: { title: 'headline' },
    })
    expect(data).not.toHaveProperty('sourcePort')
    expect(data).not.toHaveProperty('targetPort')
    expect(data).not.toHaveProperty('onTheWire')
    expect(data).not.toHaveProperty('runStatus')
    expect(fm).not.toHaveProperty('sourcePort')
    expect(fm).not.toHaveProperty('onTheWire')
    expect(fm).not.toHaveProperty('runStatus')
    expect(Value.Check(GraphDef, compiled!.graph)).toBe(true)
    const request = {
      kind: 'start-run' as const,
      mode: 'live' as const,
      graph: compiled!.graph,
      skillsByNode: compiled!.skillsByNode,
    }
    expect(Value.Check(RendererStartRequest, request)).toBe(true)
  })
})

describe('compiledAuthoredGraph default check-edge gate', () => {
  it('stamps a compiled check-edge gate with minScore of at least 8/10', () => {
    load(
      [
        { id: 'node-a', kind: 'agent', agent: 'zcode', label: 'A', position: { x: 0, y: 0 }, inputs: [], output: { id: 'aout', kind: 'json' } },
        { id: 'node-b', kind: 'agent', agent: 'zcode', label: 'B', position: { x: 1, y: 0 }, inputs: [{ id: 'bin', kind: 'json' }], output: { id: 'bout', kind: 'json' } },
      ],
      [{ id: 'e1', source: 'node-a', sourcePort: 'aout', target: 'node-b', targetPort: 'bin', kind: 'check', onTheWire: 'json', runStatus: 'idle' }],
    )
    const compiled = compiledAuthoredGraph(refuse)
    expect(compiled).not.toBeNull()
    const gates = (compiled!.graph as { gates: Array<{ at: string; blocks: string; minScore: number }> }).gates
    const gate = gates.find((g) => g.at === 'node-a' && g.blocks === 'node-b')
    expect(gate).toBeDefined()
    expect(gate!.minScore).toBeGreaterThanOrEqual(8)
  })
})

function publishFrozen(text: string, version: number): void {
  const frozen: PromptVersionT = {
    version,
    label: 'frozen',
    hash: hashPromptText(text),
    text,
    createdAt: 1_725_300_000_000 + version,
  }
  promptStore.restoreVersions([frozen])
}

describe('compiledAuthoredGraph published prompt is the live compile task', () => {
  beforeEach(() => {
    promptStore.resetForTest()
    forgeStore.resetForTest()
  })
  afterEach(() => {
    promptStore.resetForTest()
    forgeStore.resetForTest()
  })

  it('compiles the latest frozen prompt, not the node label, and a new publish changes the task', () => {
    load(
      [
        {
          id: 'node-a',
          kind: 'agent',
          agent: 'zcode',
          label: 'Canvas Label One',
          position: { x: 0, y: 0 },
          inputs: [],
          output: { id: 'aout', kind: 'json' },
        },
        {
          id: 'node-b',
          kind: 'agent',
          agent: 'codex',
          label: 'Canvas Label Two',
          position: { x: 1, y: 0 },
          inputs: [{ id: 'bin', kind: 'json' }],
          output: { id: 'bout', kind: 'json' },
        },
      ],
      [
        {
          id: 'e1',
          source: 'node-a',
          sourcePort: 'aout',
          target: 'node-b',
          targetPort: 'bin',
          kind: 'data',
          onTheWire: 'json',
          runStatus: 'idle',
        },
      ],
    )

    publishFrozen('UNIQUE_TASK_ALPHA — published prompt is the live compile task.', 8)
    const compiledAlpha = compiledAuthoredGraph(refuse)
    expect(compiledAlpha).not.toBeNull()
    const alphaNodes = (compiledAlpha!.graph as { nodes: Array<{ id: string; label: string; prompt: string }> }).nodes
    expect(alphaNodes).toHaveLength(2)
    expect(alphaNodes[0]!.prompt).toContain('UNIQUE_TASK_ALPHA')
    expect(alphaNodes[0]!.prompt).not.toBe(alphaNodes[0]!.label)
    expect(alphaNodes[0]!.prompt).not.toBe('Canvas Label One')
    // a published prompt exists: the node label is not the whole task
    const labelOnly = forgeStore.compileForNode('node-a', 'Canvas Label One').promptText
    expect(alphaNodes[0]!.prompt).not.toBe(labelOnly)
    expect(alphaNodes[0]!.prompt).not.toContain('Canvas Label One')

    const published = promptStore.versions.find((v) => v.version === 8)
    expect(published?.label).toBe('frozen')
    published!.text = 'UNIQUE_TASK_BETA — the published prompt changed.'
    published!.hash = hashPromptText(published!.text)
    const compiledBeta = compiledAuthoredGraph(refuse)
    expect(compiledBeta).not.toBeNull()
    const betaPrompt = (compiledBeta!.graph as { nodes: Array<{ prompt: string }> }).nodes[0]!.prompt
    expect(betaPrompt).toContain('UNIQUE_TASK_BETA')
    expect(betaPrompt).not.toContain('UNIQUE_TASK_ALPHA')
    expect(betaPrompt).not.toBe(alphaNodes[0]!.prompt)
  })

  it('falls back to the node label when no frozen prompt exists', () => {
    load(
      [
        {
          id: 'node-a',
          kind: 'agent',
          agent: 'zcode',
          label: 'Canvas Label One',
          position: { x: 0, y: 0 },
          inputs: [],
          output: { id: 'aout', kind: 'json' },
        },
        {
          id: 'node-b',
          kind: 'agent',
          agent: 'codex',
          label: 'Canvas Label Two',
          position: { x: 1, y: 0 },
          inputs: [],
          output: { id: 'bout', kind: 'json' },
        },
      ],
      [],
    )
    promptStore.versions = promptStore.versions.filter((v) => v.label !== 'frozen')
    const compiled = compiledAuthoredGraph(refuse)
    expect(compiled).not.toBeNull()
    const nodes = (compiled!.graph as { nodes: Array<{ id: string; label: string; prompt: string }> }).nodes
    const first = nodes.find((n) => n.id === 'node-a')
    expect(first).toBeDefined()
    expect(first!.prompt).toContain('Canvas Label One')
    expect(first!.prompt).not.toContain('UNIQUE_TASK_ALPHA')
    expect(first!.prompt).not.toContain('UNIQUE_TASK_BETA')
  })
})

function loadTwoAgents(): void {
  load(
    [
      {
        id: 'node-a',
        kind: 'agent',
        agent: 'zcode',
        label: 'Canvas Label One',
        position: { x: 0, y: 0 },
        inputs: [],
        output: { id: 'aout', kind: 'json' },
      },
      {
        id: 'node-b',
        kind: 'agent',
        agent: 'codex',
        label: 'Canvas Label Two',
        position: { x: 1, y: 0 },
        inputs: [],
        output: { id: 'bout', kind: 'json' },
      },
    ],
    [],
  )
}

describe('compiledAuthoredGraph per-node immutable prompt refs', () => {
  beforeEach(() => {
    promptStore.resetForTest()
    forgeStore.resetForTest()
  })
  afterEach(() => {
    promptStore.resetForTest()
    forgeStore.resetForTest()
  })

  it('a pinned ref stays on its frozen text after a newer publish, until the operator updates the ref', () => {
    loadTwoAgents()
    publishFrozen('UNIQUE_TASK_ALPHA — pinned node must not follow latest.', 8)
    graphStore.setNodePromptRef('node-a', 8)
    expect(graphStore.lastError).toBe('')
    expect(graphStore.node('node-a')?.promptRef?.version).toBe(8)

    refuseReasons.length = 0
    const compiledAlpha = compiledAuthoredGraph(refuse)
    expect(compiledAlpha).not.toBeNull()
    const alphaNodes = (compiledAlpha!.graph as { nodes: Array<{ id: string; prompt: string }> }).nodes
    const alphaA = alphaNodes.find((n) => n.id === 'node-a')
    expect(alphaA?.prompt).toContain('UNIQUE_TASK_ALPHA')
    expect(alphaA?.prompt).not.toContain('UNIQUE_TASK_BETA')
    expect(Value.Check(GraphNode, alphaA)).toBe(true)

    publishFrozen('UNIQUE_TASK_BETA — a newer frozen prompt must not rewrite pinned nodes.', 9)
    const betaVersion = promptStore.versions.find((v) => v.text.includes('UNIQUE_TASK_BETA'))!.version
    expect(betaVersion).toBeGreaterThan(8)

    refuseReasons.length = 0
    const compiledStillPinned = compiledAuthoredGraph(refuse)
    expect(compiledStillPinned).not.toBeNull()
    const stillPinned = (compiledStillPinned!.graph as { nodes: Array<{ id: string; prompt: string }> }).nodes
    const stillA = stillPinned.find((n) => n.id === 'node-a')
    expect(stillA?.prompt).toContain('UNIQUE_TASK_ALPHA')
    expect(stillA?.prompt).not.toContain('UNIQUE_TASK_BETA')
    const unpinnedB = stillPinned.find((n) => n.id === 'node-b')
    expect(unpinnedB?.prompt).toContain('UNIQUE_TASK_BETA')
    expect(unpinnedB?.prompt).not.toContain('UNIQUE_TASK_ALPHA')

    graphStore.setNodePromptRef('node-a', betaVersion)
    expect(graphStore.lastError).toBe('')
    refuseReasons.length = 0
    const compiledUpdated = compiledAuthoredGraph(refuse)
    expect(compiledUpdated).not.toBeNull()
    const updatedA = (compiledUpdated!.graph as { nodes: Array<{ id: string; prompt: string }> }).nodes.find(
      (n) => n.id === 'node-a',
    )
    expect(updatedA?.prompt).toContain('UNIQUE_TASK_BETA')
    expect(updatedA?.prompt).not.toContain('UNIQUE_TASK_ALPHA')
  })

  it('two nodes with different refs compile different prompts in one graph', () => {
    loadTwoAgents()
    publishFrozen('UNIQUE_TASK_ALPHA — node-a pin.', 8)
    publishFrozen('UNIQUE_TASK_BETA — node-b pin.', 9)
    graphStore.setNodePromptRef('node-a', 8)
    graphStore.setNodePromptRef('node-b', 9)
    expect(graphStore.lastError).toBe('')

    refuseReasons.length = 0
    const compiled = compiledAuthoredGraph(refuse)
    expect(compiled).not.toBeNull()
    const nodes = (compiled!.graph as { nodes: Array<{ id: string; prompt: string }> }).nodes
    const a = nodes.find((n) => n.id === 'node-a')
    const b = nodes.find((n) => n.id === 'node-b')
    expect(a?.prompt).toContain('UNIQUE_TASK_ALPHA')
    expect(a?.prompt).not.toContain('UNIQUE_TASK_BETA')
    expect(b?.prompt).toContain('UNIQUE_TASK_BETA')
    expect(b?.prompt).not.toContain('UNIQUE_TASK_ALPHA')
    expect(a?.prompt).not.toBe(b?.prompt)
    expect(Value.Check(GraphNode, a)).toBe(true)
    expect(Value.Check(GraphNode, b)).toBe(true)
  })

  it('a missing or hash-mismatched ref is refused instead of falling back to latest', () => {
    loadTwoAgents()
    publishFrozen('UNIQUE_TASK_ALPHA — mismatch must refuse.', 8)
    graphStore.setNodePromptRef('node-a', 8)
    const node = graphStore.node('node-a')!
    node.promptRef = { version: 8, hash: '0000000' }

    refuseReasons.length = 0
    expect(compiledAuthoredGraph(refuse)).toBeNull()
    expect(refuseReasons.join(' ')).toMatch(/ref|hash|mismatch/i)

    node.promptRef = { version: 8, hash: promptStore.frozenByVersion(8)!.hash }
    const gone = promptStore.versions.filter((v) => v.version !== 8)
    promptStore.versions = gone
    refuseReasons.length = 0
    expect(compiledAuthoredGraph(refuse)).toBeNull()
    expect(refuseReasons.join(' ')).toMatch(/ref|missing|unknown/i)
  })
})
