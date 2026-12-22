import type { CanvasGraphT } from "@shared/contracts/graph";
import { canvasGraphRefusal } from "@shared/contracts/graph";
import {
  copyEdge,
  copyNode,
  isAgentKind,
  noteSeq,
  promptRefOf,
  type CanvasEdgeModel,
  type CanvasNodeModel,
  type GraphEditState,
  type LooseGraphInput,
  MAX_EDGES,
  MAX_NODES,
} from "./graph-model";

function resetEdit(state: GraphEditState): void {
  state.past = [];
  state.future = [];
  state.clip = null;
  state.dragSnap = null;
  state.selectedNodeIds = [];
  state.selectedEdgeIds = [];
  state.lastError = "";
  state.linking = false;
  state.connectSuppressed = false;
}

function install(state: GraphEditState, order: string[], nodes: CanvasNodeModel[], edges: CanvasEdgeModel[]): void {
  state.nodes.clear();
  state.edges.clear();
  state.order = order;
  for (const node of nodes) {
    state.nodes.set(node.id, copyNode(node));
    noteSeq(node.id);
  }
  for (const edge of edges) {
    state.edges.set(edge.id, copyEdge(edge));
    noteSeq(edge.id);
  }
  resetEdit(state);
}

/** Strict file replace. A failed check leaves the editing copy untouched. */
export function applyCanvas(state: GraphEditState, raw: unknown): boolean {
  const reason = canvasGraphRefusal(raw);
  if (reason) {
    state.lastError = reason;
    return false;
  }
  const graph = raw as CanvasGraphT;
  install(
    state,
    [...graph.order],
    graph.nodes.map((node) => ({
      id: node.id,
      label: node.label,
      agent: node.agent,
      model: node.model,
      md: node.md,
      purpose: node.purpose,
      position: { x: node.position.x, y: node.position.y },
      ...(node.promptRef
        ? {
            promptRef: {
              version: node.promptRef.version,
              hash: node.promptRef.hash,
            },
          }
        : {}),
    })),
    graph.edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
    })),
  );
  state.name = graph.name;
  state.authoredVersion = graph.authoredVersion;
  return true;
}

export function toCanvasGraph(state: GraphEditState): CanvasGraphT {
  const name = state.name.trim().slice(0, 80);
  return {
    version: 2,
    name: name === "" ? "graph" : name,
    authoredVersion: state.authoredVersion,
    order: [...state.order],
    nodes: state.order.flatMap((id) => {
      const node = state.nodes.get(id);
      return node ? [copyNode(node)] : [];
    }),
    edges: [...state.edges.values()].map(copyEdge),
  };
}

function looseNode(raw: LooseGraphInput["nodes"] extends (infer N)[] | undefined ? N : never): CanvasNodeModel | null {
  if (raw.kind === "reduce") return null;
  const agent = isAgentKind(raw.agent) ? raw.agent : "zcode";
  const promptRef = promptRefOf(raw.promptRef);
  return {
    id: raw.id,
    label: typeof raw.label === "string" && raw.label !== "" ? raw.label : "Agent",
    agent,
    model: typeof raw.model === "string" ? raw.model : "",
    md: typeof raw.md === "string" ? raw.md : "",
    purpose: typeof raw.purpose === "string" ? raw.purpose : "",
    position: {
      x: typeof raw.position?.x === "number" ? raw.position.x : 0,
      y: typeof raw.position?.y === "number" ? raw.position.y : 0,
    },
    ...(promptRef ? { promptRef } : {}),
  };
}

/** In-memory load. Extra legacy fields are ignored. Reduce nodes are skipped. */
export function loadLoose(state: GraphEditState, graph: LooseGraphInput): void {
  const nodes: CanvasNodeModel[] = [];
  const seen = new Set<string>();
  for (const raw of graph.nodes ?? []) {
    if (raw.kind === "reduce") continue;
    if (typeof raw.id !== "string" || raw.id === "") {
      state.lastError = "loadGraph: node is missing an id";
      return;
    }
    if (seen.has(raw.id)) {
      state.lastError = `loadGraph: duplicate node id ${raw.id}`;
      return;
    }
    seen.add(raw.id);
    const node = looseNode(raw);
    if (node) nodes.push(node);
  }
  if (nodes.length > MAX_NODES) {
    state.lastError = `loadGraph: ${nodes.length} nodes exceeds the ${MAX_NODES} contract maximum`;
    return;
  }
  const nodeIds = new Set(nodes.map((node) => node.id));
  const edges: CanvasEdgeModel[] = [];
  const edgeIds = new Set<string>();
  const pairs = new Set<string>();
  for (const raw of graph.edges ?? []) {
    if (typeof raw.id !== "string" || raw.id === "") continue;
    if (typeof raw.source !== "string" || typeof raw.target !== "string") continue;
    if (edgeIds.has(raw.id)) {
      state.lastError = `loadGraph: duplicate edge id ${raw.id}`;
      return;
    }
    if (raw.source === raw.target) continue;
    if (!nodeIds.has(raw.source) || !nodeIds.has(raw.target)) continue;
    const pair = `${raw.source}>${raw.target}`;
    if (pairs.has(pair)) continue;
    edgeIds.add(raw.id);
    pairs.add(pair);
    edges.push({ id: raw.id, source: raw.source, target: raw.target });
  }
  if (edges.length > MAX_EDGES) {
    state.lastError = `loadGraph: ${edges.length} edges exceeds the ${MAX_EDGES} contract maximum`;
    return;
  }
  const listed = Array.isArray(graph.order) ? graph.order.filter((id) => nodeIds.has(id)) : [];
  const order = listed.length > 0 ? listed : nodes.map((node) => node.id);
  for (const node of nodes) if (!order.includes(node.id)) order.push(node.id);
  const version = state.authoredVersion;
  install(state, order, nodes, edges);
  if (typeof graph.name === "string" && graph.name.trim() !== "") state.name = graph.name.trim().slice(0, 80);
  if (
    typeof graph.authoredVersion === "number" &&
    Number.isInteger(graph.authoredVersion) &&
    graph.authoredVersion >= 0
  ) {
    state.authoredVersion = graph.authoredVersion;
  } else {
    state.authoredVersion = version;
  }
}
