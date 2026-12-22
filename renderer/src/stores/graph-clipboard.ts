import { pushHistory } from "./graph-history";
import {
  edgeCapError,
  nodeCapError,
  takeSeq,
  type Clip,
  type GraphEditState,
  MAX_EDGES,
  MAX_NODES,
} from "./graph-model";
import { removeSelection } from "./graph-edit";

export function copy(state: GraphEditState): boolean {
  const ids = state.selectedNodeIds.filter((id) => state.nodes.has(id));
  if (ids.length === 0) return false;
  const idSet = new Set(ids);
  state.clip = {
    nodes: ids.map((id) => {
      const node = state.nodes.get(id)!;
      return {
        id,
        label: node.label,
        agent: node.agent,
        model: node.model,
        md: node.md,
        purpose: node.purpose,
        ...(node.promptRef ? { promptRef: { version: node.promptRef.version, hash: node.promptRef.hash } } : {}),
        x: node.position.x,
        y: node.position.y,
      };
    }),
    edges: [...state.edges.values()]
      .filter((edge) => idSet.has(edge.source) && idSet.has(edge.target))
      .map((edge) => ({ source: edge.source, target: edge.target })),
  };
  return true;
}

export function paste(state: GraphEditState): boolean {
  const clip = state.clip;
  if (!clip || clip.nodes.length === 0) return false;
  if (state.nodes.size + clip.nodes.length > MAX_NODES) {
    state.lastError = nodeCapError();
    return false;
  }
  if (state.edges.size + clip.edges.length > MAX_EDGES) {
    state.lastError = edgeCapError();
    return false;
  }
  pushHistory(state);
  const takenNodes = new Set(state.nodes.keys());
  const map = new Map<string, string>();
  const newNodes: string[] = [];
  for (const item of clip.nodes) {
    const { id } = takeSeq(takenNodes, "node-new");
    takenNodes.add(id);
    map.set(item.id, id);
    state.nodes.set(id, {
      id,
      label: item.label,
      agent: item.agent,
      model: item.model,
      md: item.md,
      purpose: item.purpose,
      position: { x: item.x + 32, y: item.y + 32 },
      ...(item.promptRef ? { promptRef: { version: item.promptRef.version, hash: item.promptRef.hash } } : {}),
    });
    state.order.push(id);
    newNodes.push(id);
    item.x += 32;
    item.y += 32;
  }
  const takenEdges = new Set(state.edges.keys());
  const newEdges: string[] = [];
  for (const edge of clip.edges) {
    const source = map.get(edge.source);
    const target = map.get(edge.target);
    if (!source || !target || source === target) continue;
    const { id } = takeSeq(takenEdges, "edge-new");
    takenEdges.add(id);
    state.edges.set(id, { id, source, target });
    newEdges.push(id);
  }
  state.selectedNodeIds = newNodes;
  state.selectedEdgeIds = newEdges;
  state.lastError = "";
  return true;
}

export function cut(state: GraphEditState): boolean {
  const selected =
    state.selectedNodeIds.some((id) => state.nodes.has(id)) || state.selectedEdgeIds.some((id) => state.edges.has(id));
  if (!selected) return false;
  copy(state);
  removeSelection(state);
  return true;
}

export function duplicate(state: GraphEditState): boolean {
  const saved: Clip | null = state.clip;
  const copied = copy(state);
  if (!copied) {
    state.clip = saved;
    return false;
  }
  const pasted = paste(state);
  state.clip = saved;
  return pasted;
}
