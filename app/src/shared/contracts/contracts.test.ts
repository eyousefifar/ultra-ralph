import { Value } from '@sinclair/typebox/value'
import { AgentKind, GraphDef, GraphNode, NodePort } from './graph'
import { NodeRunStatus, RunEvent } from './run'
import { ControlRequest, HostMessage, UpdateDownloadedNotice } from './protocol'

const validNode = {
  id: 'node-spec',
  agent: 'zcode',
  label: 'Spec',
  prompt: 'Write the spec',
  inputs: [],
  output: { id: 'spec-out', kind: 'json' },
}

const validGraph = {
  id: 'graph-content',
  nodes: [validNode],
}

describe('graph contracts', () => {
  it('accepts a well-formed node and graph', () => {
    expect(Value.Check(GraphNode, validNode)).toBe(true)
    expect(Value.Check(GraphDef, validGraph)).toBe(true)
  })

  it('rejects unknown agent kinds', () => {
    expect(Value.Check(AgentKind, 'gpt4')).toBe(false)
  })

  it('rejects node ids outside the node- namespace', () => {
    expect(Value.Check(GraphNode, { ...validNode, id: 'spec' })).toBe(false)
  })

  it('rejects graphs with zero or more than 40 nodes', () => {
    expect(Value.Check(GraphDef, { id: 'g', nodes: [] })).toBe(false)
    const tooMany = { id: 'g', nodes: Array.from({ length: 41 }, (_, i) => ({ ...validNode, id: `node-n${i}` })) }
    expect(Value.Check(GraphDef, tooMany)).toBe(false)
  })

  it('rejects empty labels and prompts', () => {
    expect(Value.Check(GraphNode, { ...validNode, label: '' })).toBe(false)
    expect(Value.Check(GraphNode, { ...validNode, prompt: '' })).toBe(false)
  })

  it('accepts an optional model string, including empty, and rejects extra properties', () => {
    expect(Value.Check(GraphNode, validNode)).toBe(true)
    expect(Value.Check(GraphNode, { ...validNode, model: 'UNIQUE_MODEL_OMEGA' })).toBe(true)
    expect(Value.Check(GraphNode, { ...validNode, model: '' })).toBe(true)
    expect(Value.Check(GraphNode, { ...validNode, unexpected: true })).toBe(false)
  })
})

describe('run event contracts', () => {
  const base = { runId: 'run-abc123', at: 1725300000000, seq: 1 }

  it('discriminates every event kind of the union', () => {
    expect(Value.Check(RunEvent, { ...base, type: 'run-started' })).toBe(true)
    expect(Value.Check(RunEvent, { ...base, type: 'node-status', nodeId: 'node-spec', status: 'queued' })).toBe(true)
    expect(Value.Check(RunEvent, { ...base, type: 'node-log', nodeId: 'node-spec', level: 'info', line: 'hello' })).toBe(true)
    expect(Value.Check(RunEvent, { ...base, type: 'node-usage', nodeId: 'node-spec', tokens: 1284, costUsd: 0.42 }))
    expect(Value.Check(RunEvent, { ...base, type: 'run-finished', status: 'ok', totalTokens: 1284, totalCostUsd: 0.42, dropped: 0, ackedThrough: 12 })).toBe(true)
  })

  it('rejects unknown kinds and invalid statuses', () => {
    expect(Value.Check(RunEvent, { ...base, type: 'telemetry' })).toBe(false)
    expect(Value.Check(RunEvent, { ...base, type: 'node-status', nodeId: 'node-spec', status: 'pending' })).toBe(false)
    expect(Value.Check(NodeRunStatus, 'cancelled')).toBe(false)
  })

  it('rejects negative usage and oversized log lines', () => {
    expect(Value.Check(RunEvent, { ...base, type: 'node-usage', nodeId: 'node-spec', tokens: -1, costUsd: 0 })).toBe(false)
    expect(Value.Check(RunEvent, { ...base, type: 'node-log', nodeId: 'node-spec', level: 'info', line: 'x'.repeat(2001) })).toBe(false)
  })

  it('rejects malformed run ids', () => {
    expect(Value.Check(RunEvent, { ...base, type: 'run-started', runId: 'abc' })).toBe(false)
  })
})

