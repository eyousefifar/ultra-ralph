import { validateRunGraph } from './graph-gates'
import type { GraphDefT } from '../contracts/graph'

function node(id: string) {
  return {
    id,
    agent: 'zcode' as const,
    label: id,
    prompt: 'p',
    inputs: [],
    output: { id: `${id}-out`, kind: 'json' as const },
  }
}

function twoNodeGraph(
  edges?: Array<{
    id: string
    source: string
    target: string
    kind: 'data' | 'check' | 'field-map' | 'fan-in' | 'branch'
    fieldMap?: Record<string, string>
    when?: string
  }>,
): GraphDefT {
  return {
    id: 'graph-gates',
    nodes: [node('node-a'), node('node-b')],
    ...(edges ? { edges } : {}),
  } as GraphDefT
}

function reduceNode(id: string) {
  return {
    id,
    kind: 'reduce' as const,
    label: id,
    inputs: [{ id: `${id}-in`, kind: 'json' as const }],
    output: { id: `${id}-out`, kind: 'json' as const },
  }
}

describe('validateRunGraph edges (M2)', () => {
  it('refuses an edge whose target is node-missing', () => {
    expect(() =>
      validateRunGraph(
        twoNodeGraph([{ id: 'e1', source: 'node-a', target: 'node-missing', kind: 'data' }]),
      ),
    ).toThrow(/node-missing/)
  })

  it('refuses a field-map edge with an empty fieldMap', () => {
    expect(() =>
      validateRunGraph(
        twoNodeGraph([{ id: 'e1', source: 'node-a', target: 'node-b', kind: 'field-map', fieldMap: {} }]),
      ),
    ).toThrow(/fieldMap|field-map/)
  })

  it('refuses a self-loop edge', () => {
    expect(() =>
      validateRunGraph(
        twoNodeGraph([{ id: 'e1', source: 'node-a', target: 'node-a', kind: 'data' }]),
      ),
    ).toThrow(/self-loop|self/)
  })

  it('accepts a data edge between known nodes', () => {
    expect(
      validateRunGraph(
        twoNodeGraph([{ id: 'e1', source: 'node-a', target: 'node-b', kind: 'data' }]),
      ),
    ).toEqual([])
  })

  it('refuses a fan-in edge targeting an agent', () => {
    expect(() =>
      validateRunGraph(
        twoNodeGraph([{ id: 'e1', source: 'node-a', target: 'node-b', kind: 'fan-in' }]),
      ),
    ).toThrow(/fan-in|reduce/)
  })

  it('refuses data, check, and field-map edges into a reduce node', () => {
    const intoReduce = (
      kind: 'data' | 'check' | 'field-map',
      fieldMap?: Record<string, string>,
    ): GraphDefT =>
      ({
        id: 'graph-reduce-in',
        nodes: [node('node-a'), reduceNode('node-r')],
        edges: [{ id: 'e1', source: 'node-a', target: 'node-r', kind, ...(fieldMap ? { fieldMap } : {}) }],
      }) as GraphDefT
    expect(() => validateRunGraph(intoReduce('data'))).toThrow(/fan-in|reduce/)
    expect(() => validateRunGraph(intoReduce('check'))).toThrow(/fan-in|reduce/)
    expect(() => validateRunGraph(intoReduce('field-map', { title: 'headline' }))).toThrow(/fan-in|reduce/)
  })

  it('accepts fan-in edges into a reduce node', () => {
    expect(
      validateRunGraph({
        id: 'graph-reduce-ok',
        nodes: [node('node-a'), node('node-b'), reduceNode('node-r')],
        edges: [
          { id: 'e-ar', source: 'node-a', target: 'node-r', kind: 'fan-in' },
          { id: 'e-br', source: 'node-b', target: 'node-r', kind: 'fan-in' },
        ],
      } as GraphDefT),
    ).toEqual([])
  })

  it('refuses a branch edge without when', () => {
    expect(() =>
      validateRunGraph(
        twoNodeGraph([{ id: 'e1', source: 'node-a', target: 'node-b', kind: 'branch' }]),
      ),
    ).toThrow(/when|branch/)
  })

  it('refuses a branch edge with empty when', () => {
    expect(() =>
      validateRunGraph(
        twoNodeGraph([{ id: 'e1', source: 'node-a', target: 'node-b', kind: 'branch', when: '' }]),
      ),
    ).toThrow(/when|branch/)
  })

  it('refuses two branch edges from the same source with the same when', () => {
    expect(() =>
      validateRunGraph({
        id: 'graph-dup-when',
        nodes: [node('node-a'), node('node-b'), node('node-c')],
        edges: [
          { id: 'e-left', source: 'node-a', target: 'node-b', kind: 'branch', when: 'UNIQUE_ARM_LEFT' },
          { id: 'e-right', source: 'node-a', target: 'node-c', kind: 'branch', when: 'UNIQUE_ARM_LEFT' },
        ],
      } as GraphDefT),
    ).toThrow(/duplicate|when/)
  })

  it('accepts two branch edges from the same source with distinct when', () => {
    expect(
      validateRunGraph({
        id: 'graph-branch-ok',
        nodes: [node('node-a'), node('node-b'), node('node-c')],
        edges: [
          { id: 'e-left', source: 'node-a', target: 'node-b', kind: 'branch', when: 'UNIQUE_ARM_LEFT' },
          { id: 'e-right', source: 'node-a', target: 'node-c', kind: 'branch', when: 'UNIQUE_ARM_RIGHT' },
        ],
      } as GraphDefT),
    ).toEqual([])
  })
})
