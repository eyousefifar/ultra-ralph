import type { PreloadApi } from "@shared/preload-api";
import type { TestShell } from "./bridge/tauri";
import type { EngineInfo } from "./bridge/engine-types";

/**
 * Browser-test injection hooks:
 * - `__ULTRA_SHELL_STUB__` / `__ULTRA_TEST_SHELL__`: fake Tauri invoke/listen.
 * - `__ULTRA_TEST_ENGINE__`: engine `{ port, token }` for run/memory, used
 *   instead of shell `engine_info` invokes when present.
 */
declare global {
  interface Window {
    /** Present in the real app; absent under tests unless a test installs a fake. */
    ultra?: PreloadApi;
    __ULTRA_TEST_SHELL__?: TestShell;
    __ULTRA_SHELL_STUB__?: TestShell;
    __ULTRA_TEST_ENGINE__?: { run?: EngineInfo; memory?: EngineInfo };
  }
}

export {};