describe('control protocol contracts', () => {
  it('accepts a start-run request with graph and mode', () => {
    const req = { kind: 'start-run', graph: validGraph, mode: 'mock' }
    expect(Value.Check(ControlRequest, req)).toBe(true)
  })

  it('accepts cancel, ack and ping', () => {
    expect(Value.Check(ControlRequest, { kind: 'cancel-run', runId: 'run-abc123' })).toBe(true)
    expect(Value.Check(ControlRequest, { kind: 'ack', runId: 'run-abc123', upTo: 12 })).toBe(true)
    expect(Value.Check(ControlRequest, { kind: 'ping' })).toBe(true)
  })

  it('accepts a mock start-run without a graph (fixture supplies it)', () => {
    expect(Value.Check(ControlRequest, { kind: 'start-run', mode: 'mock', fixture: 'graph-run.json' })).toBe(true)
  })

  it('accepts a replay start-run carrying fromNode (inv.row9)', () => {
    expect(Value.Check(ControlRequest, { kind: 'start-run', mode: 'mock', fixture: 'graph-run.json', fromNode: 'node-check' })).toBe(true)
    expect(Value.Check(ControlRequest, { kind: 'start-run', mode: 'mock', fixture: 'g.json', fromNode: 'bogus' })).toBe(false)
  })

  it('rejects unknown modes and negative acks', () => {
    expect(Value.Check(ControlRequest, { kind: 'start-run', graph: validGraph, mode: 'turbo' })).toBe(false)
    expect(Value.Check(ControlRequest, { kind: 'ack', runId: 'run-abc123', upTo: -1 })).toBe(false)
  })
})

describe('updater notices (dedicated channel, never run-error)', () => {
  it('accepts update-available and a versioned update-downloaded', () => {
    expect(Value.Check(HostMessage, { kind: 'update-available' })).toBe(true)
    expect(Value.Check(UpdateDownloadedNotice, { kind: 'update-downloaded', version: '0.1.1' })).toBe(true)
    expect(Value.Check(HostMessage, { kind: 'update-downloaded', version: '0.1.1' })).toBe(true)
  })

  it('rejects an update-downloaded notice without a version', () => {
    expect(Value.Check(UpdateDownloadedNotice, { kind: 'update-downloaded' })).toBe(false)
    expect(Value.Check(HostMessage, { kind: 'update-downloaded' })).toBe(false)
  })
})

describe('eval gate contracts (P5, inv.rows 5-6)', () => {
  const base = { runId: 'run-abc123', at: 1725300000000, seq: 1 }
  const gatedGraph = {
    id: 'graph-gated',
    nodes: [
      validNode,
      { ...validNode, id: 'node-check', agent: 'claude' },
      { ...validNode, id: 'node-publish', agent: 'claude' },
    ],
    gates: [{ at: 'node-check', blocks: 'node-publish', minScore: 8 }],
  }

  it('accepts a graph with an eval gate and rejects out-of-range scores', () => {
    expect(Value.Check(GraphDef, gatedGraph)).toBe(true)
    expect(Value.Check(GraphDef, { ...gatedGraph, gates: [{ at: 'node-check', blocks: 'node-publish', minScore: 11 }] })).toBe(false)
  })

  it('accepts node-result and gate-eval events', () => {
    expect(Value.Check(RunEvent, { ...base, type: 'node-result', nodeId: 'node-check', score: 9 })).toBe(true)
    expect(Value.Check(RunEvent, { ...base, type: 'node-result', nodeId: 'node-check', score: 12 })).toBe(false)
    expect(
      Value.Check(RunEvent, {
        ...base, type: 'gate-eval', nodeId: 'node-check', blocks: 'node-publish',
        score: 6, threshold: 8, passed: false, attempt: 2,
      }),
    ).toBe(true)
    expect(
      Value.Check(RunEvent, { ...base, type: 'gate-eval', nodeId: 'node-check', blocks: 'node-publish', score: 6, threshold: 8, passed: 'nope', attempt: 2 }),
    ).toBe(false)
  })

  it('accepts attempt-stamped node events and the reused status', () => {
    expect(Value.Check(RunEvent, { ...base, type: 'node-log', nodeId: 'node-check', level: 'info', line: 'retrying', attempt: 2 })).toBe(true)
    expect(Value.Check(RunEvent, { ...base, type: 'node-log', nodeId: 'node-check', level: 'info', line: 'x', attempt: 0 })).toBe(false)
    expect(Value.Check(RunEvent, { ...base, type: 'node-status', nodeId: 'node-spec', status: 'reused' })).toBe(true)
  })
})

