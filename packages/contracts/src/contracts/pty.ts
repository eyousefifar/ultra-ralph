import { Type, type Static } from "@sinclair/typebox";
import { NodeId, RunId } from "./graph";

/**
 * PTY contracts (docs/platform/pty-engine.md, docs/platform/terminal-ui.md):
 * the run-host owns every session; main is a pure relay; the renderer only ever
 * sees typed notices. Binary chunks cross as `Uint8Array` — structuredClone
 * carries them natively on BOTH the utilityProcess port and Electron IPC, so
 * no base64 envelope exists anywhere on this path.
 */

export const PtySessionId = Type.String({ pattern: "^pty-[a-z0-9-]+$" });

/** Session lifecycle. `starting` = spawned, prompt not yet dispatched;
 *  `running` = dispatched, harness working. Terminal states settle the session;
 *  the process may still be draining output (see pty-registry semantics). */
export const PtySessionState = Type.Union([
  Type.Literal("starting"),
  Type.Literal("running"),
  Type.Literal("completed"),
  Type.Literal("failed"),
  Type.Literal("killed"),
]);

/** Utility → main → renderer (`ultra:pty`): session metadata/state. */
export const PtySessionNotice = Type.Object(
  {
    kind: Type.Literal("pty-session"),
    runId: RunId,
    sessionId: PtySessionId,
    nodeId: NodeId,
    agent: Type.String({ minLength: 1, maxLength: 32 }),
    state: PtySessionState,
    /** Bounded human context for failed/killed states. */
    detail: Type.Optional(Type.String({ maxLength: 300 })),
  },
  { additionalProperties: false },
);

/** Reply to pty-attach: hands the caller its generation token. The ring replay
 *  follows as normal `pty-data` chunks (replay and live share one channel). */
export const PtyAttachedNotice = Type.Object(
  {
    kind: Type.Literal("pty-attached"),
    sessionId: PtySessionId,
    token: Type.String({ minLength: 8, maxLength: 64 }),
    cols: Type.Integer({ minimum: 2, maximum: 500 }),
    rows: Type.Integer({ minimum: 2, maximum: 200 }),
  },
  { additionalProperties: false },
);

/** Utility → main → renderer (`ultra:pty:data`): ordered, seq-numbered bytes.
 *  Seq is dense per session; the renderer drops chunks at or below its
 *  high-water mark (replay chunks already consumed on a previous attach). */
export const PtyDataNotice = Type.Object(
  {
    kind: Type.Literal("pty-data"),
    sessionId: PtySessionId,
    seq: Type.Integer({ minimum: 1 }),
    chunk: Type.Uint8Array({ maxByteLength: 262_144 }),
  },
  { additionalProperties: false },
);

/** Renderer → main → utility control union (ipcRenderer `ultra:pty-cmd`). */
export const PtyAttachRequest = Type.Object(
  {
    kind: Type.Literal("pty-attach"),
    sessionId: PtySessionId,
  },
  { additionalProperties: false },
);

export const PtyDetachRequest = Type.Object(
  {
    kind: Type.Literal("pty-detach"),
    sessionId: PtySessionId,
    /** Stale-detach guard: only the CURRENT token may remove the sink. */
    token: Type.String({ minLength: 8, maxLength: 64 }),
  },
  { additionalProperties: false },
);

export const PtyWriteRequest = Type.Object(
  {
    kind: Type.Literal("pty-write"),
    sessionId: PtySessionId,
    bytes: Type.Uint8Array({ maxByteLength: 65_536 }),
  },
  { additionalProperties: false },
);

export const PtyResizeRequest = Type.Object(
  {
    kind: Type.Literal("pty-resize"),
    sessionId: PtySessionId,
    cols: Type.Integer({ minimum: 2, maximum: 500 }),
    rows: Type.Integer({ minimum: 2, maximum: 200 }),
  },
  { additionalProperties: false },
);

export const PtyAckRequest = Type.Object(
  {
    kind: Type.Literal("pty-ack"),
    sessionId: PtySessionId,
    bytes: Type.Integer({ minimum: 0, maximum: 1e9 }),
  },
  { additionalProperties: false },
);

export const PtyKillRequest = Type.Object(
  {
    kind: Type.Literal("pty-kill"),
    sessionId: PtySessionId,
  },
  { additionalProperties: false },
);

export const PtyControlRequest = Type.Union([
  PtyAttachRequest,
  PtyDetachRequest,
  PtyWriteRequest,
  PtyResizeRequest,
  PtyAckRequest,
  PtyKillRequest,
]);

export type PtySessionIdT = Static<typeof PtySessionId>;
export type PtySessionStateT = Static<typeof PtySessionState>;
export type PtySessionNoticeT = Static<typeof PtySessionNotice>;
export type PtyAttachedNoticeT = Static<typeof PtyAttachedNotice>;
export type PtyDataNoticeT = Static<typeof PtyDataNotice>;
export type PtyControlRequestT = Static<typeof PtyControlRequest>;
