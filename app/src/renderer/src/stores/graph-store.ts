import { makeAutoObservable } from 'mobx'
import { forgeStore } from './forge-store'
import { promptStore } from './prompt-store'

export type PortKind = 'text' | 'json'
export type EdgeKind = 'data' | 'check' | 'field-map' | 'fan-in' | 'branch'
export type NodeKind = 'agent' | 'reduce'
export type AgentKind = 'zcode' | 'codex' | 'claude' | 'gemini' | 'grok'

export interface PortSpec {
  id: string
  kind: PortKind
}

export interface NodePromptRef {
  version: number
  hash: string
}

export interface GraphNodeModel {
  id: string
  kind: NodeKind
  agent: AgentKind | null
  label: string
  /** Provider model id. Empty string until set. */
  model: string
  /** Immutable pin to a frozen prompt. Omitted on old snapshots — never invented. */
  promptRef?: NodePromptRef
  position: { x: number; y: number }
  inputs: PortSpec[]
  output: PortSpec
}

/** loadGraph accepts snapshots that predate `model` / `promptRef`. */
type GraphNodeInput = Omit<GraphNodeModel, 'model' | 'promptRef'> & {
  model?: string
  promptRef?: NodePromptRef
}

export interface GraphEdgeModel {
  id: string
  source: string
  /** Output port id on the source node. */
  sourcePort: string
  target: string
  /** Input port id on the target node. */
  targetPort: string
  kind: EdgeKind
  /** Field mapping for field-map edges: target field → source field. */
  fieldMap?: Record<string, string>
  /** Exact payload match for branch arms. */
  when?: string
  /** Human-readable contract flowing across this edge (e.g. "json → json"). */
  onTheWire: string
  /** Last run status seen on this edge (P4 wires real history). */
  runStatus: 'idle' | 'ok' | 'failed' | 'running'
}

export const MAX_NODES = 40
export const MAX_INPUTS = 8

export interface AddNodeSpec {
  kind: NodeKind
  agent?: AgentKind | null
  label?: string
  inputs?: PortSpec[]
  output?: PortSpec
  position?: { x: number; y: number }
}

const AGENT_LABELS: Record<AgentKind, string> = {
  zcode: 'Zcode',
  codex: 'Codex',
  claude: 'Claude',
  gemini: 'Gemini',
  grok: 'Grok',
}

let idCounter = 0
function nextId(prefix: string, taken: Set<string>): string {
  let n = idCounter + 1
  while (taken.has(`${prefix}-${n}`)) n++
  idCounter = n
  return `${prefix}-${n}`
}

export class GraphStore {
  nodes = new Map<string, GraphNodeModel>()
  edges = new Map<string, GraphEdgeModel>()
  selectedNodeId: string | null = null
  selectedEdgeId: string | null = null
  lastError = ''
  /** Authored graph version (inv.row5): a gate that passes and publishes bumps it. */
  version = 7

  constructor() {
    makeAutoObservable(this)
  }

  /** Publish succeeded — the next graph version is created (v7 → v8 …). */
  bumpVersion(): void {
    this.version += 1
  }

  loadGraph(graph: { nodes: GraphNodeInput[]; edges: GraphEdgeModel[] }): void {
    // Atomic hydration: reject over-capacity loads and duplicate ids instead of
    // partially overwriting a live graph (P3 review, hydration invariant).
    if (graph.nodes.length > MAX_NODES) {
      this.lastError = `loadGraph: ${graph.nodes.length} nodes exceeds the ${MAX_NODES} contract maximum`
      return
    }
    const ids = new Set<string>()
    for (const node of graph.nodes) {
      if (ids.has(node.id)) {
        this.lastError = `loadGraph: duplicate node id ${node.id}`
        return
      }
      ids.add(node.id)
    }
    this.nodes.clear()
    this.edges.clear()
    this.selectedNodeId = null
    this.selectedEdgeId = null
    this.lastError = ''
    for (const node of graph.nodes) {
      this.nodes.set(node.id, { ...node, model: node.model ?? '', promptRef: node.promptRef })
    }
    for (const edge of graph.edges) this.edges.set(edge.id, edge)
    forgeStore.pruneAttachments([...this.nodes.keys()])
  }

