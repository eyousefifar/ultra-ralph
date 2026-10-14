import { Type, type Static } from '@sinclair/typebox'
import { GraphDef, NodeId, RunId } from './graph'
import { RunEvent } from './run'
import { SkillSpec } from './skills'
import { PtyAttachedNotice, PtyDataNotice, PtySessionNotice } from './pty'
import { ListModelsRequest } from './models'

/**
 * Control channel: renderer → run host. Requests are validated with Value.Check
 * before the host acts on them (inv.stack.boundaries).
 */
export const StartRunMode = Type.Union([Type.Literal('mock'), Type.Literal('live')])

/** Mock fixture basenames only — one schema shared by both request surfaces. */
export const FixtureName = Type.String({ pattern: '^[a-z0-9-]+\\.json$' })

export const StartRunRequest = Type.Object({
  kind: Type.Literal('start-run'),
  mode: StartRunMode,
  /** Live mode requires an authored graph; mock mode takes it from the fixture. */
  graph: Type.Optional(GraphDef),
  /** Live/mock: the operator approved the reviewed run in the blocking sheet.
   *  Conveyed so the host logs the human sign-off (P8 outcome-1 review). */
  approved: Type.Optional(Type.Boolean()),
  /** Live mode: each node's attached skills are materialized into THAT node's
   *  workspace so the compiled prompt's advertised paths actually exist — and
   *  so one node can never see another's skills (P8 review r4). */
  skillsByNode: Type.Optional(
    Type.Record(Type.String({ maxLength: 64 }), Type.Array(SkillSpec, { maxItems: 20 }), {
      maxProperties: 40,
    }),
  ),
  /** Mock scripts only: validated fixture name resolved by main against fixtures/. */
  fixture: Type.Optional(FixtureName),
  /** Set by main when relaying: the absolute fixture path (renderer supplies the name only). */
  fixturePath: Type.Optional(Type.String()),
  /** Replay (inv.row9): re-execute from this node; upstream nodes report reused. */
  fromNode: Type.Optional(NodeId),
  /** Live mode: absolute path of the selected project. Each node workspace is
   *  an isolated copy of this working tree (uncommitted included). */
  projectRoot: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })),
}, { additionalProperties: false })

export const CancelRunRequest = Type.Object({ kind: Type.Literal('cancel-run'), runId: RunId }, { additionalProperties: false })

export const AckRequest = Type.Object({
  kind: Type.Literal('ack'),
  runId: RunId,
  upTo: Type.Integer({ minimum: 0 }),
}, { additionalProperties: false })

export const PingRequest = Type.Object({ kind: Type.Literal('ping') }, { additionalProperties: false })

/** Main → utility at app quit: cancel the active run and reap CLI process trees. */
export const ShutdownRequest = Type.Object({ kind: Type.Literal('shutdown') }, { additionalProperties: false })

export const ControlRequest = Type.Union([StartRunRequest, CancelRunRequest, AckRequest, PingRequest, ShutdownRequest, ListModelsRequest])

export type StartRunRequestT = Static<typeof StartRunRequest>
export type ControlRequestT = Static<typeof ControlRequest>

/** Utility → main → renderer messages: the event firehose plus closed notices.
 *  Main validates every utility message against this union before relaying
 *  (P5 review r9 — host notices no longer bypass the TypeBox boundary). */
export const HostErrorNotice = Type.Object({
  kind: Type.Literal('error'),
  message: Type.String({ minLength: 1, maxLength: 300 }),
}, { additionalProperties: false })

/** Updater notices NEVER ride the error channel: an update discovered mid-run
 *  must not falsify run state (P8 review r2). */
export const UpdateAvailableNotice = Type.Object(
  { kind: Type.Literal('update-available') },
  { additionalProperties: false },
)

/** Staged update — same dedicated channel as update-available, never run-error. */
export const UpdateDownloadedNotice = Type.Object(
  { kind: Type.Literal('update-downloaded'), version: Type.String({ minLength: 1, maxLength: 32 }) },
  { additionalProperties: false },
)

/** Utility → main only (never relayed): the shutdown handshake is complete. */
export const ShutdownAckNotice = Type.Object(
  { kind: Type.Literal('shutdown-ack') },
  { additionalProperties: false },
)

/** Live settle retained a reviewable workspace diff. Dedicated channel — never
 *  the run-error notice (an inspectable artifact is not a run failure). */
export const WorkspaceRetainedNotice = Type.Object(
  {
    kind: Type.Literal('workspace-retained'),
    runId: RunId,
    summary: Type.String({ minLength: 0, maxLength: 16_000 }),
    dest: Type.String({ minLength: 1, maxLength: 4096 }),
    projectRoot: Type.String({ minLength: 1, maxLength: 4096 }),
  },
  { additionalProperties: false },
)

/** Renderer → main: copy the retained dest onto the selected project. Main
 *  applies from the dest it stored with the notice — not renderer-supplied paths. */
export const ApplyWorkspaceRequest = Type.Object(
  { kind: Type.Literal('apply-workspace') },
  { additionalProperties: false },
)
export type ApplyWorkspaceRequestT = Static<typeof ApplyWorkspaceRequest>
export type WorkspaceRetainedNoticeT = Static<typeof WorkspaceRetainedNotice>

/** A renderer state save failed at the main-side disk boundary. Dedicated
 *  channel — the error channel is reserved for run failures (P8 review r12). */
export const PersistenceErrorNotice = Type.Object(
  { kind: Type.Literal('persistence-error'), message: Type.String({ minLength: 1, maxLength: 200 }) },
  { additionalProperties: false },
)

/** Utility → main → renderer: live PTY session notices. Sessions are owned by
 *  the run-host and replayed from ITS ring on attach — they never enter the
 *  main-side event buffer (docs/platform/pty-engine.md §2). */
export const PtyHostMessage = Type.Union([PtySessionNotice, PtyAttachedNotice, PtyDataNotice])
export type PtyHostMessageT = Static<typeof PtyHostMessage>

export const HostMessage = Type.Union([
  RunEvent,
  HostErrorNotice,
  UpdateAvailableNotice,
  UpdateDownloadedNotice,
  PersistenceErrorNotice,
  ShutdownAckNotice,
  WorkspaceRetainedNotice,
])

/** What the renderer may send over IPC (no graph, no fixture path). Main validates
 *  the untrusted payload against THIS schema before touching any field. */
export const RendererStartRequest = Type.Object({
  kind: Type.Literal('start-run'),
  mode: StartRunMode,
  fixture: Type.Optional(FixtureName),
  fromNode: Type.Optional(NodeId),
  /** Live mode (P8): the authored graph is validated by the engine. */
  graph: Type.Optional(GraphDef),
  /** The operator's review sign-off, relayed from the blocking sheet. */
  approved: Type.Optional(Type.Boolean()),
  /** Live mode (P8 r4): per-node attached skills to materialize. */
  skillsByNode: Type.Optional(
    Type.Record(Type.String({ maxLength: 64 }), Type.Array(SkillSpec, { maxItems: 20 }), {
      maxProperties: 40,
    }),
  ),
  /** Live mode: selected project directory (main validates it exists). */
  projectRoot: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })),
}, { additionalProperties: false })
