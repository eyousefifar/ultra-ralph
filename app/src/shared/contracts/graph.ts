import { Type, type Static } from '@sinclair/typebox'

/** Stable node id: `node-` namespace + lowercase slug (inv.graph.ids). */
export const NodeId = Type.String({ pattern: '^node-[a-z0-9-]+$' })

/** Stable run id: `run-` namespace + lowercase alphanumerics. */
export const RunId = Type.String({ pattern: '^run-[a-z0-9]+$' })

export const PortKind = Type.Union([Type.Literal('text'), Type.Literal('json')])

/** Host-validated JSON Schema subset for a json port. Extra keys fail Check. */
export const PortSchema = Type.Object({
  type: Type.Literal('object'),
  properties: Type.Optional(
    Type.Record(
      Type.String(),
      Type.Object({
        type: Type.Union([
          Type.Literal('string'),
          Type.Literal('number'),
          Type.Literal('boolean'),
        ]),
      }, { additionalProperties: false }),
    ),
  ),
  required: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { maxItems: 8 })),
  additionalProperties: Type.Optional(Type.Boolean()),
}, { additionalProperties: false })

export const NodePort = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 64 }),
  kind: PortKind,
  required: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { maxItems: 8 })),
  schema: Type.Optional(PortSchema),
}, { additionalProperties: false })

/** Headless coding-agent CLIs the engine can drive. */
export const AgentKind = Type.Union([
  Type.Literal('zcode'),
  Type.Literal('codex'),
  Type.Literal('claude'),
  Type.Literal('gemini'),
  Type.Literal('grok'),
])

export const GraphNode = Type.Object({
  id: NodeId,
  agent: AgentKind,
  label: Type.String({ minLength: 1, maxLength: 80 }),
  // Compiled prompts are the node's payload (inv.row16): the bound is the
  // maximum compile budget (100_000 tok ≈ 4 chars/tok), not authored size —
  // a within-budget compile must always satisfy this contract (P8 review r7).
  prompt: Type.String({ minLength: 1, maxLength: 400_000 }),
  // Optional so pre-M1 nodes without a model still Check; empty string is allowed.
  model: Type.Optional(Type.String({ maxLength: 128 })),
  inputs: Type.Array(NodePort, { maxItems: 8 }),
  output: NodePort,
}, { additionalProperties: false })

/** Host-owned join. No CLI / no `agent` / no `prompt`; extra keys fail Check. */
export const GraphReduceNode = Type.Object({
  id: NodeId,
  kind: Type.Literal('reduce'),
  label: Type.String({ minLength: 1, maxLength: 80 }),
  inputs: Type.Array(NodePort, { maxItems: 8 }),
  output: NodePort,
  /** Omitted means concat. */
  merge: Type.Optional(Type.Literal('concat')),
}, { additionalProperties: false })

/** Plan-time routing edge. Canvas ports / wire / runStatus are compile-only
 *  and must not appear here (`additionalProperties: false`). */
export const GraphEdge = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 80 }),
  source: NodeId,
  target: NodeId,
  kind: Type.Union([
    Type.Literal('data'),
    Type.Literal('check'),
    Type.Literal('field-map'),
    Type.Literal('fan-in'),
    Type.Literal('branch'),
  ]),
  /** targetField → sourceField; required non-empty at host validation for field-map. */
  fieldMap: Type.Optional(Type.Record(Type.String(), Type.String())),
  /** Exact payload match for branch arms; required non-empty at host validation for branch. */
  when: Type.Optional(Type.String()),
}, { additionalProperties: false })

export const GraphDef = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 80 }),
  nodes: Type.Array(Type.Union([GraphNode, GraphReduceNode]), { minItems: 1, maxItems: 40 }),
  /** Eval gates (inv.rows 5-6): a checker node whose rubric score, below minScore,
   *  blocks the downstream node and drives the refine loop (retry ≤ 2). */
  gates: Type.Optional(
    Type.Array(
      Type.Object({
        at: NodeId,
        blocks: NodeId,
        minScore: Type.Number({ minimum: 0, maximum: 10 }),
      }, { additionalProperties: false }),
      { maxItems: 10 },
    ),
  ),
  /** Optional routing plan. Omitted or empty keeps dump-all payload behavior. */
  edges: Type.Optional(Type.Array(GraphEdge, { maxItems: 320 })),
}, { additionalProperties: false })

export type EvalGateT = NonNullable<Static<typeof GraphDef>['gates']>[number]
export type GraphEdgeT = Static<typeof GraphEdge>

export type GraphNodeT = Static<typeof GraphNode>
export type GraphReduceNodeT = Static<typeof GraphReduceNode>
export type GraphDefT = Static<typeof GraphDef>

/** Replay entry point (inv.row9): the run re-executes from this node; upstream
 *  nodes are reported reused from the last checkpoint. */
export const FromNodeId = NodeId
