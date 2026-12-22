import { pushHistory } from "./graph-history";
import {
  edgeCapError,
  isAgentKind,
  nodeCapError,
  sameIds,
  takeSeq,
  type AddNodeSpec,
  type AgentKind,
  type GraphEditState,
  MAX_EDGES,
  MAX_NODES,
} from "./graph-model";

export function addNode(state: GraphEditState, spec: AddNodeSpec = {}): string | null {
  if (state.nodes.size >= MAX_NODES) {
    state.lastError = nodeCapError();
    return null;
  }
  pushHistory(state);
  const count = state.nodes.size;
  const { n, id } = takeSeq(new Set(state.nodes.keys()), "node-new");
  const agent = isAgentKind(spec.agent) ? spec.agent : "zcode";
  state.nodes.set(id, {
    id,
    label: spec.label && spec.label !== "" ? spec.label : `Agent ${n}`,
    agent,
    model: typeof spec.model === "string" ? spec.model : "",
    md: spec.md && spec.md !== "" ? spec.md : `agent-${n}.md`,
    purpose: typeof spec.purpose === "string" ? spec.purpose : "New agent.",
    position: spec.position ?? {
      x: 12 + (count % 5) * 200,
      y: 240 + Math.floor(count / 5) * 150,
    },
  });
  state.order.push(id);
  state.selectedNodeIds = [id];
  state.selectedEdgeIds = [];
  state.lastError = "";
  return id;
}

export function connect(state: GraphEditState, source: string, target: string): string | null {
  if (!state.nodes.has(source) || !state.nodes.has(target)) {
    state.lastError = "unknown node";
    return null;
  }
  if (source === target) {
    state.lastError = "a node cannot feed itself";
    return null;
  }
  const existing = [...state.edges.values()].find((edge) => edge.source === source && edge.target === target);
  if (existing) {
    state.selectedNodeIds = [];
    state.selectedEdgeIds = [existing.id];
    state.lastError = "";
    return existing.id;
  }
  if (state.edges.size >= MAX_EDGES) {
    state.lastError = edgeCapError();
    return null;
  }
  pushHistory(state);
  const { id } = takeSeq(new Set(state.edges.keys()), "edge-new");
  state.edges.set(id, { id, source, target });
  state.selectedNodeIds = [];
  state.selectedEdgeIds = [id];
  state.lastError = "";
  return id;
}

export function move(state: GraphEditState, id: string, x: number, y: number): void {
  const node = state.nodes.get(id);
  if (!node) return;
  node.position = { x, y };
}

function dropNode(state: GraphEditState, id: string): void {
  state.nodes.delete(id);
  state.order = state.order.filter((item) => item !== id);
  for (const [edgeId, edge] of [...state.edges]) {
    if (edge.source === id || edge.target === id) state.edges.delete(edgeId);
  }
}

export function removeNode(state: GraphEditState, id: string): void {
  if (!state.nodes.has(id)) return;
  pushHistory(state);
  dropNode(state, id);
  state.selectedNodeIds = state.selectedNodeIds.filter((item) => item !== id);
  state.selectedEdgeIds = state.selectedEdgeIds.filter((edgeId) => state.edges.has(edgeId));
}

export function removeSelection(state: GraphEditState): void {
  const dropNodes = state.selectedNodeIds.filter((id) => state.nodes.has(id));
  const dropEdges = state.selectedEdgeIds.filter((id) => state.edges.has(id));
  if (dropNodes.length === 0 && dropEdges.length === 0) return;
  pushHistory(state);
  const gone = new Set(dropNodes);
  for (const id of dropNodes) dropNode(state, id);
  for (const [edgeId, edge] of [...state.edges]) {
    if (dropEdges.includes(edgeId) || gone.has(edge.source) || gone.has(edge.target)) state.edges.delete(edgeId);
  }
  state.selectedNodeIds = [];
  state.selectedEdgeIds = [];
  state.lastError = "";
}

export function select(state: GraphEditState, nodes: string[], edges: string[]): void {
  if (!sameIds(state.selectedNodeIds, nodes)) state.selectedNodeIds = nodes;
  if (!sameIds(state.selectedEdgeIds, edges)) state.selectedEdgeIds = edges;
}

export function toggleNode(state: GraphEditState, id: string): void {
  if (!state.nodes.has(id)) return;
  state.selectedNodeIds = state.selectedNodeIds.includes(id)
    ? state.selectedNodeIds.filter((item) => item !== id)
    : [...state.selectedNodeIds, id];
}

export function toggleEdge(state: GraphEditState, id: string): void {
  if (!state.edges.has(id)) return;
  state.selectedEdgeIds = state.selectedEdgeIds.includes(id)
    ? state.selectedEdgeIds.filter((item) => item !== id)
    : [...state.selectedEdgeIds, id];
}

export function clearSelection(state: GraphEditState): void {
  select(state, [], []);
}

export function selectAll(state: GraphEditState): void {
  select(state, [...state.order], [...state.edges.keys()]);
}

function setText(state: GraphEditState, id: string, field: "label" | "md" | "purpose", value: string): void {
  const node = state.nodes.get(id);
  if (!node || node[field] === value) return;
  pushHistory(state);
  node[field] = value;
  state.lastError = "";
}

export function setLabel(state: GraphEditState, id: string, label: string): void {
  setText(state, id, "label", label);
}

export function setMd(state: GraphEditState, id: string, md: string): void {
  setText(state, id, "md", md);
}

export function setPurpose(state: GraphEditState, id: string, purpose: string): void {
  setText(state, id, "purpose", purpose);
}

export function setAgent(state: GraphEditState, id: string, agent: AgentKind): void {
  const node = state.nodes.get(id);
  if (!node || (node.agent === agent && node.model === "")) return;
  pushHistory(state);
  node.agent = agent;
  node.model = "";
  state.lastError = "";
}

export function setModel(state: GraphEditState, id: string, model: string): void {
  const node = state.nodes.get(id);
  if (!node || node.model === model) return;
  pushHistory(state);
  node.model = model;
  state.lastError = "";
}

export function setNodePromptRef(
  state: GraphEditState,
  id: string,
  ref: { version: number; hash: string } | null,
): void {
  const node = state.nodes.get(id);
  if (!node) return;
  if (ref === null) {
    if (!node.promptRef) return;
  } else if (node.promptRef?.version === ref.version && node.promptRef.hash === ref.hash) return;
  pushHistory(state);
  if (ref) node.promptRef = { version: ref.version, hash: ref.hash };
  else delete node.promptRef;
  state.lastError = "";
}
