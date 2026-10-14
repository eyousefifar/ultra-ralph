import { Type, type Static } from '@sinclair/typebox'
import { NodeId, RunId } from './graph'

export const NodeRunStatus = Type.Union([
  Type.Literal('queued'),
  Type.Literal('running'),
  Type.Literal('ok'),
  Type.Literal('failed'),
  Type.Literal('skipped'),
  /** Replay (inv.row9): the node's last checkpoint result was reused, not re-run. */
  Type.Literal('reused'),
])

/** Statuses a DRIVER may report: `skipped`/`reused` are engine-owned verdicts. */
export const DriverNodeStatus = Type.Union([
  Type.Literal('queued'),
  Type.Literal('running'),
  Type.Literal('ok'),
  Type.Literal('failed'),
])

export const LogLevel = Type.Union([Type.Literal('info'), Type.Literal('warn'), Type.Literal('error')])

export const RunFinishedStatus = Type.Union([
  Type.Literal('ok'),
  Type.Literal('failed'),
  Type.Literal('cancelled'),
])

const Envelope = {
  runId: RunId,
  /** Monotonic per-run sequence, assigned by the run host at admit time. */
  seq: Type.Integer({ minimum: 1 }),
  /** Host wall-clock at emission (epoch ms). */
  at: Type.Integer({ minimum: 0 }),
}

/** Refine-loop attempt (inv.row6): stamped by the engine on retried nodes.
 *  Attempt 1 (the initial execution) is left unstamped to keep early fixtures
 *  and streams byte-compatible. */
const Attempt = Type.Optional(Type.Integer({ minimum: 1, maximum: 9 }))

export const RunEvent = Type.Union([
  Type.Object({ ...Envelope, type: Type.Literal('run-started') }, { additionalProperties: false }),
  /** Engine-owned: the node's driver invocation resolved successfully (inv.row5).
   *  Emitted after runNode() resolves — the authoritative completion signal. */
  Type.Object({ ...Envelope, type: Type.Literal('node-complete'), nodeId: NodeId, attempt: Attempt }, { additionalProperties: false }),
  Type.Object({ ...Envelope, type: Type.Literal('node-status'), nodeId: NodeId, status: NodeRunStatus, attempt: Attempt }, { additionalProperties: false }),
  Type.Object({
    ...Envelope,
    type: Type.Literal('node-log'),
    nodeId: NodeId,
    level: LogLevel,
    line: Type.String({ minLength: 1, maxLength: 2000 }),
    attempt: Attempt,
  }, { additionalProperties: false }),
  Type.Object({
    ...Envelope,
    type: Type.Literal('node-usage'),
    nodeId: NodeId,
    tokens: Type.Integer({ minimum: 0, maximum: 1e9 }),
    // bounded well below float precision so cumulative totals stay finite
    costUsd: Type.Number({ minimum: 0, maximum: 1e6 }),
    attempt: Attempt,
  }, { additionalProperties: false }),
  /** Rubric verdict a checker node produced (drives eval gates, inv.row5). */
  Type.Object({
    ...Envelope,
    type: Type.Literal('node-result'),
    nodeId: NodeId,
    score: Type.Number({ minimum: 0, maximum: 10 }),
    attempt: Attempt,
  }, { additionalProperties: false }),
  /** Engine's gate verdict after a checker result (inv.rows 5-6). */
  Type.Object({
    ...Envelope,
    type: Type.Literal('gate-eval'),
    nodeId: NodeId,
    blocks: NodeId,
    score: Type.Number({ minimum: 0, maximum: 10 }),
    threshold: Type.Number({ minimum: 0, maximum: 10 }),
    passed: Type.Boolean(),
    attempt: Type.Integer({ minimum: 1, maximum: 9 }),
    /** Why a gate closed without a scored verdict (fail-closed paths, inv.row5). */
    reason: Type.Optional(Type.Union([Type.Literal('below-threshold'), Type.Literal('no-verdict'), Type.Literal('node-failed')])),
  }, { additionalProperties: false }),
  Type.Object({ ...Envelope, type: Type.Literal('run-finished'), status: RunFinishedStatus, totalTokens: Type.Integer({ minimum: 0 }), totalCostUsd: Type.Number({ minimum: 0 }), dropped: Type.Integer({ minimum: 0 }), /** Host-observed ack horizon at settlement. */ ackedThrough: Type.Integer({ minimum: 0 }) }, { additionalProperties: false }),
  /** Agent-bus structured report (docs/platform/agent-bus.md): a node delivered
   *  its result through the ultra_report tool (source 'bus') or its payload
   *  file was adopted with structured data attached (source 'file'). The
   *  node-log stream still carries the payload TEXT; this event carries the
   *  machine-consumable part. Emitted via the engine's external path. */
  Type.Object({
    ...Envelope,
    type: Type.Literal('node-report'),
    nodeId: NodeId,
    summary: Type.String({ minLength: 1, maxLength: 8_000 }),
    data: Type.Optional(Type.Unknown()),
    source: Type.Union([Type.Literal('bus'), Type.Literal('file')]),
  }, { additionalProperties: false }),
  /** Agent-bus consult lifecycle: node `nodeId` called ultra_consult on
   *  `agent`. The consultee runs in its own PTY session (childSessionId, set
   *  once running) visible in the Execution tab; `detail` bounds failure text. */
  Type.Object({
    ...Envelope,
    type: Type.Literal('node-consult'),
    consultId: Type.String({ minLength: 1, maxLength: 64 }),
    nodeId: NodeId,
    agent: NodeId,
    status: Type.Union([Type.Literal('running'), Type.Literal('ok'), Type.Literal('failed'), Type.Literal('cancelled')]),
    childSessionId: Type.Optional(Type.String({ pattern: '^pty-[a-z0-9-]+$' })),
    question: Type.String({ minLength: 1, maxLength: 8_000 }),
    detail: Type.Optional(Type.String({ maxLength: 300 })),
  }, { additionalProperties: false }),
])

