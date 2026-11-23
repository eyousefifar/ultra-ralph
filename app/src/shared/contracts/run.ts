import { Type, type Static } from '@sinclair/typebox'
import { NodeId, RunId } from './graph'

export const NodeRunStatus = Type.Union([
  Type.Literal('queued'),
  Type.Literal('running'),
  Type.Literal('ok'),
  Type.Literal('failed'),
  Type.Literal('skipped'),
  Type.Literal('killed'),
])

/** Statuses a driver may report. queued, running, skipped, and killed are engine-owned. */
export const DriverNodeStatus = Type.Union([
  Type.Literal('ok'),
  Type.Literal('failed'),
])

export const RunFinishedStatus = Type.Union([
  Type.Literal('ok'),
  Type.Literal('failed'),
  Type.Literal('cancelled'),
])

export const RunPhase = Type.Union([
  Type.Literal('finished'),
  Type.Literal('checker-failed'),
  Type.Literal('cancelled'),
])

export const Transport = Type.Union([Type.Literal('mock'), Type.Literal('live')])

const Envelope = {
  runId: RunId,
  /** Monotonic per-run sequence, assigned by the run host at admit time. */
  seq: Type.Integer({ minimum: 1 }),
  /** Host wall-clock at emission (epoch ms). */
  at: Type.Integer({ minimum: 0 }),
}

const Sentence = Type.String({ minLength: 1, maxLength: 120 })
const Body = Type.String({ maxLength: 16_000 })

export const RunEvent = Type.Union([
  Type.Object({
    ...Envelope,
    type: Type.Literal('run-started'),
    transport: Type.Optional(Transport),
    order: Type.Optional(Type.Array(NodeId, { maxItems: 40 })),
  }, { additionalProperties: false }),
  Type.Object({
    ...Envelope,
    type: Type.Literal('node-status'),
    nodeId: NodeId,
    status: NodeRunStatus,
    sentence: Type.Optional(Sentence),
    body: Type.Optional(Body),
  }, { additionalProperties: false }),
  Type.Object({
    ...Envelope,
    type: Type.Literal('run-finished'),
    status: RunFinishedStatus,
    phase: RunPhase,
    /** Host-observed ack horizon at settlement. */
    ackedThrough: Type.Integer({ minimum: 0 }),
  }, { additionalProperties: false }),
  /** Kept so the agent-bus unit tests still typecheck. The run schedule does not emit this. */
  Type.Object({
    ...Envelope,
    type: Type.Literal('node-report'),
    nodeId: NodeId,
    summary: Type.String({ minLength: 1, maxLength: 8_000 }),
    data: Type.Optional(Type.Unknown()),
    source: Type.Union([Type.Literal('bus'), Type.Literal('file')]),
  }, { additionalProperties: false }),
  /** Kept so the agent-bus unit tests still typecheck. The run schedule does not emit this. */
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
export type RunPhaseT = Static<typeof RunPhase>
export type TransportT = Static<typeof Transport>

/** One settled run in prefs. Keyed by absolute graph path, cap 20. Not the transcript ring. */
export const RunSummary = Type.Object(
  {
    id: RunId,
    graphPath: Type.String({ minLength: 1, maxLength: 4096 }),
    transport: Transport,
    phase: RunPhase,
    startedAt: Type.Integer({ minimum: 0 }),
    finishedAt: Type.Integer({ minimum: 0 }),
    agents: Type.Array(
      Type.Object({
        id: NodeId,
        status: NodeRunStatus,
        sentence: Type.String({ maxLength: 120 }),
      }, { additionalProperties: false }),
      { maxItems: 40 },
    ),
  },
  { additionalProperties: false },
)
export type RunSummaryT = Static<typeof RunSummary>

/** Same agent, at most 2 retries (3 starts). */
export const MAX_GATE_ATTEMPTS = 3

export const DriverEvent = Type.Object({
  type: Type.Literal('node-status'),
  nodeId: NodeId,
  status: DriverNodeStatus,
  sentence: Type.Optional(Sentence),
  body: Type.Optional(Body),
}, { additionalProperties: false })
export type DriverEventT = Static<typeof DriverEvent>
