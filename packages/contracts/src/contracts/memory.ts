import { Type, type Static } from "@sinclair/typebox";

const Where = Type.Union([Type.Literal("local"), Type.Literal("remote"), Type.Literal("cli")]);

/** Endpoint stash. Not stored in SQLite — a database reset must not forget it.
 *  cliEndpoint and cliModel are optional so a saved local|remote pref still loads. */
export const ProviderPref = Type.Object(
  {
    where: Where,
    endpoint: Type.String({ maxLength: 2048 }),
    model: Type.String({ maxLength: 256 }),
    remoteEndpoint: Type.String({ maxLength: 2048 }),
    remoteModel: Type.String({ maxLength: 256 }),
    cliEndpoint: Type.Optional(Type.String({ maxLength: 64 })),
    cliModel: Type.Optional(Type.String({ maxLength: 256 })),
  },
  { additionalProperties: false },
);
export type ProviderPrefT = Static<typeof ProviderPref>;

export const MemoryPrefs = Type.Object({ embed: ProviderPref, llm: ProviderPref }, { additionalProperties: false });
export type MemoryPrefsT = Static<typeof MemoryPrefs>;

export const ProviderEndpoint = Type.Object(
  {
    where: Where,
    endpoint: Type.String({ maxLength: 2048 }),
    model: Type.String({ maxLength: 256 }),
  },
  { additionalProperties: false },
);
export type ProviderEndpointT = Static<typeof ProviderEndpoint>;

const ReqId = Type.Integer({ minimum: 1 });
const Offset = Type.Integer({ minimum: 0, maximum: 100_000 });
const Limit = Type.Integer({ minimum: 1, maximum: 200 });
const QueryText = Type.String({ maxLength: 200 });

export const MemoryConnectInvoke = Type.Object(
  {
    kind: Type.Literal("connect"),
    embed: ProviderEndpoint,
    llm: ProviderEndpoint,
  },
  { additionalProperties: false },
);
export const MemoryDisconnectInvoke = Type.Object(
  { kind: Type.Literal("disconnect") },
  { additionalProperties: false },
);
export const MemoryFactsInvoke = Type.Object(
  { kind: Type.Literal("facts"), offset: Offset, limit: Limit, q: QueryText },
  { additionalProperties: false },
);
export const MemoryMemoriesInvoke = Type.Object(
  {
    kind: Type.Literal("memories"),
    offset: Offset,
    limit: Limit,
    q: QueryText,
  },
  { additionalProperties: false },
);
export const MemoryNeighborhoodInvoke = Type.Object(
  {
    kind: Type.Literal("neighborhood"),
    focusId: Type.String({ minLength: 1, maxLength: 64 }),
  },
  { additionalProperties: false },
);
export const MemoryAskInvoke = Type.Object(
  {
    kind: Type.Literal("ask"),
    text: Type.String({ minLength: 1, maxLength: 4_000 }),
  },
  { additionalProperties: false },
);

export const MemoryInvoke = Type.Union([
  MemoryConnectInvoke,
  MemoryDisconnectInvoke,
  MemoryFactsInvoke,
  MemoryMemoriesInvoke,
  MemoryNeighborhoodInvoke,
  MemoryAskInvoke,
]);
export type MemoryInvokeT = Static<typeof MemoryInvoke>;

const withReq = { reqId: ReqId };

export const MemoryHostRequest = Type.Union([
  Type.Object({ ...MemoryConnectInvoke.properties, ...withReq }, { additionalProperties: false }),
  Type.Object({ ...MemoryDisconnectInvoke.properties, ...withReq }, { additionalProperties: false }),
  Type.Object({ ...MemoryFactsInvoke.properties, ...withReq }, { additionalProperties: false }),
  Type.Object({ ...MemoryMemoriesInvoke.properties, ...withReq }, { additionalProperties: false }),
  Type.Object({ ...MemoryNeighborhoodInvoke.properties, ...withReq }, { additionalProperties: false }),
  Type.Object({ ...MemoryAskInvoke.properties, ...withReq }, { additionalProperties: false }),
]);
export type MemoryHostRequestT = Static<typeof MemoryHostRequest>;

export const MemoryConnectResult = Type.Union([
  Type.Object({ ok: Type.Literal(true) }, { additionalProperties: false }),
  Type.Object({ reason: Type.String({ minLength: 1, maxLength: 400 }) }, { additionalProperties: false }),
]);
export type MemoryConnectResultT = Static<typeof MemoryConnectResult>;

export const MemoryAskResult = Type.Union([
  Type.Object({ text: Type.String({ minLength: 1, maxLength: 16_000 }) }, { additionalProperties: false }),
  Type.Object({ reason: Type.String({ minLength: 1, maxLength: 400 }) }, { additionalProperties: false }),
]);
export type MemoryAskResultT = Static<typeof MemoryAskResult>;

export const FactRow = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 64 }),
    subject: Type.String({ maxLength: 500 }),
    predicate: Type.String({ maxLength: 500 }),
    object: Type.String({ maxLength: 2_000 }),
    unitId: Type.String({ minLength: 1, maxLength: 64 }),
    state: Type.Union([Type.Literal("approved"), Type.Literal("closed")]),
  },
  { additionalProperties: false },
);
export type FactRowT = Static<typeof FactRow>;

export const FactWindow = Type.Object(
  {
    total: Type.Integer({ minimum: 0 }),
    matched: Type.Integer({ minimum: 0 }),
    rows: Type.Array(FactRow, { maxItems: 200 }),
  },
  { additionalProperties: false },
);
export type FactWindowT = Static<typeof FactWindow>;

export const UnitRow = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 64 }),
    kind: Type.Union([Type.Literal("source"), Type.Literal("fact")]),
    text: Type.String({ maxLength: 4_000 }),
    closed: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type UnitRowT = Static<typeof UnitRow>;

export const UnitWindow = Type.Object(
  {
    total: Type.Integer({ minimum: 0 }),
    matched: Type.Integer({ minimum: 0 }),
    rows: Type.Array(UnitRow, { maxItems: 200 }),
  },
  { additionalProperties: false },
);
export type UnitWindowT = Static<typeof UnitWindow>;

export const MemNode = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 64 }),
    kind: Type.Union([Type.Literal("source"), Type.Literal("fact")]),
    text: Type.String({ maxLength: 4_000 }),
    closed: Type.Boolean(),
    depth: Type.Integer({ minimum: 0, maximum: 2 }),
    line: Type.String({ maxLength: 4_000 }),
  },
  { additionalProperties: false },
);
export type MemNodeT = Static<typeof MemNode>;

export const MemEdgeRow = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 64 }),
    source: Type.String({ minLength: 1, maxLength: 64 }),
    target: Type.String({ minLength: 1, maxLength: 64 }),
    type: Type.Union([Type.Literal("SUPERSEDES"), Type.Literal("DERIVED_FROM")]),
  },
  { additionalProperties: false },
);
export type MemEdgeRowT = Static<typeof MemEdgeRow>;

/** At most 36 nodes. No vectors and no whole-store adjacency list. */
export const Neighborhood = Type.Object(
  {
    nodes: Type.Array(MemNode, { maxItems: 36 }),
    edges: Type.Array(MemEdgeRow, { maxItems: 400 }),
    clipped: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type NeighborhoodT = Static<typeof Neighborhood>;

export const MemoryReply = Type.Object(
  {
    kind: Type.Literal("memory-reply"),
    reqId: ReqId,
    body: Type.Unknown(),
  },
  { additionalProperties: false },
);
export type MemoryReplyT = Static<typeof MemoryReply>;
