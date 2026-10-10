import { runInAction } from 'mobx'
import { Value } from '@sinclair/typebox/value'
import type { CompiledPrompt } from '@shared/forge/compiler'
import { GraphDef } from '@shared/contracts/graph'
import { graphStore } from './graph-store'
import { forgeStore } from './forge-store'
import { promptStore } from './prompt-store'

/** Authored-canvas default gate threshold (rubric 0–10): check edges drawn on
 *  the canvas gate their target until per-gate scores are authored (P9). */
export const DEFAULT_GATE_MIN_SCORE = 8

export interface CompiledAuthored {
  graph: unknown
  skillsByNode: unknown
}

/**
 * The authored canvas graph as a runnable GraphDef (P8 review r3): nodes are
 * emitted in TOPOLOGICAL order over the canvas edges — canvas insertion order
 * is draw order, not execution order, and the engine executes the array
 * sequence. Graphs carrying semantics the engine cannot honor yet (cycles,
 * branch edges without `when`) are REFUSED, never silently dropped: a run
 * that claims ok while ignoring authored semantics is a false success. Returns
 * PLAIN data — MobX proxies (ports) cannot cross the IPC structured clone
 * (P8 review r2).
 */
export function compiledAuthoredGraph(onRefuse: (reason: string) => void): CompiledAuthored | null {
  const nodes = [...graphStore.nodes.values()]
  const edges = [...graphStore.edges.values()]
  const planNodes = nodes.filter((n) => n.kind === 'reduce' || (n.kind === 'agent' && n.agent))
  if (planNodes.length !== nodes.length) {
    onRefuse('live runs need agent-only graphs — reduce/branch nodes arrive with the run-plan compiler (P9)')
    return null
  }
  const agentNodes = planNodes.filter((n) => n.kind === 'agent' && n.agent)
  // R9-01: an empty canvas would produce a graph the contract itself refuses
  // (minItems 1) — refuse locally where the reason can be shown.
  if (agentNodes.length === 0) {
    onRefuse('the canvas has no agent nodes to run')
    return null
  }
  // Kahn topological sort over every canvas edge between plan nodes
  const indeg = new Map<string, number>()
  const adj = new Map<string, string[]>()
  for (const n of planNodes) {
    indeg.set(n.id, 0)
    adj.set(n.id, [])
  }
  // R4-01: a branch edge without `when` cannot select an arm — refuse, don't
  // drop. Self-loops are trivial cycles. Both are refused, not dropped.
  for (const e of edges) {
    if (e.kind === 'branch' && !e.when) {
      onRefuse('live runs refuse a branch edge without when')
      return null
    }
    // R5-03: an edge to or from a nonexistent node is authored garbage —
    // silently dropping it could hide semantics the user believes exist.
    if (!indeg.has(e.source) || !indeg.has(e.target)) {
      onRefuse(`live runs refuse dangling edges — "${e.id}" references a node that is not on the canvas`)
      return null
    }
    if (e.source === e.target) {
      onRefuse('live runs refuse self-loop edges on a node')
      return null
    }
    adj.get(e.source)!.push(e.target)
    indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1)
  }
  const ready = [...indeg.entries()].filter(([, d]) => d === 0).map(([id]) => id)
  const order: string[] = []
  while (ready.length > 0) {
    const id = ready.shift()!
    order.push(id)
    for (const t of adj.get(id) ?? []) {
      const d = (indeg.get(t) ?? 0) - 1
      indeg.set(t, d)
      if (d === 0) ready.push(t)
    }
  }
  if (order.length !== planNodes.length) {
    onRefuse('live runs refuse cyclic graphs — every edge must flow forward')
    return null
  }
  const byId = new Map(planNodes.map((n) => [n.id, n]))
  // The wire contract caps labels at 80 chars; the canvas happily holds more
  // (a task pasted into the label field is the classic case). Refuse HERE with
  // the reason instead of dying at main with an opaque "invalid run request".
  for (const n of planNodes) {
    if (n.label.length > 80) {
      onRefuse(
        `node label is ${n.label.length} characters (contract allows 80) — keep the label short and put the task in the node's prompt (Studio → freeze → pin the version)`,
      )
      return null
    }
  }
  // Compile each agent ONCE and refuse over-budget context BEFORE IPC (P8
  // review r8): pinned skills are never truncated by the compiler, so an
  // over-budget node would ship a prompt the live-start contract rejects —
  // dying at main with "invalid run request" and no execution at all.
  const compiledByNode = new Map<string, CompiledPrompt>()
  for (const id of order) {
    const n = byId.get(id)!
    if (n.kind === 'reduce') continue
    let task: string
    if (n.promptRef) {
      const frozen = promptStore.frozenByVersion(n.promptRef.version)
      if (!frozen) {
        onRefuse(`live runs refuse a missing prompt ref — frozen version ${n.promptRef.version} is unknown`)
        return null
      }
      if (frozen.hash !== n.promptRef.hash) {
        onRefuse(`live runs refuse a prompt ref hash mismatch on node "${n.label}"`)
        return null
      }
      task = frozen.text
    } else {
      task = promptStore.latestFrozenText ?? n.label
    }
    compiledByNode.set(id, forgeStore.compileForNode(n.id, task))
  }
  for (const [id, compiled] of compiledByNode) {
    if (!compiled.withinBudget) {
      const n = byId.get(id)!
      onRefuse(
        `node "${n.label}" (${id}) compiles to ${compiled.totalTokens.toLocaleString('en-US')} tok over its ${compiled.budgetTokens.toLocaleString('en-US')} tok budget — pinned skills are never truncated; raise the budget or detach skills`,
      )
      return null
    }
  }
  // Each node's attached skills ride the request under ITS OWN key: the run
  // host materializes them into that node's private workspace, so advertised
  // paths are real and nodes cannot see each other's skills (P8 review r4).
  const skillsByNode: Record<string, unknown[]> = {}
  for (const n of agentNodes) {
    const attached = (forgeStore.attachments[n.id] ?? [])
      .map((a) => forgeStore.skills.find((sk) => sk.id === a.skillId))
      .filter((sk) => sk !== undefined)
    if (attached.length > 0) skillsByNode[n.id] = attached
  }
  const compiled = JSON.parse(
    JSON.stringify({
      graph: {
        id: 'authored',
        nodes: order.map((id) => {
          const n = byId.get(id)!
          if (n.kind === 'reduce') {
            return {
              id: n.id,
              kind: 'reduce',
              label: n.label,
              inputs: n.inputs,
              output: n.output,
            }
          }
          return {
            id: n.id,
            agent: n.agent,
            label: n.label,
            prompt: compiledByNode.get(id)!.promptText,
            inputs: n.inputs,
            output: n.output,
            ...(n.model !== undefined ? { model: n.model } : {}),
          }
        }),
        gates: edges
          .filter((e) => e.kind === 'check' && byId.has(e.source) && byId.has(e.target))
          .map((e) => ({ at: e.source, blocks: e.target, minScore: DEFAULT_GATE_MIN_SCORE })),
        edges: edges
          .filter(
            (e) =>
              (e.kind === 'data' || e.kind === 'check' || e.kind === 'field-map' || e.kind === 'fan-in' || e.kind === 'branch') &&
              byId.has(e.source) &&
              byId.has(e.target),
          )
          .map((e) => ({
            id: e.id,
            source: e.source,
            target: e.target,
            kind: e.kind,
            ...(e.fieldMap ? { fieldMap: { ...e.fieldMap } } : {}),
            ...(e.kind === 'branch' && e.when ? { when: e.when } : {}),
          })),
      },
      skillsByNode,
    }),
  ) as CompiledAuthored
  // Last-line defense before IPC: the assembled artifact must satisfy the
  // wire contract. Anything that slipped past the specific guards above is
  // refused with the schema's own path+message — never a one-way trip to
  // main's opaque "invalid run request".
  if (!Value.Check(GraphDef, compiled.graph)) {
    const detail = [...Value.Errors(GraphDef, compiled.graph)]
      .slice(0, 3)
      .map((e) => `${e.path || '(root)'}: ${e.message}`)
      .join('; ')
    onRefuse(`compiled graph violates the run contract — ${detail}`)
    return null
  }
  return compiled
}

/** Convenience for the refusal path: record the reason on the run store. */
export function refuseWith(record: (message: string) => void): (reason: string) => void {
  return (reason: string) => runInAction(() => record(reason))
}