describe('graph edge contracts (M2)', () => {
  const downstream = { ...validNode, id: 'node-check', agent: 'claude' as const }
  const dataEdge = { id: 'edge-a-c', source: 'node-spec', target: 'node-check', kind: 'data' as const }
  const edgedGraph = { id: 'graph-edged', nodes: [validNode, downstream], edges: [dataEdge] }

  it('accepts a graph with a data edge', () => {
    expect(Value.Check(GraphDef, edgedGraph)).toBe(true)
  })

  it('still accepts a graph that omits edges', () => {
    expect(Value.Check(GraphDef, validGraph)).toBe(true)
    expect(validGraph).not.toHaveProperty('edges')
  })

  it('rejects extra properties on an otherwise valid data edge', () => {
    expect(Value.Check(GraphDef, edgedGraph)).toBe(true)
    expect(Value.Check(GraphDef, { ...edgedGraph, edges: [{ ...dataEdge, sourcePort: 'spec-out' }] })).toBe(false)
    expect(Value.Check(GraphDef, { ...edgedGraph, edges: [{ ...dataEdge, onTheWire: 'json' }] })).toBe(false)
    expect(Value.Check(GraphDef, { ...edgedGraph, edges: [{ ...dataEdge, runStatus: 'idle' }] })).toBe(false)
  })

  it('accepts a field-map edge with fieldMap and rejects unknown edge kinds', () => {
    const fieldMapGraph = {
      id: 'graph-field-map',
      nodes: [validNode, downstream],
      edges: [{
        id: 'edge-fm',
        source: 'node-spec',
        target: 'node-check',
        kind: 'field-map',
        fieldMap: { title: 'headline' },
      }],
    }
    expect(Value.Check(GraphDef, fieldMapGraph)).toBe(true)
    expect(Value.Check(GraphDef, {
      ...fieldMapGraph,
      edges: [{
        id: 'edge-br',
        source: 'node-spec',
        target: 'node-check',
        kind: 'branch',
        when: 'UNIQUE_ARM_LEFT',
      }],
    })).toBe(true)
    expect(Value.Check(GraphDef, {
      ...fieldMapGraph,
      edges: [{ id: 'edge-tp', source: 'node-spec', target: 'node-check', kind: 'teleport' }],
    })).toBe(false)
  })
})

describe('graph port required keys (M2)', () => {
  it('accepts a port with required: [UNIQUE_REQUIRED_KEY] and graphs that omit required', () => {
    expect(Value.Check(NodePort, { id: 'spec-out', kind: 'json', required: ['UNIQUE_REQUIRED_KEY'] })).toBe(true)
    expect(Value.Check(GraphNode, {
      ...validNode,
      output: { id: 'spec-out', kind: 'json', required: ['UNIQUE_REQUIRED_KEY'] },
    })).toBe(true)
    expect(Value.Check(GraphDef, {
      id: 'graph-required',
      nodes: [{ ...validNode, output: { id: 'spec-out', kind: 'json', required: ['UNIQUE_REQUIRED_KEY'] } }],
    })).toBe(true)
    expect(Value.Check(NodePort, { id: 'spec-out', kind: 'json' })).toBe(true)
    expect(Value.Check(GraphDef, validGraph)).toBe(true)
    expect(validNode.output).not.toHaveProperty('required')
  })

  it('rejects extra properties on a port and invalid required entries', () => {
    expect(Value.Check(NodePort, {
      id: 'spec-out',
      kind: 'json',
      required: ['UNIQUE_REQUIRED_KEY'],
      extra: true,
    })).toBe(false)
    expect(Value.Check(GraphNode, {
      ...validNode,
      output: { id: 'spec-out', kind: 'json', required: ['UNIQUE_REQUIRED_KEY'], extra: true },
    })).toBe(false)
    expect(Value.Check(NodePort, { id: 'spec-out', kind: 'json', required: [''] })).toBe(false)
    expect(Value.Check(NodePort, {
      id: 'spec-out',
      kind: 'json',
      required: Array.from({ length: 9 }, (_, i) => `k${i}`),
    })).toBe(false)
  })
})