  /** Full-fidelity canvas-graph snapshot (inv.row18): nodes with positions,
   *  kinds and ports; edges with kinds and port addressing — lossless. */
  exportGraph(): unknown {
    const nodes = [...this.nodes.values()].map((n) => ({
      id: n.id,
      kind: n.kind,
      agent: n.agent,
      label: n.label,
      model: n.model ?? '',
      position: { ...n.position },
      inputs: n.inputs.map((p) => ({ ...p })),
      output: { ...n.output },
      ...(n.promptRef ? { promptRef: { version: n.promptRef.version, hash: n.promptRef.hash } } : {}),
    }))
    const edges = [...this.edges.values()].map((e) => ({
      id: e.id,
      source: e.source,
      sourcePort: e.sourcePort,
      target: e.target,
      targetPort: e.targetPort,
      kind: e.kind,
      onTheWire: e.onTheWire,
      ...(e.fieldMap ? { fieldMap: { ...e.fieldMap } } : {}),
      ...(e.when ? { when: e.when } : {}),
    }))
    // `version` is the SNAPSHOT schema marker; `authoredVersion` carries the
    // graph's own version so a relaunch cannot regress it (P8 review r4).
    return { version: 1 as const, authoredVersion: this.version, nodes, edges }
  }

  /** Restores a canvas snapshot produced by exportGraph (Value.Check'd upstream). */
  loadGraphSnapshot(snap: unknown): void {
    const shape = snap as {
      version?: number
      authoredVersion?: number
      nodes?: Array<{ id: string; kind: NodeKind; agent: AgentKind | null; label: string; model?: string; promptRef?: NodePromptRef; position: { x: number; y: number }; inputs: PortSpec[]; output: PortSpec }>
      edges?: Array<{ id: string; source: string; sourcePort: string; target: string; targetPort: string; kind: EdgeKind; onTheWire: string; fieldMap?: Record<string, string>; when?: string }>
    }
    if (!shape || !Array.isArray(shape.nodes)) {
      this.lastError = 'loadGraphSnapshot: malformed snapshot'
      return
    }
    this.loadGraph({
      nodes: shape.nodes.map((n) => ({
        id: n.id,
        kind: n.kind,
        agent: n.agent,
        label: n.label,
        model: n.model ?? '',
        position: { ...n.position },
        inputs: n.inputs.map((p) => ({ ...p })),
        output: { ...n.output },
        ...(n.promptRef ? { promptRef: { version: n.promptRef.version, hash: n.promptRef.hash } } : {}),
      })),
      edges: (shape.edges ?? []).map((e) => ({
        id: e.id,
        source: e.source,
        sourcePort: e.sourcePort,
        target: e.target,
        targetPort: e.targetPort,
        kind: e.kind,
        onTheWire: e.onTheWire,
        runStatus: 'idle' as const,
        ...(e.fieldMap ? { fieldMap: { ...e.fieldMap } } : {}),
        ...(e.when ? { when: e.when } : {}),
      })),
    })
    // R5-05: the authored version advances only after a CLEAN load — loadGraph
    // signals rejection through lastError (capacity/duplicate checks above
    // return void), so a failed snapshot must leave the version untouched.
    if (
      this.lastError === '' &&
      typeof shape.authoredVersion === 'number' &&
      shape.authoredVersion > this.version
    ) {
      this.version = shape.authoredVersion
    }
  }

