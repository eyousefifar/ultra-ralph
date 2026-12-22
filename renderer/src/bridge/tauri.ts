import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/**
 * Thin Tauri invoke/listen wrapper. This is the ONLY renderer module that
 * imports `@tauri-apps/api`: stores and features go through `window.ultra`.
 *
 * Browser/jsdom tests inject a shell stub on either
 * `window.__ULTRA_TEST_SHELL__` or `window.__ULTRA_SHELL_STUB__`:
 *
 *   window.__ULTRA_SHELL_STUB__ = {
 *     invoke: async (command, args) => ...,
 *     listen: (event, handler) => () => {},
 *   }
 *
 * `listen` may invoke `handler(payload)` or `handler({ payload })`; both are
 * normalized here. Nothing throws at import time.
 */

export interface TestShell {
  invoke(command: string, args?: Record<string, unknown>): unknown | Promise<unknown>;
  listen?(event: string, handler: (event: unknown) => void): unknown | Promise<unknown>;
}

export interface TestEngineInfo {
  port: number;
  token: string;
  protocol?: number;
  pid?: number;
}

export interface TestEngineGlobals {
  run?: TestEngineInfo;
  memory?: TestEngineInfo;
}

export function isTauri(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as unknown as Record<string, unknown>;
  return "__TAURI_INTERNALS__" in w || "__TAURI__" in w;
}

export function getTestShell(): TestShell | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    __ULTRA_TEST_SHELL__?: unknown;
    __ULTRA_SHELL_STUB__?: unknown;
  };
  for (const candidate of [w.__ULTRA_TEST_SHELL__, w.__ULTRA_SHELL_STUB__]) {
    if (candidate === null || typeof candidate !== "object") continue;
    const shell = candidate as Partial<TestShell>;
    if (typeof shell.invoke === "function") return shell as TestShell;
  }
  return null;
}

/** True when shell commands/events have a backend (Tauri or a test stub). */
export function hasShellTransport(): boolean {
  return isTauri() || getTestShell() !== null;
}

export async function invokeSafe<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T> {
  const stub = getTestShell();
  if (stub !== null) return (await stub.invoke(command, args)) as T;
  if (isTauri()) {
    const result = args === undefined ? await invoke<T>(command) : await invoke<T>(command, args);
    return result;
  }
  throw new Error(`shell command unavailable: ${command}`);
}

function unwrapEvent(raw: unknown): unknown {
  if (raw !== null && typeof raw === "object" && "payload" in raw) {
    return (raw as { payload?: unknown }).payload;
  }
  return raw;
}

/** Subscribe to a Tauri or test-shell event. Returns an unsubscribe function. */
export async function listenSafe(event: string, handler: (payload: unknown) => void): Promise<() => void> {
  const stub = getTestShell();
  if (stub !== null && typeof stub.listen === "function") {
    try {
      const unlisten = await stub.listen(event, (raw) => handler(unwrapEvent(raw)));
      if (typeof unlisten === "function") {
        return () => {
          try {
            (unlisten as () => void)();
          } catch {
            /* already gone */
          }
        };
      }
      return () => {};
    } catch {
      return () => {};
    }
  }
  if (isTauri()) {
    try {
      const unlisten = await listen(event, (raw) => handler((raw as { payload?: unknown }).payload));
      return () => {
        try {
          unlisten();
        } catch {
          /* already gone */
        }
      };
    } catch {
      return () => {};
    }
  }
  return () => {};
}
