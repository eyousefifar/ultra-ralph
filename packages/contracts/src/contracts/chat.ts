import { Type, type Static } from "@sinclair/typebox";
import { AgentKind, NodeId } from "./graph";

const ChatNode = Type.Object(
  {
    id: NodeId,
    label: Type.String({ minLength: 1, maxLength: 80 }),
    agent: AgentKind,
    model: Type.String({ maxLength: 128 }),
    md: Type.String({ minLength: 1, maxLength: 120 }),
    purpose: Type.String({ maxLength: 240 }),
  },
  { additionalProperties: false },
);

const ChatEdge = Type.Object(
  {
    source: NodeId,
    target: NodeId,
  },
  { additionalProperties: false },
);

export const ChatSnapshot = Type.Object(
  {
    graph: Type.String({ maxLength: 80 }),
    agents: Type.Array(ChatNode, { maxItems: 40 }),
    edges: Type.Array(ChatEdge, { maxItems: 80 }),
    order: Type.Array(NodeId, { maxItems: 40 }),
    memory: Type.String({ maxLength: 500 }),
    run: Type.String({ maxLength: 80 }),
  },
  { additionalProperties: false },
);

export const ChatPin = Type.Object(
  {
    label: Type.String({ minLength: 1, maxLength: 80 }),
    text: Type.String({ maxLength: 4_000 }),
  },
  { additionalProperties: false },
);

export const ChatClientStart = Type.Object(
  {
    kind: Type.Literal("start"),
    agent: AgentKind,
    model: Type.Optional(Type.String({ maxLength: 128 })),
    text: Type.String({ minLength: 1, maxLength: 8_000 }),
    snapshot: ChatSnapshot,
    pins: Type.Array(ChatPin, { maxItems: 8 }),
  },
  { additionalProperties: false },
);

export const ChatClientStop = Type.Object({ kind: Type.Literal("stop") }, { additionalProperties: false });

export const ChatClientMessage = Type.Union([ChatClientStart, ChatClientStop]);

export const ChatHostStart = Type.Object(
  {
    kind: Type.Literal("chat-start"),
    agent: AgentKind,
    model: Type.Optional(Type.String({ maxLength: 128 })),
    text: Type.String({ minLength: 1, maxLength: 8_000 }),
    snapshot: ChatSnapshot,
    pins: Type.Array(ChatPin, { maxItems: 8 }),
  },
  { additionalProperties: false },
);

export const ChatHostStop = Type.Object({ kind: Type.Literal("chat-stop") }, { additionalProperties: false });

export const ChatHostControl = Type.Union([ChatHostStart, ChatHostStop]);

export const ChatResultNotice = Type.Object(
  { kind: Type.Literal("result"), text: Type.String({ maxLength: 100_000 }) },
  { additionalProperties: false },
);

export const ChatErrorNotice = Type.Object(
  {
    kind: Type.Literal("error"),
    text: Type.String({ minLength: 1, maxLength: 500 }),
  },
  { additionalProperties: false },
);

export const ChatEndedNotice = Type.Object({ kind: Type.Literal("ended") }, { additionalProperties: false });

export const ChatNotice = Type.Union([ChatResultNotice, ChatErrorNotice, ChatEndedNotice]);

const ChatCard = Type.Object(
  {
    title: Type.String({ maxLength: 200 }),
    meta: Type.String({ maxLength: 240 }),
    body: Type.String({ maxLength: 2_000 }),
    nodeId: Type.Optional(NodeId),
    path: Type.Optional(Type.String({ maxLength: 240 })),
    front: Type.Optional(Type.String({ maxLength: 4_000 })),
  },
  { additionalProperties: false },
);

const ChatUndoFile = Type.Object(
  {
    path: Type.String({ minLength: 1, maxLength: 240 }),
    previous: Type.Union([Type.String({ maxLength: 100_000 }), Type.Null()]),
  },
  { additionalProperties: false },
);

const ChatMessage = Type.Object(
  {
    role: Type.Union([Type.Literal("user"), Type.Literal("assistant")]),
    text: Type.String({ maxLength: 8_000 }),
    harness: Type.Optional(AgentKind),
    cards: Type.Optional(Type.Array(ChatCard, { maxItems: 12 })),
    follows: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 3 })),
    undoDepth: Type.Optional(Type.Integer({ minimum: 0, maximum: 80 })),
    undoFiles: Type.Optional(Type.Array(ChatUndoFile, { maxItems: 16 })),
  },
  { additionalProperties: false },
);

const ChatThread = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 40 }),
    messages: Type.Array(ChatMessage, { maxItems: 80 }),
  },
  { additionalProperties: false },
);

export const ChatFile = Type.Object(
  {
    version: Type.Literal(1),
    active: Type.String({ maxLength: 40 }),
    threads: Type.Array(ChatThread, { maxItems: 40 }),
  },
  { additionalProperties: false },
);

export type ChatSnapshotT = Static<typeof ChatSnapshot>;
export type ChatPinT = Static<typeof ChatPin>;
export type ChatClientMessageT = Static<typeof ChatClientMessage>;
export type ChatHostStartT = Static<typeof ChatHostStart>;
export type ChatHostControlT = Static<typeof ChatHostControl>;
export type ChatNoticeT = Static<typeof ChatNotice>;
export type ChatFileT = Static<typeof ChatFile>;
export type ChatCardT = Static<typeof ChatCard>;