  /** Creates a node; returns its id, or null at the 40-node contract ceiling. */
  addNode(spec: AddNodeSpec): string | null {
    if (this.nodes.size >= MAX_NODES) {
      this.lastError = `graph holds the contract maximum of ${MAX_NODES} nodes`
      return null
    }
    if (spec.inputs && spec.inputs.length > MAX_INPUTS) {
      this.lastError = `a node accepts at most ${MAX_INPUTS} inputs`
      return null
    }
    const inputIds = new Set((spec.inputs ?? []).map((port) => port.id))
    if (inputIds.size !== (spec.inputs ?? []).length) {
      this.lastError = 'duplicate input port ids'
      return null
    }
    const id = nextId('node', new Set(this.nodes.keys()))
    const kind = spec.kind
    const node: GraphNodeModel = {
      id,
      kind,
      agent: kind === 'agent' ? (spec.agent ?? 'zcode') : null,
      label: spec.label ?? (kind === 'agent' && spec.agent ? AGENT_LABELS[spec.agent] : kind === 'reduce' ? 'Reduce' : 'Node'),
      model: '',
      promptRef: undefined,
      position: spec.position ?? { x: 120 + (this.nodes.size % 5) * 220, y: 120 + Math.floor(this.nodes.size / 5) * 160 },
      inputs: spec.inputs ?? [{ id: `${id}-in`, kind: 'json' }],
      output: spec.output ?? { id: `${id}-out`, kind: 'json' },
    }
    this.nodes.set(id, node)
    this.lastError = ''
    return id
  }

  removeNode(id: string): void {
    this.nodes.delete(id)
    for (const [edgeId, edge] of [...this.edges]) {
      if (edge.source === id || edge.target === id) {
        this.edges.delete(edgeId)
        if (this.selectedEdgeId === edgeId) this.selectedEdgeId = null
      }
    }
    if (this.selectedNodeId === id) this.selectedNodeId = null
    // a deleted node must not keep Forge attachments/budgets that a reused id
    // could inherit (P7 review r2)
    forgeStore.removeNodeState(id)
  }

  moveNode(id: string, x: number, y: number): void {
    const node = this.nodes.get(id)
    if (node) node.position = { x, y }
  }

  renameNode(id: string, label: string): void {
    const node = this.nodes.get(id)
    if (node) node.label = label
  }

  setNodeModel(id: string, model: string): void {
    const node = this.nodes.get(id)
    if (node) node.model = model
  }

  /** Pin a node to a frozen prompt. Captures `{ version, hash }` at attach time.
   *  Draft, archived, and unknown versions leave `promptRef` unset. */
  setNodePromptRef(id: string, version: number): void {
    const node = this.nodes.get(id)
    if (!node) {
      this.lastError = 'unknown node'
      return
    }
    const frozen = promptStore.frozenByVersion(version)
    if (!frozen) {
      const row = promptStore.versions.find((v) => v.version === version)
      this.lastError = row
        ? `prompt ref requires a frozen version, not ${row.label}`
        : `unknown prompt version v${version}`
      return
    }
    node.promptRef = { version: frozen.version, hash: frozen.hash }
    this.lastError = ''
  }

  setNodeAgent(id: string, agent: AgentKind): void {
    const node = this.nodes.get(id)
    if (node && node.kind === 'agent') node.agent = agent
  }

  selectNode(id: string | null): void {
    this.selectedNodeId = id
    this.selectedEdgeId = null
  }

  selectEdge(id: string | null): void {
    this.selectedEdgeId = id
    this.selectedNodeId = null
  }

  clearSelection(): void {
    this.selectedNodeId = null
    this.selectedEdgeId = null
  }

  get nodesList(): GraphNodeModel[] {
    return [...this.nodes.values()]
  }

  get edgesList(): GraphEdgeModel[] {
    return [...this.edges.values()]
  }

  removeEdge(id: string): void {
    this.edges.delete(id)
    if (this.selectedEdgeId === id) this.selectedEdgeId = null
  }

  node(id: string): GraphNodeModel | undefined {
    return this.nodes.get(id)
  }

  edge(id: string): GraphEdgeModel | undefined {
    return this.edges.get(id)
  }

  /** Incoming edges of a node, in admission order. */
  incoming(nodeId: string): GraphEdgeModel[] {
    return [...this.edges.values()].filter((edge) => edge.target === nodeId)
  }

