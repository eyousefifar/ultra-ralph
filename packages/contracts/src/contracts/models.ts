import { Type, type Static } from "@sinclair/typebox";
import { AgentKind } from "./graph";

/**
 * Model catalogs (operator request: the inspector's model field is a CHOICE
 * list fetched from the harness, never free text). The run-host resolves each
 * agent's catalog — zcode's on-disk provider descriptor, `grok models`,
 * codex's app-server `model/list` RPC — and answers a reqId-correlated
 * request. Notices ride the utility→main port but are NEVER relayed to the
 * renderer as events; main answers the pending `ultra:models-list` invoke.
 */

export const ModelOption = Type.Object(
  {
    /** The model id exactly as the harness accepts it (argv / config). */
    id: Type.String({ minLength: 1, maxLength: 128 }),
    /** Optional friendlier name from the harness catalog. */
    displayName: Type.Optional(Type.String({ maxLength: 128 })),
    /** The harness's own default (shown, and preselected as "harness default"). */
    isDefault: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export const ListModelsRequest = Type.Object(
  {
    kind: Type.Literal("list-models"),
    /** Correlation id: main matches the reply to the pending renderer invoke. */
    reqId: Type.Integer({ minimum: 0, maximum: 1e9 }),
    agent: AgentKind,
  },
  { additionalProperties: false },
);

/** Utility → main only (never relayed to the renderer firehose). An empty
 *  `models` with `error` set means the harness has no fetchable catalog. */
export const ModelsNotice = Type.Object(
  {
    kind: Type.Literal("models"),
    reqId: Type.Integer({ minimum: 0, maximum: 1e9 }),
    agent: AgentKind,
    models: Type.Array(ModelOption, { maxItems: 400 }),
    error: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  },
  { additionalProperties: false },
);

export type ModelOptionT = Static<typeof ModelOption>;
export type ListModelsRequestT = Static<typeof ListModelsRequest>;
export type ModelsNoticeT = Static<typeof ModelsNotice>;
