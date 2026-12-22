export const MEM_NODE_CAP = 36;
export const MEM_EDGE_CAP = 400;
export const MEM_DEPTH = 2;

const DRAWN = new Set(["SUPERSEDES", "DERIVED_FROM"]);

export interface StoredEdge {
  id: string;
  source: string;
  target: string;
  type: string;
}

export interface NeighborhoodWalk {
  layers: string[][];
  nodes: string[];
  edges: StoredEdge[];
  clipped: boolean;
}

/** Edges whose ends are both in the set. Other types are not drawn. */
export function edgesInSet(edges: readonly StoredEdge[], ids: ReadonlySet<string>): StoredEdge[] {
  const kept: StoredEdge[] = [];
  const used = new Set<string>();
  for (const edge of edges) {
    if (!DRAWN.has(edge.type) || used.has(edge.id)) continue;
    if (!ids.has(edge.source) || !ids.has(edge.target)) continue;
    used.add(edge.id);
    kept.push(edge);
  }
  return kept;
}

/**
 * BFS both directions, depth ≤ 2, stop at 36 nodes.
 * The walk is undirected. Callers draw the stored direction.
 */
export function memoryNeighborhood(focusId: string, edges: readonly StoredEdge[]): NeighborhoodWalk {
  const adj = new Map<string, { other: string; edge: StoredEdge }[]>();
  const tie = (id: string, other: string, edge: StoredEdge): void => {
    const list = adj.get(id);
    if (list) list.push({ other, edge });
    else adj.set(id, [{ other, edge }]);
  };
  for (const edge of edges) {
    if (!DRAWN.has(edge.type)) continue;
    tie(edge.source, edge.target, edge);
    tie(edge.target, edge.source, edge);
  }
  const seen = new Set<string>([focusId]);
  const layers: string[][] = [[focusId]];
  let frontier = [focusId];
  let clipped = false;
  for (let depth = 0; depth < MEM_DEPTH && frontier.length > 0 && !clipped; depth += 1) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const link of adj.get(id) ?? []) {
        if (seen.has(link.other)) continue;
        if (seen.size >= MEM_NODE_CAP) {
          clipped = true;
          break;
        }
        seen.add(link.other);
        next.push(link.other);
      }
      if (clipped) break;
    }
    if (next.length > 0) layers.push(next);
    frontier = next;
  }
  const allEdges = edgesInSet(edges, seen);
  const cappedEdges = allEdges.slice(0, MEM_EDGE_CAP);
  return {
    layers,
    nodes: [...seen],
    edges: cappedEdges,
    clipped: clipped || allEdges.length > MEM_EDGE_CAP,
  };
}