  /**
   * Wires source.output → target.input. Returns the edge id, or null with
   * `lastError` set when the connection violates a rule:
   * self-loop · duplicate · kind mismatch · input capacity · reduce fan-in mix.
   */
  connect(source: string, target: string, requestedKind: EdgeKind = 'data'): string | null {
    const sourceNode = this.nodes.get(source)
    const targetNode = this.nodes.get(target)
    if (!sourceNode || !targetNode) {
      this.lastError = 'unknown node'
      return null
    }
    // Reduce targets aggregate their inputs: normalize the kind to fan-in so the
    // stored edge cannot disagree with the validation applied below.
    const kind: EdgeKind = targetNode.kind === 'reduce' ? 'fan-in' : requestedKind
    if (source === target) {
      this.lastError = 'a node cannot feed itself'
      return null
    }
    const duplicate = [...this.edges.values()].some(
      (edge) => edge.source === source && edge.target === target && edge.kind === kind,
    )
    if (duplicate) {
      this.lastError = `duplicate ${kind} edge already wired`
      return null
    }
    // Fan-in rule (inv.graph.fanin): every source feeding a reduce node must agree
    // on output kind. The first fan-in establishes the kind and retypes the node's
    // unused placeholder inputs so all 8 slots stay usable.
    if (targetNode.kind === 'reduce') {
      const kinds = new Set(this.incoming(target).map((edge) => this.nodes.get(edge.source)?.output.kind))
      kinds.add(sourceNode.output.kind)
      if (kinds.size > 1) {
        this.lastError = `fan-in mismatch at ${targetNode.label}: ${[...kinds].join(' vs ')}`
        return null
      }
      const established = [...kinds][0] as PortKind
      const existingTarget = this.incoming(target)
      for (const port of targetNode.inputs) {
        if (port.kind !== established && !existingTarget.some((edge) => edge.targetPort === port.id)) {
          port.kind = established
        }
      }
    } else {
      // Agent nodes: any declared input whose kind matches the source output is
      // admissible (heterogeneous inputs allowed). The free-compatible-port search
      // below decides; block only when none exists.
      if (!targetNode.inputs.some((port) => port.kind === sourceNode.output.kind)) {
        this.lastError = `kind mismatch: ${sourceNode.output.kind} source has no matching input on ${targetNode.label}`
        return null
      }
    }

    if (targetNode.kind === 'reduce' && this.incoming(target).length >= MAX_INPUTS) {
      this.lastError = `input capacity reached at ${targetNode.label}`
      return null
    }

    // Port addressing: pick a FREE input port whose kind matches the source output;
    // reduce nodes auto-create a matching port up to the contract ceiling. Agents
    // must have a declared compatible input (checked above).
    const occupied = new Set(this.incoming(target).map((edge) => edge.targetPort))
    let targetPort = targetNode.inputs.find(
      (port) => port.kind === sourceNode.output.kind && !occupied.has(port.id),
    )?.id
    if (!targetPort) {
      if (targetNode.kind === 'reduce' && targetNode.inputs.length < MAX_INPUTS) {
        // Allocate a non-colliding port id (P2 review: deriving from inputs.length
        // alone produced duplicate port ids).
        let n = targetNode.inputs.length
        let candidate = `${target}-in-${n}`
        while (targetNode.inputs.some((p) => p.id === candidate)) {
          n += 1
          candidate = `${target}-in-${n}`
        }
        targetPort = candidate
        targetNode.inputs = [...targetNode.inputs, { id: targetPort, kind: sourceNode.output.kind }]
      } else {
        this.lastError = `no free ${sourceNode.output.kind} input port on ${targetNode.label}`
        return null
      }
    }


    const id = nextId('edge', new Set(this.edges.keys()))
    this.edges.set(id, {
      id,
      source,
      sourcePort: sourceNode.output.id,
      target,
      targetPort,
      kind,
      onTheWire: `${sourceNode.output.kind} → ${targetNode.inputs.find((p) => p.id === targetPort)?.kind ?? sourceNode.output.kind}`,
      runStatus: 'idle',
    })
    this.lastError = ''
    return id
  }
}

export const graphStore = new GraphStore()
