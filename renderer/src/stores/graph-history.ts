import { runInAction } from "mobx";
import { MAX_HISTORY, copyEdge, copyNode, type CanvasSnap, type GraphEditState } from "./graph-model";

export function capture(state: GraphEditState): CanvasSnap {
  const nodes = state.order.flatMap((id) => {
    const node = state.nodes.get(id);
    return node ? [copyNode(node)] : [];
  });
  return {
    order: [...state.order],
    nodes,
    edges: [...state.edges.values()].map(copyEdge),
    selection: {
      nodes: [...state.selectedNodeIds],
      edges: [...state.selectedEdgeIds],
    },
  };
}

export function pushHistory(state: GraphEditState): void {
  if (state.applying) return;
  state.past.push(capture(state));
  if (state.past.length > MAX_HISTORY) state.past.shift();
  state.future = [];
}

export function restore(state: GraphEditState, snap: CanvasSnap): void {
  runInAction(() => {
    state.applying = true;
    state.nodes.clear();
    state.edges.clear();
    state.order = [...snap.order];
    for (const node of snap.nodes) state.nodes.set(node.id, copyNode(node));
    for (const edge of snap.edges) state.edges.set(edge.id, copyEdge(edge));
    state.selectedNodeIds = [...snap.selection.nodes];
    state.selectedEdgeIds = [...snap.selection.edges];
    state.lastError = "";
    state.linking = false;
    state.connectSuppressed = false;
    state.applying = false;
  });
}

export function undo(state: GraphEditState): void {
  if (state.applying || state.past.length === 0) return;
  const current = capture(state);
  const prev = state.past.pop();
  if (!prev) return;
  state.future.push(current);
  if (state.future.length > MAX_HISTORY) state.future.shift();
  restore(state, prev);
}

export function redo(state: GraphEditState): void {
  if (state.applying || state.future.length === 0) return;
  const next = state.future.pop();
  if (!next) return;
  state.past.push(capture(state));
  if (state.past.length > MAX_HISTORY) state.past.shift();
  restore(state, next);
}

export function beginDrag(state: GraphEditState): void {
  if (state.dragSnap || state.applying) return;
  state.dragSnap = capture(state);
}

export function commitDrag(state: GraphEditState): void {
  const before = state.dragSnap;
  state.dragSnap = null;
  if (!before || state.applying) return;
  if (!positionsChanged(before, state)) return;
  state.past.push(before);
  if (state.past.length > MAX_HISTORY) state.past.shift();
  state.future = [];
}

function positionsChanged(before: CanvasSnap, state: GraphEditState): boolean {
  if (before.nodes.length !== state.nodes.size) return true;
  for (const node of before.nodes) {
    const live = state.nodes.get(node.id);
    if (!live) return true;
    if (live.position.x !== node.position.x || live.position.y !== node.position.y) return true;
  }
  return false;
}
