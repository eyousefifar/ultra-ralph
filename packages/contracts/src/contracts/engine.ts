import { Type, type Static } from "@sinclair/typebox";
import { FixtureName } from "./protocol";
import { Transport } from "./run";
import { RendererUiResponse } from "./ui-ipc";
import {
  FactWindow,
  MemoryAskInvoke,
  MemoryConnectInvoke,
  MemoryFactsInvoke,
  MemoryMemoriesInvoke,
  MemoryNeighborhoodInvoke,
  Neighborhood,
  UnitWindow,
} from "./memory";
import { WorkflowGateRequest, WorkflowTransport } from "./workflow-ipc";

export const ENGINE_PROTOCOL_VERSION = 1 as const;

/** Top-level graph filename: no slash, no NUL, ends in `.graph`. */
export const GraphOpenName = Type.String({
  minLength: 1,
  maxLength: 255,
  pattern: "^[^/\\\\\\u0000]+\\.[Gg][Rr][Aa][Pp][Hh]$",
});

export const EngineRole = Type.Union([Type.Literal("run"), Type.Literal("memory")]);
export type EngineRoleT = Static<typeof EngineRole>;

/** One stdout line from a spawned engine: `ULTRA_ENGINE_READY <json>`. */
export const EngineReady = Type.Object(
  {
    role: EngineRole,
    port: Type.Integer({ minimum: 1, maximum: 65535 }),
    token: Type.String({ minLength: 32, maxLength: 256 }),
    protocol: Type.Literal(1),
    pid: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);
export type EngineReadyT = Static<typeof EngineReady>;

export const RpcId = Type.Union([Type.Integer(), Type.String()]);

export const RpcRequest = Type.Object(
  {
    id: Type.Optional(RpcId),
    method: Type.String({ minLength: 1, maxLength: 128 }),
    params: Type.Optional(Type.Unknown()),
  },
  { additionalProperties: false },
);
export type RpcRequestT = Static<typeof RpcRequest>;

export const RpcError = Type.Object(
  {
    code: Type.String({ minLength: 1, maxLength: 64 }),
    message: Type.String({ maxLength: 500 }),
  },
  { additionalProperties: false },
);
export type RpcErrorT = Static<typeof RpcError>;

export const RpcResponse = Type.Union([
  Type.Object({ id: RpcId, result: Type.Unknown() }, { additionalProperties: false }),
  Type.Object({ id: RpcId, error: RpcError }, { additionalProperties: false }),
]);
export type RpcResponseT = Static<typeof RpcResponse>;

export const HelloParams = Type.Object(
  {
    token: Type.String({ minLength: 32, maxLength: 256 }),
    protocol: Type.Literal(1),
    client: Type.Optional(Type.String({ maxLength: 64 })),
    lastEventSeq: Type.Optional(Type.Integer({ minimum: 0 })),
  },
  { additionalProperties: false },
);
export type HelloParamsT = Static<typeof HelloParams>;

export const HelloResult = Type.Object(
  { ok: Type.Literal(true), protocol: Type.Literal(1) },
  { additionalProperties: false },
);

/** Server-pushed notification on `/v1/events` (seq increasing per engine). */
export const EngineNotice = Type.Object(
  {
    seq: Type.Integer({ minimum: 1 }),
    method: Type.String({ minLength: 1 }),
    params: Type.Unknown(),
  },
  { additionalProperties: false },
);

/** Server-pushed notification without a sequence (PTY text frames). */
export const PlainNotice = Type.Object(
  {
    method: Type.String({ minLength: 1 }),
    params: Type.Unknown(),
  },
  { additionalProperties: false },
);

export const ProjectRoot = Type.String({ minLength: 1, maxLength: 4096 });

export const ProjectUseRpc = Type.Object({ projectRoot: ProjectRoot }, { additionalProperties: false });

export const ProjectListRpc = Type.Object({ projectRoot: ProjectRoot }, { additionalProperties: false });

export const ProjectReadRpc = Type.Object(
  {
    projectRoot: ProjectRoot,
    path: Type.String({ minLength: 1, maxLength: 240 }),
  },
  { additionalProperties: false },
);

export const ProjectWriteRpc = Type.Object(
  {
    projectRoot: ProjectRoot,
    path: Type.String({ minLength: 1, maxLength: 240 }),
    text: Type.String({ maxLength: 100_000 }),
    createOnly: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export const GraphListRpc = Type.Object({ projectRoot: ProjectRoot }, { additionalProperties: false });

export const GraphReadRpc = Type.Object(
  { projectRoot: ProjectRoot, name: GraphOpenName },
  { additionalProperties: false },
);

export const GraphOpenRpc = Type.Object(
  { projectRoot: ProjectRoot, name: GraphOpenName },
  { additionalProperties: false },
);

export const GraphEnsureRpc = Type.Object(
  { projectRoot: ProjectRoot, openGraph: Type.Optional(GraphOpenName) },
  { additionalProperties: false },
);

export const GraphWriteRpc = Type.Object(
  {
    projectRoot: ProjectRoot,
    graphFile: GraphOpenName,
    graph: Type.Unknown(),
  },
  { additionalProperties: false },
);

export const ProjectScopedRpc = Type.Object({ projectRoot: ProjectRoot }, { additionalProperties: false });

export const StudioWriteRpc = Type.Object(
  { projectRoot: ProjectRoot, file: Type.Unknown() },
  { additionalProperties: false },
);

export const StudioSessionRpc = Type.Object(
  { projectRoot: ProjectRoot, message: Type.Unknown() },
  { additionalProperties: false },
);

export const ChatWriteRpc = Type.Object(
  { projectRoot: ProjectRoot, file: Type.Unknown() },
  { additionalProperties: false },
);

export const ChatTurnRpc = Type.Object(
  { projectRoot: ProjectRoot, message: Type.Unknown() },
  { additionalProperties: false },
);

export const PackageOpenRpc = Type.Object(
  { root: Type.String({ minLength: 1, maxLength: 4096 }) },
  { additionalProperties: false },
);

export const PackageClosedRpc = Type.Object({}, { additionalProperties: false });

export const PackageReadRpc = Type.Object(
  { path: Type.String({ minLength: 1, maxLength: 255 }) },
  { additionalProperties: false },
);

export const PackageWriteRpc = Type.Object(
  {
    path: Type.String({ minLength: 1, maxLength: 255 }),
    text: Type.String({ maxLength: 512_000 }),
    createOnly: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export const RunStartRpc = Type.Object(
  {
    projectRoot: ProjectRoot,
    graphPath: Type.String({ minLength: 1, maxLength: 255 }),
    approved: Type.Boolean(),
    transport: Transport,
    fixture: Type.Optional(FixtureName),
  },
  { additionalProperties: false },
);
export type RunStartRpcT = Static<typeof RunStartRpc>;

export const RunAckRpc = Type.Object(
  {
    runId: Type.String({ minLength: 1, maxLength: 80 }),
    upTo: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);

export const RunCancelRpc = Type.Object(
  { runId: Type.String({ minLength: 1, maxLength: 80 }) },
  { additionalProperties: false },
);

export const ConfigModelsRpc = Type.Object(
  {
    agent: Type.Union([
      Type.Literal("zcode"),
      Type.Literal("codex"),
      Type.Literal("claude"),
      Type.Literal("gemini"),
      Type.Literal("grok"),
      Type.Literal("omp"),
    ]),
  },
  { additionalProperties: false },
);

export const LibraryImportRpc = Type.Object(
  { dir: Type.String({ minLength: 1, maxLength: 4096 }) },
  { additionalProperties: false },
);

export const UiRespondRpc = Type.Object({ response: RendererUiResponse }, { additionalProperties: false });

export const WorkflowInstallLocalRpc = Type.Object(
  { dir: Type.String({ minLength: 1, maxLength: 4096 }) },
  { additionalProperties: false },
);

export const WorkflowInstallArchiveRpc = Type.Object(
  { path: Type.String({ minLength: 1, maxLength: 4096 }) },
  { additionalProperties: false },
);

export const WorkflowExportRpc = Type.Object(
  {
    runId: Type.String({ minLength: 1, maxLength: 80 }),
    name: Type.String({ minLength: 1, maxLength: 120 }),
    destination: Type.String({ minLength: 1, maxLength: 4096 }),
  },
  { additionalProperties: false },
);

export const WorkflowStartRpc = Type.Object(
  {
    workflowId: Type.String({ minLength: 1 }),
    version: Type.String({ minLength: 1 }),
    inputs: Type.Record(Type.String(), Type.String()),
    transport: Type.Optional(WorkflowTransport),
    consentSetup: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export const WorkflowGateRpc = WorkflowGateRequest;

export const MemoryConnectRpc = Type.Object(
  {
    embed: MemoryConnectInvoke.properties.embed,
    llm: MemoryConnectInvoke.properties.llm,
  },
  { additionalProperties: false },
);
export const MemoryDisconnectRpc = Type.Object({}, { additionalProperties: false });
export const MemoryAskRpc = Type.Object({ text: MemoryAskInvoke.properties.text }, { additionalProperties: false });
export const MemoryFactsRpc = Type.Object(
  {
    offset: MemoryFactsInvoke.properties.offset,
    limit: MemoryFactsInvoke.properties.limit,
    q: MemoryFactsInvoke.properties.q,
  },
  { additionalProperties: false },
);
export const MemoryMemoriesRpc = Type.Object(
  {
    offset: MemoryMemoriesInvoke.properties.offset,
    limit: MemoryMemoriesInvoke.properties.limit,
    q: MemoryMemoriesInvoke.properties.q,
  },
  { additionalProperties: false },
);
export const MemoryNeighborhoodRpc = Type.Object(
  { focusId: MemoryNeighborhoodInvoke.properties.focusId },
  { additionalProperties: false },
);

export const MemoryConnectResult = Type.Union([
  Type.Object({ ok: Type.Literal(true) }, { additionalProperties: false }),
  Type.Object({ reason: Type.String({ minLength: 1, maxLength: 400 }) }, { additionalProperties: false }),
]);
export const MemoryAskResult = Type.Union([
  Type.Object({ text: Type.String({ minLength: 1, maxLength: 16_000 }) }, { additionalProperties: false }),
  Type.Object({ reason: Type.String({ minLength: 1, maxLength: 400 }) }, { additionalProperties: false }),
]);

export { FactWindow, Neighborhood, UnitWindow };
export type { RendererUiResponse };