export type RunEventT = Static<typeof RunEvent>
export type NodeRunStatusT = Static<typeof NodeRunStatus>
export type RunFinishedStatusT = Static<typeof RunFinishedStatus>

/** One settled run in the persisted history (inv.row18): runs survive relaunch
 *  alongside graphs, prompt versions and skills (P8 review r4). */
export const RunSummary = Type.Object(
  {
    runId: RunId,
    status: RunFinishedStatus,
    totalTokens: Type.Integer({ minimum: 0 }),
    totalCostUsd: Type.Number({ minimum: 0 }),
    /** Wall-clock settlement time (epoch ms). */
    at: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
)
export type RunSummaryT = Static<typeof RunSummary>
export type GateEvalEventT = Extract<RunEventT, { type: 'gate-eval' }>
export type NodeResultEventT = Extract<RunEventT, { type: 'node-result' }>

/** Refine-loop ceiling (inv.row6): 1 initial execution + 2 retries. */
export const MAX_GATE_ATTEMPTS = 3

/** Runtime schema for driver-owned events (node-scoped; lifecycle events are
 *  engine-owned). Both the engine boundary and the mock fixtures derive from it. */
export const DriverNodeStatusEvent = Type.Object({ type: Type.Literal('node-status'), nodeId: NodeId, status: DriverNodeStatus }, { additionalProperties: false })
export const DriverNodeLogEvent = Type.Object({ type: Type.Literal('node-log'), nodeId: NodeId, level: LogLevel, line: Type.String({ minLength: 1, maxLength: 2000 }) }, { additionalProperties: false })
export const DriverNodeUsageEvent = Type.Object({
  type: Type.Literal('node-usage'),
  nodeId: NodeId,
  tokens: Type.Integer({ minimum: 0, maximum: 1e9 }),
  costUsd: Type.Number({ minimum: 0, maximum: 1e6 }),
}, { additionalProperties: false })
export const DriverNodeResultEvent = Type.Object({ type: Type.Literal('node-result'), nodeId: NodeId, score: Type.Number({ minimum: 0, maximum: 10 }) }, { additionalProperties: false })
export const DriverEvent = Type.Union([
  DriverNodeStatusEvent,
  DriverNodeLogEvent,
  DriverNodeUsageEvent,
  DriverNodeResultEvent,
])
export type DriverEventT = Static<typeof DriverEvent>
