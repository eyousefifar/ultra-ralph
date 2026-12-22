import { Type, type Static } from "@sinclair/typebox";
import { RunId } from "./graph";
import { RunEvent, Transport } from "./run";
import { PtyAttachedNotice, PtyDataNotice, PtySessionNotice } from "./pty";
import { ListModelsRequest } from "./models";

/**
 * Control channel: renderer → run host. Requests are validated with Value.Check
 * before the host acts on them.
 */
export const FixtureName = Type.String({ pattern: "^[a-z0-9-]+\\.json$" });

/** Main → run-host. The renderer never sends this shape. No GraphDef. */
export const StartRunRequest = Type.Object(
  {
    kind: Type.Literal("start-run"),
    transport: Transport,
    approved: Type.Literal(true),
    projectRoot: Type.String({ minLength: 1, maxLength: 4096 }),
    graphFile: Type.String({ minLength: 1, maxLength: 255 }),
    fixturePath: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })),
  },
  { additionalProperties: false },
);

export const CancelRunRequest = Type.Object(
  { kind: Type.Literal("cancel-run"), runId: RunId },
  { additionalProperties: false },
);

export const AckRequest = Type.Object(
  {
    kind: Type.Literal("ack"),
    runId: RunId,
    upTo: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);

export const PingRequest = Type.Object({ kind: Type.Literal("ping") }, { additionalProperties: false });

/** Main → utility at app quit: cancel the active run and reap CLI process trees. */
export const ShutdownRequest = Type.Object({ kind: Type.Literal("shutdown") }, { additionalProperties: false });

export const ControlRequest = Type.Union([
  StartRunRequest,
  CancelRunRequest,
  AckRequest,
  PingRequest,
  ShutdownRequest,
  ListModelsRequest,
]);

export type StartRunRequestT = Static<typeof StartRunRequest>;
export type ControlRequestT = Static<typeof ControlRequest>;

/** Utility → main → renderer messages: the event firehose plus closed notices.
 *  Main validates every utility message against this union before relaying. */
export const HostErrorNotice = Type.Object(
  {
    kind: Type.Literal("error"),
    message: Type.String({ minLength: 1, maxLength: 300 }),
  },
  { additionalProperties: false },
);

/** Updater notices NEVER ride the error channel: an update discovered mid-run
 *  must not falsify run state. */
export const UpdateAvailableNotice = Type.Object(
  { kind: Type.Literal("update-available") },
  { additionalProperties: false },
);

/** Staged update — same dedicated channel as update-available, never run-error. */
export const UpdateDownloadedNotice = Type.Object(
  {
    kind: Type.Literal("update-downloaded"),
    version: Type.String({ minLength: 1, maxLength: 32 }),
  },
  { additionalProperties: false },
);

/** A download/install failure. Dedicated channel so the title bar can offer a
 *  retry instead of remaining on "Downloading…" forever. */
export const UpdateErrorNotice = Type.Object(
  {
    kind: Type.Literal("update-error"),
    message: Type.String({ minLength: 1, maxLength: 300 }),
  },
  { additionalProperties: false },
);

/** Utility → main only (never relayed): the shutdown handshake is complete. */
export const ShutdownAckNotice = Type.Object({ kind: Type.Literal("shutdown-ack") }, { additionalProperties: false });

/** A renderer state save failed at the main-side disk boundary. Dedicated
 *  channel — the error channel is reserved for run failures. */
export const PersistenceErrorNotice = Type.Object(
  {
    kind: Type.Literal("persistence-error"),
    message: Type.String({ minLength: 1, maxLength: 200 }),
  },
  { additionalProperties: false },
);

/** Utility → main → renderer: live PTY session notices. Sessions are owned by
 *  the run-host and replayed from ITS ring on attach — they never enter the
 *  main-side event buffer. */
export const PtyHostMessage = Type.Union([PtySessionNotice, PtyAttachedNotice, PtyDataNotice]);
export type PtyHostMessageT = Static<typeof PtyHostMessage>;

export const HostMessage = Type.Union([
  RunEvent,
  HostErrorNotice,
  UpdateAvailableNotice,
  UpdateDownloadedNotice,
  UpdateErrorNotice,
  PersistenceErrorNotice,
  ShutdownAckNotice,
]);

/** What the renderer may send over IPC. Main validates this before use.
 *  The project directory comes from prefs, not from this payload. */
export const RendererStartRequest = Type.Object(
  {
    kind: Type.Literal("start-run"),
    graphPath: Type.String({ minLength: 1, maxLength: 255 }),
    approved: Type.Boolean(),
    transport: Transport,
    fixture: Type.Optional(FixtureName),
  },
  { additionalProperties: false },
);
export type RendererStartRequestT = Static<typeof RendererStartRequest>;
