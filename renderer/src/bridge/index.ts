import type { PreloadApi, UltraFlags } from "@shared/preload-api";
import { createBridgeApi } from "./api";
import { PrefsContext } from "./context";
import { EngineClient, normalizeEngineInfo, type EngineInfo } from "./engine-client";
import { sameEngineInfo } from "./engine-types";
import { BridgeRuntime } from "./runtime";
import { hasShellTransport, invokeSafe, listenSafe } from "./tauri";
import { translateUpdaterStatus } from "./updater";

type ShellClosingHandler = () => void;
const shellClosingHandlers = new Set<ShellClosingHandler>();

/** Register a callback fired when the shell starts its quit close handshake. */
export function onShellClosing(handler: ShellClosingHandler): () => void {
  shellClosingHandlers.add(handler);
  return () => {
    shellClosingHandlers.delete(handler);
  };
}

interface TestEngineView {
  present: boolean;
  run: EngineInfo | null;
  memory: EngineInfo | null;
}

function readTestEngine(): TestEngineView {
  if (typeof window === "undefined") return { present: false, run: null, memory: null };
  const raw = window.__ULTRA_TEST_ENGINE__;
  if (raw === undefined || raw === null) return { present: false, run: null, memory: null };
  return {
    present: true,
    run: normalizeEngineInfo(raw.run),
    memory: normalizeEngineInfo(raw.memory),
  };
}

async function resolveEngineInfo(test: TestEngineView): Promise<{ run: EngineInfo | null; memory: EngineInfo | null }> {
  if (test.present) return { run: test.run, memory: test.memory };
  const [run, memory] = await Promise.all([
    invokeSafe<unknown>("engine_info", { role: "run" }).catch(() => null),
    invokeSafe<unknown>("engine_info", { role: "memory" }).catch(() => null),
  ]);
  return { run: normalizeEngineInfo(run), memory: normalizeEngineInfo(memory) };
}

const DEFAULT_FLAGS: UltraFlags = {
  mock: false,
  mockScript: null,
  test: false,
  live: false,
};

/** Sanitize shell_flags with the legacy preload rule: mock/script require test. */
function sanitizeFlags(raw: unknown): UltraFlags {
  if (raw === null || typeof raw !== "object") return DEFAULT_FLAGS;
  const record = raw as Record<string, unknown>;
  const test = record.test === true;
  return {
    test,
    mock: test && record.mock === true,
    mockScript: test && typeof record.mockScript === "string" ? record.mockScript : null,
    live: record.live === true,
  };
}

async function loadFlags(): Promise<UltraFlags> {
  try {
    return sanitizeFlags(await invokeSafe<unknown>("shell_flags"));
  } catch {
    return DEFAULT_FLAGS;
  }
}

async function loadAppearance(): Promise<boolean> {
  try {
    return (await invokeSafe<unknown>("appearance_sync")) === true;
  } catch {
    return false;
  }
}

function extractDark(payload: unknown): boolean | null {
  if (typeof payload === "boolean") return payload;
  if (payload !== null && typeof payload === "object") {
    const dark = (payload as { dark?: unknown }).dark;
    if (typeof dark === "boolean") return dark;
  }
  return null;
}

function extractPath(payload: unknown): string | null {
  if (typeof payload === "string" && payload.trim() !== "") return payload;
  if (payload !== null && typeof payload === "object") {
    const path = (payload as { path?: unknown }).path;
    if (typeof path === "string" && path.trim() !== "") return path;
  }
  return null;
}

type ShellDispatch = (event: string, payload: unknown) => void;

