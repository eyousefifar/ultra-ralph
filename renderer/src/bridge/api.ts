import type { PreloadApi } from "@shared/preload-api";
import { buildDocumentApi } from "./api-doc";
import { buildProjectGraphApi } from "./api-project";
import { buildRunPtyApi } from "./api-run";
import { buildSystemApi } from "./api-system";
import type { BridgeRuntime } from "./runtime";

export function createBridgeApi(runtime: BridgeRuntime): PreloadApi {
  return {
    ...buildSystemApi(runtime),
    ...buildRunPtyApi(runtime),
    ...buildProjectGraphApi(runtime),
    ...buildDocumentApi(runtime),
  };
}
