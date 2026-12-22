import type { Static } from "@sinclair/typebox";
import { ConfigModelsRpc } from "@shared/contracts/engine";
import { AgentKind } from "@shared/contracts/graph";
import type { EngineContext, EngineModule } from "../protocol/types";
import { expectValue } from "../protocol/errors";
import { fetchModelCatalog } from "./model-catalog";
import { listHarnesses } from "./paths";

export const MODEL_CATALOG_TIMEOUT_MS = 14_000;

type AgentKindT = Static<typeof AgentKind>;
type ConfigModelsParamsT = { agent: AgentKindT };

export interface HarnessModuleOptions {
  env?: Record<string, string | undefined>;
  /** Test seam; production uses the 14 s deadline (under the 15 s client wait). */
  modelTimeoutMs?: number;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Engine harness/config module (protocol v1):
 * - `config.liveConfig` → `{ available, harnesses }` from PATH/env discovery.
 * - `config.models` → the harness's model catalog; failures/timeouts degrade
 *   to `{ models: [], unavailable }`, never a raw thrown error.
 */
export function createHarnessModule(options: HarnessModuleOptions = {}): EngineModule {
  const timeoutMs = options.modelTimeoutMs ?? MODEL_CATALOG_TIMEOUT_MS;
  const envFor = (ctx: EngineContext): Record<string, string | undefined> =>
    options.env ?? ctx.env ?? (process.env as Record<string, string | undefined>);

  return {
    methods: {
      "config.liveConfig": (_params, ctx) => {
        let harnesses: ReturnType<typeof listHarnesses>;
        try {
          harnesses = listHarnesses(envFor(ctx));
        } catch {
          harnesses = [];
        }
        return {
          available: harnesses.some((harness) => harness.found),
          harnesses,
        };
      },
      "config.models": async (params, ctx) => {
        const { agent } = expectValue<ConfigModelsParamsT>(ConfigModelsRpc, params, "config.models");
        const env = envFor(ctx);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const timeout = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              reject(new Error(`model catalog timed out for "${agent}"`));
            }, timeoutMs);
          });
          const models = await Promise.race([fetchModelCatalog(agent, env), timeout]);
          return { models };
        } catch (error) {
          const message = messageOf(error).trim();
          return {
            models: [],
            unavailable: (message === "" ? `model catalog is unavailable for "${agent}"` : message).slice(0, 200),
          };
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      },
    },
  };
}

export { listHarnesses, broadenPath, installHarnessPath, loginShellPath } from "./paths";
export type { HarnessStatus } from "./paths";
export { resolveLivePtyRoute } from "./live-routing";
export type { LiveAgentRoute, LiveRoute, RouteEnv } from "./live-routing";
export { fetchModelCatalog, ModelCatalogError } from "./model-catalog";
export { assertAllowedCwd } from "./spawn-cwd";
