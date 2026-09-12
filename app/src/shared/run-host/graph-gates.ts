import type { GraphDefT, EvalGateT, GraphReduceNodeT } from '../contracts/graph'

function isReduceNode(node: GraphDefT['nodes'][number]): node is GraphReduceNodeT {
  return 'kind' in node && node.kind === 'reduce'
}

/**
 * Construction-time validation of the run graph: unique node ids, and eval gates
 * that reference known nodes, are unique per checker and respect the nodes[]
 * topological stage order. The chained-gate refusal (A→B, B→C) stands until the
 * P7 run-plan compiler derives transitive closure from authored edges.
 */
export function validateRunGraph(graph: GraphDefT): EvalGateT[] {
  const nodeIds = new Set(graph.nodes.map((n) => n.id))
  if (nodeIds.size !== graph.nodes.length) {
    throw new Error('run-host: graph has duplicate node ids')
  }
  const reduceIds = new Set(graph.nodes.filter(isReduceNode).map((n) => n.id))
  const branchWhenBySource = new Map<string, Set<string>>()
  for (const edge of graph.edges ?? []) {
    if (edge.source === edge.target) {
      throw new Error(`run-host: self-loop edge "${edge.id}" on ${edge.source}`)
    }
    if (!nodeIds.has(edge.source)) {
      throw new Error(`run-host: edge "${edge.id}" references unknown node ${edge.source}`)
    }
    if (!nodeIds.has(edge.target)) {
      throw new Error(`run-host: edge "${edge.id}" references unknown node ${edge.target}`)
    }
    if (edge.kind === 'field-map') {
      const keys = Object.keys(edge.fieldMap ?? {})
      if (keys.length === 0) {
        throw new Error(`run-host: field-map edge "${edge.id}" requires a non-empty fieldMap`)
      }
    }
    if (edge.kind === 'branch') {
      if (!edge.when) {
        throw new Error(`run-host: branch edge "${edge.id}" requires a non-empty when`)
      }
      let seen = branchWhenBySource.get(edge.source)
      if (!seen) {
        seen = new Set()
        branchWhenBySource.set(edge.source, seen)
      }
      if (seen.has(edge.when)) {
        throw new Error(`run-host: duplicate when "${edge.when}" on branch edges from ${edge.source}`)
      }
      seen.add(edge.when)
    }
    if (edge.kind === 'fan-in' && !reduceIds.has(edge.target)) {
      throw new Error(`run-host: fan-in edge "${edge.id}" must target a reduce node`)
    }
    if (reduceIds.has(edge.target) && edge.kind !== 'fan-in') {
      throw new Error(`run-host: ${edge.kind} edge "${edge.id}" cannot target reduce node ${edge.target}`)
    }
  }
  const nodeIndex = new Map(graph.nodes.map((n, i) => [n.id, i] as const))
  const gates = graph.gates ?? []
  const gateOwners = new Set<string>()
  for (const gate of gates) {
    if (!nodeIds.has(gate.at) || !nodeIds.has(gate.blocks)) {
      throw new Error(`run-host: eval gate references unknown node (${gate.at} → ${gate.blocks})`)
    }
    if (gateOwners.has(gate.at)) {
      throw new Error(`run-host: duplicate eval gate at node "${gate.at}"`)
    }
    gateOwners.add(gate.at)
    if ((nodeIndex.get(gate.at) ?? 0) >= (nodeIndex.get(gate.blocks) ?? 0)) {
      throw new Error(`run-host: eval gate ${gate.at} → ${gate.blocks} violates topological order`)
    }
    if (gates.some((other) => other.at === gate.blocks)) {
      throw new Error(`run-host: chained eval gate at "${gate.blocks}" is not supported until the run-plan compiler (P7)`)
    }
  }
  return gates
}
