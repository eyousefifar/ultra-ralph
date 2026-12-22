import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { PromptRef } from "./prompt";

/** Stable node id: `node-` namespace + lowercase slug (inv.graph.ids). */
export const NodeId = Type.String({ pattern: "^node-[a-z0-9-]+$" });

/** Stable run id: `run-` namespace + lowercase alphanumerics. */
export const RunId = Type.String({ pattern: "^run-[a-z0-9]+$" });

/** Headless coding-agent CLIs the engine can drive. */
export const AgentKind = Type.Union([
  Type.Literal("zcode"),
  Type.Literal("codex"),
  Type.Literal("claude"),
  Type.Literal("gemini"),
  Type.Literal("grok"),
  Type.Literal("omp"),
]);

/** Authored canvas. Arrows are unlabeled pairs. CanvasGraph is the only graph schema. */
export const CanvasNode = Type.Object(
  {
    id: NodeId,
    label: Type.String({ minLength: 1, maxLength: 80 }),
    agent: AgentKind,
    /** Empty string means the harness default. */
    model: Type.String({ maxLength: 128 }),
    md: Type.String({ minLength: 1, maxLength: 120 }),
    purpose: Type.String({ maxLength: 240 }),
    position: Type.Object({ x: Type.Number(), y: Type.Number() }, { additionalProperties: false }),
    /** Frozen Studio version. The document itself is not stored on the node. */
    promptRef: Type.Optional(PromptRef),
  },
  { additionalProperties: false },
);

export const CanvasEdge = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 80 }),
    source: NodeId,
    target: NodeId,
  },
  { additionalProperties: false },
);

export const CanvasGraph = Type.Object(
  {
    version: Type.Literal(2),
    name: Type.String({ minLength: 1, maxLength: 80 }),
    authoredVersion: Type.Integer({ minimum: 0 }),
    order: Type.Array(NodeId, { maxItems: 40 }),
    nodes: Type.Array(CanvasNode, { maxItems: 40 }),
    edges: Type.Array(CanvasEdge, { maxItems: 80 }),
  },
  { additionalProperties: false },
);

export type CanvasNodeT = Static<typeof CanvasNode>;
export type CanvasEdgeT = Static<typeof CanvasEdge>;
export type CanvasGraphT = Static<typeof CanvasGraph>;

export function emptyCanvasGraph(name: string): CanvasGraphT {
  const trimmed = name.trim().slice(0, 80);
  return {
    version: 2,
    name: trimmed === "" ? "graph" : trimmed,
    authoredVersion: 0,
    order: [],
    nodes: [],
    edges: [],
  };
}

/** Semantic rules TypeBox does not express. Null means the graph may be stored. */
export function canvasGraphIssues(graph: CanvasGraphT): string | null {
  const ids = graph.nodes.map((node) => node.id);
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) return `duplicate node id ${id}`;
    seen.add(id);
  }
  if (new Set(graph.order).size !== graph.order.length) return "duplicate id in order";
  if (graph.order.length !== seen.size || graph.order.some((id) => !seen.has(id))) {
    return "order does not match the node set";
  }
  const edgeIds = new Set<string>();
  const pairs = new Set<string>();
  for (const edge of graph.edges) {
    if (edgeIds.has(edge.id)) return `duplicate edge id ${edge.id}`;
    edgeIds.add(edge.id);
    if (edge.source === edge.target) return "a node cannot feed itself";
    if (!seen.has(edge.source) || !seen.has(edge.target)) return `dangling edge ${edge.id}`;
    const pair = `${edge.source}>${edge.target}`;
    if (pairs.has(pair)) return `duplicate edge ${edge.source} → ${edge.target}`;
    pairs.add(pair);
  }
  return null;
}

/** TypeBox Check, then semantic rules. A refusal is the reason string. */
export function canvasGraphRefusal(value: unknown): string | null {
  if (!Value.Check(CanvasGraph, value)) {
    const detail = [...Value.Errors(CanvasGraph, value)]
      .slice(0, 3)
      .map((issue) => `${issue.path || "(root)"}: ${issue.message}`)
      .join("; ");
    return `graph file does not match CanvasGraph — ${detail || "invalid"}`;
  }
  return canvasGraphIssues(value);
}
