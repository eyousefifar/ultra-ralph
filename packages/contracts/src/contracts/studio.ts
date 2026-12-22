import { Type, type Static } from "@sinclair/typebox";
import { AgentKind, NodeId } from "./graph";
import { PromptVersion } from "./prompt";

const LinkedFile = Type.Object(
  {
    path: Type.String({ minLength: 1, maxLength: 240 }),
    text: Type.String({ maxLength: 100_000 }),
  },
  { additionalProperties: false },
);

const MemoryPair = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 120 }),
    text: Type.String({ maxLength: 100_000 }),
  },
  { additionalProperties: false },
);

export const StudioAgentDoc = Type.Object(
  {
    versions: Type.Array(PromptVersion, { minItems: 1, maxItems: 200 }),
    selected: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);

/** Versions beside `<graph>.graph`. Not userData and not inside CanvasGraph. */
export const StudioFile = Type.Object(
  {
    version: Type.Literal(1),
    agents: Type.Record(NodeId, StudioAgentDoc, { maxProperties: 80 }),
  },
  { additionalProperties: false },
);

export type StudioFileT = Static<typeof StudioFile>;

/** Renderer → main. Main injects the open project root. */
export const StudioClientStart = Type.Object(
  {
    kind: Type.Literal("start"),
    agent: AgentKind,
    model: Type.Optional(Type.String({ maxLength: 128 })),
    target: Type.String({ minLength: 1, maxLength: 240 }),
    instruction: Type.String({ minLength: 1, maxLength: 8_000 }),
    document: Type.String({ maxLength: 100_000 }),
    files: Type.Array(LinkedFile, { maxItems: 40 }),
    memory: Type.Array(MemoryPair, { maxItems: 36 }),
  },
  { additionalProperties: false },
);

export const StudioClientSend = Type.Object(
  {
    kind: Type.Literal("send"),
    text: Type.String({ minLength: 1, maxLength: 8_000 }),
  },
  { additionalProperties: false },
);

export const StudioClientEnd = Type.Object({ kind: Type.Literal("end") }, { additionalProperties: false });

export const StudioClientMessage = Type.Union([StudioClientStart, StudioClientSend, StudioClientEnd]);
export type StudioClientMessageT = Static<typeof StudioClientMessage>;

/** Main → run-host. Separate from the graph-run control union. */
export const StudioHostStart = Type.Object(
  {
    kind: Type.Literal("studio-start"),
    projectRoot: Type.String({ minLength: 1, maxLength: 4096 }),
    agent: AgentKind,
    model: Type.Optional(Type.String({ maxLength: 128 })),
    target: Type.String({ minLength: 1, maxLength: 240 }),
    instruction: Type.String({ minLength: 1, maxLength: 8_000 }),
    document: Type.String({ maxLength: 100_000 }),
    files: Type.Array(LinkedFile, { maxItems: 40 }),
    memory: Type.Array(MemoryPair, { maxItems: 36 }),
  },
  { additionalProperties: false },
);

export const StudioHostSend = Type.Object(
  {
    kind: Type.Literal("studio-send"),
    text: Type.String({ minLength: 1, maxLength: 8_000 }),
  },
  { additionalProperties: false },
);

export const StudioHostEnd = Type.Object({ kind: Type.Literal("studio-end") }, { additionalProperties: false });

export const StudioHostControl = Type.Union([StudioHostStart, StudioHostSend, StudioHostEnd]);
export type StudioHostStartT = Static<typeof StudioHostStart>;
export type StudioHostControlT = Static<typeof StudioHostControl>;

export const StudioTextNotice = Type.Object(
  {
    kind: Type.Literal("text"),
    text: Type.String({ minLength: 1, maxLength: 8_000 }),
  },
  { additionalProperties: false },
);

export const StudioFileChangedNotice = Type.Object(
  {
    kind: Type.Literal("file-changed"),
    path: Type.String({ minLength: 1, maxLength: 240 }),
    text: Type.String({ maxLength: 100_000 }),
  },
  { additionalProperties: false },
);

export const StudioEndedNotice = Type.Object({ kind: Type.Literal("ended") }, { additionalProperties: false });

export const StudioNotice = Type.Union([StudioTextNotice, StudioFileChangedNotice, StudioEndedNotice]);
export type StudioNoticeT = Static<typeof StudioNotice>;
