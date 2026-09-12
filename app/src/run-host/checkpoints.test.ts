import { nextCheckpointManifest } from './checkpoints'
import type { GraphDefT } from '../shared/contracts/graph'

const node = (id: string) => ({ id, agent: 'zcode' as const, label: id, prompt: 'p', inputs: [], output: { id: `${id}-out`, kind: 'json' as const } })
const graph: GraphDefT = { id: 'g', nodes: [node('node-a'), node('node-b'), node('node-c'), node('node-d')].map((n) => n as never) }

describe('checkpoint manifest (P5 review r8)', () => {
  it('a full run certifies everything', () => {
    const m = nextCheckpointManifest(graph, undefined, undefined, ['node-a', 'node-b', 'node-c', 'node-d'])
    expect([...m].sort()).toEqual(['node-a', 'node-b', 'node-c', 'node-d'])
  })

  it('a replay keeps the reused prefix certified and refreshes the suffix', () => {
    const prior = new Set(['node-a', 'node-b', 'node-c', 'node-d'])
    // replay from node-c: a, b reused (prior certification); c, d re-certified
    const m = nextCheckpointManifest(graph, prior, 'node-c', ['node-c', 'node-d'])
    expect([...m].sort()).toEqual(['node-a', 'node-b', 'node-c', 'node-d'])
  })

  it('an identical second replay still works — the prefix was not dropped', () => {
    const prior = new Set(['node-a', 'node-b', 'node-c', 'node-d'])
    const first = nextCheckpointManifest(graph, prior, 'node-c', ['node-c', 'node-d'])
    const second = nextCheckpointManifest(graph, first, 'node-c', ['node-c', 'node-d'])
    expect([...second].sort()).toEqual(['node-a', 'node-b', 'node-c', 'node-d'])
  })

  it('a skipped node is not certified by the merge', () => {
    const prior = new Set(['node-a'])
    const m = nextCheckpointManifest(graph, prior, 'node-b', ['node-b', 'node-c'])
    // node-d never completed in either run
    expect(m.has('node-d')).toBe(false)
    expect(m.has('node-a')).toBe(true)
  })
})