function handleShellEvent(runtime: BridgeRuntime, event: string, payload: unknown): void {
  const { client } = runtime;
  if (event === "shell:appearance") {
    const dark = extractDark(payload);
    if (dark !== null) runtime.setDark(dark);
    return;
  }
  if (event === "engine:ready") {
    const info = normalizeEngineInfo(payload);
    if (info === null || payload === null || typeof payload !== "object") return;
    const role = (payload as { role?: unknown }).role;
    if (role === "memory") {
      client.setEngineInfo("memory", info);
      return;
    }
    if (role !== "run" && role !== undefined) return;
    const previous = client.engineInfo("run");
    const changed = previous !== null && !sameEngineInfo(previous, info);
    const wasStopped = runtime.runStoppedByStatus;
    const inFlight = runtime.runInFlight;
    client.setEngineInfo("run", info);
    client.setStopped(false);
    runtime.runStoppedByStatus = false;
    runtime.runStatusNotice = null;
    // Never re-post an in-flight run; surface the interruption instead.
    if (changed || wasStopped || inFlight) runtime.runError("run engine restarted");
    return;
  }
  if (event === "engine:status") {
    if (payload === null || typeof payload !== "object") return;
    const record = payload as Record<string, unknown>;
    const state = typeof record.state === "string" ? record.state : record.status;
    if (state !== "exited" && state !== "fenced") return;
    if (record.role === "memory") {
      client.setEngineInfo("memory", null);
      return;
    }
    if (record.role !== "run" && record.role !== undefined) return;
    const first = !runtime.runStoppedByStatus;
    const status = state === "fenced" ? "fenced" : "exited";
    runtime.runStoppedByStatus = true;
    runtime.runInFlight = false;
    client.stop();
    client.setEngineInfo("run", null);
    // `exited` followed by `fenced` upgrades the notice; repeats are quiet.
    if (first || (status === "fenced" && runtime.runStatusNotice !== "fenced")) {
      runtime.runStatusNotice = status;
      runtime.runError(status === "fenced" ? "run engine fenced" : "run engine disconnected");
    }
    return;
  }
  if (event === "shell:opened-with") {
    const path = extractPath(payload);
    if (path === null || typeof window === "undefined") return;
    // Deep-link/single-instance open. Dispatched as a window CustomEvent
    // (`detail` = absolute path) so stores can consume it without Tauri APIs.
    try {
      window.dispatchEvent(new CustomEvent("ultra:opened-with", { detail: path }));
    } catch {
      /* custom events unavailable */
    }
    return;
  }
  if (event === "updater:status") {
    const notice = translateUpdaterStatus(payload);
    if (notice !== null) runtime.run.emit(notice);
    return;
  }
  if (event === "shell:closing") {
    if (typeof window !== "undefined") {
      try {
        window.dispatchEvent(new Event("beforeunload"));
      } catch {
        /* ignore */
      }
    }
    for (const handler of [...shellClosingHandlers]) {
      try {
        handler();
      } catch {
        /* closing must continue */
      }
    }
    // The beforeunload listeners synchronously enqueue the prefs snapshot,
    // graph write, and Studio/chat write. Wait for all of them to reach the
    // engines, then flush shell prefs and acknowledge the close handshake.
    void (async () => {
      try {
        await runtime.waitForWrites();
      } catch {
        /* best effort: cleanup must still be acknowledged */
      }
      try {
        await invokeSafe("prefs_flush");
      } catch {
        /* shell fallback still flushes */
      }
      try {
        await invokeSafe("shell_close_ready");
      } catch {
        /* older shell may not support the ack; its timeout proceeds */
      }
    })();
  }
}

function registerShellListeners(dispatch: ShellDispatch): Promise<unknown>[] {
  const listen = (event: string): Promise<unknown> => listenSafe(event, (payload) => dispatch(event, payload));
  return [
    listen("shell:appearance"),
    listen("engine:ready"),
    listen("engine:status"),
    listen("shell:opened-with"),
    listen("updater:status"),
    listen("shell:closing"),
  ];
}

/**
 * Boot the renderer bridge. `main.tsx` awaits this before mounting React.
 * Connection info comes from `engine_info` or, in browser tests, from
 * `window.__ULTRA_TEST_ENGINE__`; shell commands/events come from Tauri or a
 * `window.__ULTRA_TEST_SHELL__` / `__ULTRA_SHELL_STUB__` fake.
 *
 * Shell listeners are installed before the bootstrap queries so events fired
 * during boot (`engine:ready`, `shell:appearance`, ...) are queued, not lost.
 */
export async function createBridge(): Promise<PreloadApi> {
  const testEngine = readTestEngine();
  if (!hasShellTransport() && !testEngine.present) {
    throw new Error("Ultra Ralph bridge is unavailable: no desktop shell or test shell is present");
  }
  let runtime: BridgeRuntime | null = null;
  const queued: Array<{ event: string; payload: unknown }> = [];
  const dispatch: ShellDispatch = (event, payload) => {
    try {
      if (runtime === null) {
        queued.push({ event, payload });
        return;
      }
      handleShellEvent(runtime, event, payload);
    } catch (error) {
      console.error(`[bridge] ${event} handler failed:`, error);
    }
  };
  await Promise.all(registerShellListeners(dispatch));
  const [engine, flags, initialDark] = await Promise.all([
    resolveEngineInfo(testEngine),
    loadFlags(),
    loadAppearance(),
  ]);
  const client = new EngineClient({ run: engine.run, memory: engine.memory });
  const context = new PrefsContext();
  runtime = new BridgeRuntime(client, context, flags, initialDark);
  for (const item of queued.splice(0)) dispatch(item.event, item.payload);
  const api = createBridgeApi(runtime);
  client.start();
  return api;
}
