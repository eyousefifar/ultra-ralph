import { Type, type Static } from "@sinclair/typebox";

/** Window ids are host-issued. A harness may only act on an id it received. */
export const UiWindowId = Type.String({ pattern: "^ui-[a-z0-9]+$" });

export const UiOpenInput = Type.Object(
  {
    html: Type.String({ minLength: 1, maxLength: 512_000 }),
    title: Type.String({ minLength: 1, maxLength: 120 }),
    width: Type.Optional(Type.Integer({ minimum: 240, maximum: 1600 })),
    height: Type.Optional(Type.Integer({ minimum: 160, maximum: 1200 })),
    resizable: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export const UiUpdateInput = Type.Object(
  {
    id: UiWindowId,
    html: Type.Optional(Type.String({ minLength: 1, maxLength: 512_000 })),
    title: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
    width: Type.Optional(Type.Integer({ minimum: 240, maximum: 1600 })),
    height: Type.Optional(Type.Integer({ minimum: 160, maximum: 1200 })),
  },
  { additionalProperties: false },
);

export const UiWaitInput = Type.Object(
  {
    id: UiWindowId,
    timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: 300_000 })),
  },
  { additionalProperties: false },
);

export const UiScreenshotInput = Type.Object({ id: UiWindowId }, { additionalProperties: false });

export const UiCloseInput = Type.Object({ id: UiWindowId }, { additionalProperties: false });

/** Ask the host to open an http(s) page in the user's system browser. The
 *  host always shows a confirmation; this is never a silent navigation. */
export const OpenExternalInput = Type.Object(
  {
    url: Type.String({ minLength: 8, maxLength: 2_000 }),
    reason: Type.Optional(Type.String({ maxLength: 400 })),
  },
  { additionalProperties: false },
);
export type OpenExternalInputT = Static<typeof OpenExternalInput>;

export const UiOpenResult = Type.Object({ id: UiWindowId }, { additionalProperties: false });

export const UiOkResult = Type.Object({ ok: Type.Literal(true) }, { additionalProperties: false });

const EventBase = {
  windowId: UiWindowId,
  at: Type.Integer({ minimum: 0 }),
};

export const UiClickEvent = Type.Object(
  {
    ...EventBase,
    type: Type.Literal("click"),
    selector: Type.String({ maxLength: 512 }),
    x: Type.Number(),
    y: Type.Number(),
  },
  { additionalProperties: false },
);

export const UiInputEvent = Type.Object(
  {
    ...EventBase,
    type: Type.Literal("input"),
    selector: Type.String({ maxLength: 512 }),
    value: Type.String({ maxLength: 16_000 }),
  },
  { additionalProperties: false },
);

export const UiSubmitEvent = Type.Object(
  {
    ...EventBase,
    type: Type.Literal("submit"),
    values: Type.Record(Type.String(), Type.Unknown()),
  },
  { additionalProperties: false },
);

export const UiFileEvent = Type.Object(
  {
    ...EventBase,
    type: Type.Literal("file"),
    selector: Type.String({ maxLength: 512 }),
    name: Type.String({ minLength: 1, maxLength: 255 }),
    mediaType: Type.String({ minLength: 1, maxLength: 120 }),
    handle: Type.String({ minLength: 1, maxLength: 512 }),
  },
  { additionalProperties: false },
);

export const UiCloseEvent = Type.Object({ ...EventBase, type: Type.Literal("close") }, { additionalProperties: false });

export const UiTimeoutEvent = Type.Object(
  { ...EventBase, type: Type.Literal("timeout") },
  { additionalProperties: false },
);

export const UiWaitResult = Type.Union([
  UiClickEvent,
  UiInputEvent,
  UiSubmitEvent,
  UiFileEvent,
  UiCloseEvent,
  UiTimeoutEvent,
]);

export const UiArtifact = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 120 }),
    mediaType: Type.String({ minLength: 1, maxLength: 120 }),
    sha256: Type.String({ pattern: "^[a-f0-9]{64}$" }),
    handle: Type.String({ minLength: 1, maxLength: 512 }),
    width: Type.Optional(Type.Integer({ minimum: 1 })),
    height: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  { additionalProperties: false },
);

export const UiScreenshotResult = Type.Object(
  { windowId: UiWindowId, artifact: UiArtifact },
  { additionalProperties: false },
);

export const UiErrorCode = Type.Union([
  Type.Literal("bad_request"),
  Type.Literal("not_found"),
  Type.Literal("window_cap"),
  Type.Literal("lifetime_cap"),
  Type.Literal("closed"),
  Type.Literal("timeout"),
  Type.Literal("host_error"),
]);

export const UiToolError = Type.Object(
  {
    code: UiErrorCode,
    message: Type.String({ minLength: 1, maxLength: 300 }),
  },
  { additionalProperties: false },
);

export type UiWindowIdT = Static<typeof UiWindowId>;
export type UiErrorCodeT = Static<typeof UiErrorCode>;
export type UiOpenInputT = Static<typeof UiOpenInput>;
export type UiUpdateInputT = Static<typeof UiUpdateInput>;
export type UiWaitInputT = Static<typeof UiWaitInput>;
export type UiScreenshotInputT = Static<typeof UiScreenshotInput>;
export type UiCloseInputT = Static<typeof UiCloseInput>;
export type UiOpenResultT = Static<typeof UiOpenResult>;
export type UiOkResultT = Static<typeof UiOkResult>;
export type UiWaitResultT = Static<typeof UiWaitResult>;
export type UiScreenshotResultT = Static<typeof UiScreenshotResult>;
export type UiToolErrorT = Static<typeof UiToolError>;