describe('graph port JSON Schema documents (M2)', () => {
  const titleSchema = {
    type: 'object' as const,
    properties: { title: { type: 'string' as const } },
    required: ['title'],
    additionalProperties: false,
  }

  it('accepts a port with a schema document and still Checks required-only ports', () => {
    expect(Value.Check(NodePort, { id: 'spec-out', kind: 'json', schema: titleSchema })).toBe(true)
    expect(Value.Check(GraphNode, {
      ...validNode,
      output: { id: 'spec-out', kind: 'json', schema: titleSchema },
    })).toBe(true)
    expect(Value.Check(GraphDef, {
      id: 'graph-json-schema',
      nodes: [{ ...validNode, output: { id: 'spec-out', kind: 'json', schema: titleSchema } }],
    })).toBe(true)
    expect(Value.Check(NodePort, { id: 'spec-out', kind: 'json', required: ['UNIQUE_REQUIRED_KEY'] })).toBe(true)
    expect(Value.Check(GraphDef, {
      id: 'graph-required-only',
      nodes: [{ ...validNode, output: { id: 'spec-out', kind: 'json', required: ['UNIQUE_REQUIRED_KEY'] } }],
    })).toBe(true)
    expect(Value.Check(NodePort, { id: 'spec-out', kind: 'json' })).toBe(true)
  })

  it('rejects properties.title.type array and extra schema fields', () => {
    const arrayProperty = { type: 'object' as const, properties: { title: { type: 'array' } } }
    expect(Value.Check(NodePort, { id: 'spec-out', kind: 'json', schema: arrayProperty })).toBe(false)
    expect(Value.Check(GraphDef, {
      id: 'graph-schema-array',
      nodes: [{ ...validNode, output: { id: 'spec-out', kind: 'json', schema: arrayProperty } }],
    })).toBe(false)
    expect(Value.Check(NodePort, {
      id: 'spec-out',
      kind: 'json',
      schema: { type: 'object', extra: true },
    })).toBe(false)
    expect(Value.Check(GraphDef, {
      id: 'graph-schema-extra',
      nodes: [{ ...validNode, output: { id: 'spec-out', kind: 'json', schema: { type: 'object', extra: true } } }],
    })).toBe(false)
  })
})

describe('graph reduce / fan-in contracts (M2)', () => {
  const reduceNode = {
    id: 'node-r',
    kind: 'reduce' as const,
    label: 'Join',
    inputs: [{ id: 'rin', kind: 'json' as const }],
    output: { id: 'rout', kind: 'json' as const },
  }
  const worker = { ...validNode, id: 'node-a', label: 'A' }
  const reduceGraph = {
    id: 'graph-reduce',
    nodes: [worker, reduceNode],
    edges: [{ id: 'e-fan', source: 'node-a', target: 'node-r', kind: 'fan-in' as const }],
  }

  it('accepts a GraphDef with a reduce node and fan-in edges', () => {
    expect(Value.Check(GraphDef, reduceGraph)).toBe(true)
    expect(Value.Check(GraphDef, {
      ...reduceGraph,
      nodes: [{ ...reduceNode, merge: 'concat' }, worker],
    })).toBe(true)
  })

  it('accepts an omitted merge (default concat) and still Checks agent-only graphs', () => {
    expect(reduceNode).not.toHaveProperty('merge')
    expect(Value.Check(GraphDef, reduceGraph)).toBe(true)
    expect(Value.Check(GraphDef, validGraph)).toBe(true)
    expect(validGraph).not.toHaveProperty('edges')
    expect(Value.Check(GraphNode, validNode)).toBe(true)
  })

  it('rejects extra properties on a reduce node (no agent/prompt)', () => {
    expect(Value.Check(GraphDef, {
      ...reduceGraph,
      nodes: [worker, { ...reduceNode, agent: 'zcode', prompt: 'nope' }],
    })).toBe(false)
    expect(Value.Check(GraphDef, {
      ...reduceGraph,
      nodes: [worker, { ...reduceNode, merge: 'zip' }],
    })).toBe(false)
  })
})
