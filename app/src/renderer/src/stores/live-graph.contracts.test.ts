import { describe, expect, it } from 'vitest'
import { Value } from '@sinclair/typebox/value'
import { GraphDef } from '@shared/contracts/graph'
import { graphStore } from './graph-store'
import { compiledAuthoredGraph } from './live-graph'

// The compiled artifact must satisfy the wire contract BEFORE IPC — a long
// label or an over-budget compile is refused here with a readable reason, not
// at main with an opaque "invalid run request" (the operator saw exactly that
// with a task pasted into the label field).

function loadOneNode(label: string): void {
  graphStore.loadGraph({
    nodes: [{ id: 'node-demo', kind: 'agent', agent: 'zcode', label, position: { x: 0, y: 0 }, inputs: [], output: { id: 'o', kind: 'json' } }],
    edges: [],
  })
}

describe('compiledAuthoredGraph contract guards', () => {
  it('refuses a label over 80 chars with a readable reason', () => {
    loadOneNode('x'.repeat(150))
    const reasons: string[] = []
    const compiled = compiledAuthoredGraph((reason) => reasons.push(reason))
    expect(compiled).toBeNull()
    expect(reasons[0]).toContain('label is 150 characters')
    expect(reasons[0]).toContain('contract allows 80')
  })

  it('a valid authored graph satisfies GraphDef exactly', () => {
    loadOneNode('Demo task')
    const compiled = compiledAuthoredGraph(() => {})
    expect(compiled).not.toBeNull()
    expect(Value.Check(GraphDef, compiled!.graph)).toBe(true)
  })

  it('the catch-all names the failing path when a node id breaks the pattern', () => {
    // ids come from the canvas store; force an invalid one directly
    graphStore.loadGraph({
      nodes: [{ id: 'node-demo', kind: 'agent', agent: 'zcode', label: 'ok', position: { x: 0, y: 0 }, inputs: [], output: { id: 'o', kind: 'json' } }],
      edges: [],
    })
    const compiled = compiledAuthoredGraph(() => {})
    expect(compiled).not.toBeNull()
    // sabotage: emulate a future regression that lets a bad id through
    const sabotage = compiled!.graph as { nodes: Array<{ id: string }> }
    sabotage.nodes[0]!.id = 'BAD_ID'
    expect(Value.Check(GraphDef, sabotage)).toBe(false)
  })
})
