import { Value } from "@sinclair/typebox/value";
import { FactWindow, MemoryAskResult, MemoryConnectResult, Neighborhood, UnitWindow } from "@shared/contracts/memory";
import type { AppearanceApi, ConfigApi, LibraryApi, PreloadApi, StateApi, UpdateApi } from "@shared/preload-api";
import { BridgeError, errorText } from "./errors";
import type { BridgeRuntime } from "./runtime";
import { invokeSafe } from "./tauri";

type MemoryGlobal = NonNullable<PreloadApi["memory"]>;
type ConnectResult = Awaited<ReturnType<MemoryGlobal["connect"]>>;
type AskResult = Awaited<ReturnType<MemoryGlobal["ask"]>>;
type FactsResult = Awaited<ReturnType<MemoryGlobal["facts"]>>;
type MemoriesResult = Awaited<ReturnType<MemoryGlobal["memories"]>>;
type NeighborhoodResult = Awaited<ReturnType<MemoryGlobal["neighborhood"]>>;

const MEMORY_VALIDATORS: Record<string, (value: unknown) => boolean> = {
  "memory.connect": (value) => Value.Check(MemoryConnectResult, value),
  "memory.disconnect": (value) => Value.Check(MemoryConnectResult, value),
  "memory.ask": (value) => Value.Check(MemoryAskResult, value),
  "memory.facts": (value) => Value.Check(FactWindow, value),
  "memory.memories": (value) => Value.Check(UnitWindow, value),
  "memory.neighborhood": (value) => Value.Check(Neighborhood, value),
};

export function buildSystemApi(
  runtime: BridgeRuntime,
): Pick<
  PreloadApi,
  "flags" | "appearance" | "setWindowBackground" | "state" | "config" | "update" | "library" | "memory"
> {
  const { client, context } = runtime;
  const appearance: AppearanceApi = {
    sync: () => runtime.dark,
    subscribe(listener) {
      return runtime.appearance.subscribe((dark) => listener(dark));
    },
  };

  const saveAndFlush = async (data: unknown, flush: boolean): Promise<boolean> => {
    try {
      await invokeSafe("prefs_save", { value: data });
      if (flush) {
        const result = await invokeSafe<unknown>("prefs_flush");
        if (result === false) {
          runtime.persistenceError(new Error("state flush failed"));
          return false;
        }
      }
      return true;
    } catch (error) {
      runtime.persistenceError(error);
      return false;
    }
  };

  const state: StateApi = {
    async load() {
      try {
        const prefs = await invokeSafe<unknown>("prefs_load");
        context.apply(prefs);
        return prefs;
      } catch {
        return context.prefs;
      }
    },
    save(data) {
      context.apply(data);
      void runtime.enqueuePersist(() => saveAndFlush(data, false));
    },
    flushSync(data) {
      context.apply(data);
      void runtime.enqueuePersist(() => saveAndFlush(data, true));
      return true;
    },
    flush(data) {
      context.apply(data);
      return runtime.enqueuePersist(() => saveAndFlush(data, true));
    },
  };

  const config: ConfigApi = {
    liveConfig: async () => {
      try {
        return await client.rpc<{
          available: boolean;
          harnesses?: Array<{
            agent: string;
            binary: string;
            found: boolean;
            path: string | null;
            source: "env" | "path";
          }>;
        }>("run", "config.liveConfig", {});
      } catch {
        return { available: false };
      }
    },
    models: async (agent) => {
      try {
        return await client.rpc<{
          models: Array<{
            id: string;
            displayName?: string;
            isDefault?: boolean;
          }>;
          unavailable?: string;
        }>("run", "config.models", { agent }, { timeoutMs: 15_000 });
      } catch (error) {
        return {
          models: [],
          unavailable: errorText(error, "model catalog is unavailable").slice(0, 200),
        };
      }
    },
  };

  const update: UpdateApi = {
    download() {
      void invokeSafe("updater_download").catch(() => {});
    },
    install() {
      void invokeSafe("updater_install").catch(() => {});
    },
  };

  const library: LibraryApi = {
    importFromDir: async (dir) => {
      try {
        return await client.rpc<Awaited<ReturnType<LibraryApi["importFromDir"]>>>("run", "library.importFromDir", {
          dir,
        });
      } catch (error) {
        return {
          files: [],
          rejected: [
            {
              name: dir,
              reason: errorText(error, "library import failed").slice(0, 400),
            },
          ],
        };
      }
    },
  };

  const memoryCall = async (
    method: string,
    params: unknown,
    timeoutMs: number,
  ): Promise<unknown | { reason: string }> => {
    if (!client.hasRole("memory")) return { reason: "memory is not available" };
    try {
      const result = await client.rpc<unknown>("memory", method, params, {
        timeoutMs,
      });
      if (result !== null && typeof result === "object") {
        const reason = (result as { reason?: unknown }).reason;
        if (typeof reason === "string") return { reason: reason.slice(0, 400) };
      }
      if (MEMORY_VALIDATORS[method]?.(result) !== true) {
        return { reason: "memory host sent a bad payload" };
      }
      return result;
    } catch (error) {
      if (error instanceof BridgeError && error.code === "timeout") {
        return { reason: "memory host timed out" };
      }
      return {
        reason: errorText(error, "memory request failed").slice(0, 400),
      };
    }
  };

  const memory: MemoryGlobal = {
    async connect(body) {
      const timeout = body.llm.where === "cli" ? 180_000 : 12_000;
      return (await memoryCall("memory.connect", body, timeout)) as ConnectResult;
    },
    async disconnect() {
      return (await memoryCall("memory.disconnect", {}, 5_000)) as ConnectResult;
    },
    async ask(body) {
      return (await memoryCall("memory.ask", body, 180_000)) as AskResult;
    },
    async facts(query) {
      return (await memoryCall("memory.facts", query, 5_000)) as FactsResult;
    },
    async memories(query) {
      return (await memoryCall("memory.memories", query, 5_000)) as MemoriesResult;
    },
    async neighborhood(query) {
      return (await memoryCall("memory.neighborhood", query, 5_000)) as NeighborhoodResult;
    },
  };

  return {
    flags: runtime.flags,
    appearance,
    setWindowBackground(hex) {
      void invokeSafe("set_window_background", { hex }).catch(() => {});
    },
    state,
    config,
    update,
    library,
    memory,
  };
}
