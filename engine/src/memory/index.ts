import fs from "node:fs";
import path from "node:path";
import type { Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  FactWindow,
  MemoryAskResult,
  MemoryAskRpc,
  MemoryConnectResult,
  MemoryConnectRpc,
  MemoryDisconnectRpc,
  MemoryFactsRpc,
  MemoryMemoriesRpc,
  MemoryNeighborhoodRpc,
  Neighborhood,
  UnitWindow,
} from "@shared/contracts/engine";
import { expectValue } from "../protocol/errors";
import { ProtocolError, type EngineModule } from "../protocol/types";
import { askCli, cliBinding, cliTurn, type CliChat } from "./cli-chat";
import { openDatabase } from "./driver";
import { probeConnection } from "./probe";
import type { SqlDriver } from "./sql";
import { openMemoryStore, type MemoryDb } from "./store";

type MemoryConnectParams = Static<typeof MemoryConnectRpc>;
type MemoryAskParams = Static<typeof MemoryAskRpc>;
type MemoryFactsParams = Static<typeof MemoryFactsRpc>;
type MemoryMemoriesParams = Static<typeof MemoryMemoriesRpc>;
type MemoryNeighborhoodParams = Static<typeof MemoryNeighborhoodRpc>;

type ConnectResult = { ok: true } | { reason: string };

export function createMemoryModule(deps: { dataDir: string; env?: Record<string, string | undefined> }): EngineModule {
  const env = deps.env ?? (process.env as Record<string, string | undefined>);
  const override = env.ULTRA_MEMORY_DB;
  const dbPath =
    typeof override === "string" && override.trim() !== "" ? override : path.join(deps.dataDir, "memory.sqlite");
  const cliEnv: Record<string, string | undefined> = deps.env ? { ...process.env, ...deps.env } : process.env;

  let driver: (SqlDriver & { close(): void }) | null = null;
  let store: MemoryDb | null = null;
  let cliChat: CliChat | null = null;
  let chatEpoch = 0;
  let connectInflight: Promise<ConnectResult> | null = null;
  let activeProbe: AbortController | null = null;
  let activeAsk: AbortController | null = null;

  function ensureStore(): MemoryDb {
    if (store !== null) return store;
    if (dbPath !== ":memory:") fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const opened = openDatabase(dbPath);
    try {
      const next = openMemoryStore(opened);
      driver = opened;
      store = next;
      return next;
    } catch (error) {
      try {
        opened.close();
      } catch {
        /* the open error is the one that matters */
      }
      throw error;
    }
  }

  function guard<T>(label: string, fn: () => T | Promise<T>): Promise<T | { reason: string }> {
    return Promise.resolve()
      .then(fn)
      .catch((error: unknown) => {
        if (error instanceof ProtocolError) throw error;
        const message = error instanceof Error ? error.message : String(error);
        const reason = message.trim() || `${label} failed`;
        return { reason: reason.slice(0, 400) };
      });
  }

  function connect(req: MemoryConnectParams): Promise<ConnectResult> {
    if (connectInflight) return connectInflight;
    const epoch = chatEpoch;
    const controller = new AbortController();
    activeProbe = controller;
    const run = probeConnection(
      req.embed,
      req.llm,
      undefined,
      (input) => cliTurn({ ...input, env: cliEnv, signal: controller.signal }),
      controller.signal,
    )
      .then((result): ConnectResult => {
        if (epoch !== chatEpoch) return result;
        cliChat = "ok" in result && req.llm.where === "cli" ? cliBinding(req.llm.endpoint, req.llm.model) : null;
        return result;
      })
      .then((result): ConnectResult =>
        Value.Check(MemoryConnectResult, result) ? result : { reason: "memory host sent a bad payload" },
      );
    const tracked = run.finally(() => {
      if (connectInflight === tracked) connectInflight = null;
      if (activeProbe === controller) activeProbe = null;
    });
    connectInflight = tracked;
    return tracked;
  }

  const methods: NonNullable<EngineModule["methods"]> = {
    "memory.connect": async (params) => {
      const req = expectValue<MemoryConnectParams>(MemoryConnectRpc, params, "memory.connect");
      return guard("memory.connect", () => connect(req));
    },
    "memory.disconnect": async (params) => {
      expectValue(MemoryDisconnectRpc, params, "memory.disconnect");
      return guard("memory.disconnect", () => {
        chatEpoch += 1;
        activeProbe?.abort();
        activeProbe = null;
        activeAsk?.abort();
        activeAsk = null;
        cliChat = null;
        connectInflight = null;
        const result = { ok: true as const };
        return Value.Check(MemoryConnectResult, result) ? result : { reason: "memory host sent a bad payload" };
      });
    },
    "memory.ask": async (params) => {
      const req = expectValue<MemoryAskParams>(MemoryAskRpc, params, "memory.ask");
      return guard("memory.ask", async () => {
        const controller = new AbortController();
        activeAsk?.abort();
        activeAsk = controller;
        try {
          const result = await askCli(cliChat, req.text, (input) =>
            cliTurn({ ...input, env: cliEnv, signal: controller.signal }),
          );
          return Value.Check(MemoryAskResult, result) ? result : { reason: "memory host sent a bad payload" };
        } finally {
          if (activeAsk === controller) activeAsk = null;
        }
      });
    },
    "memory.facts": async (params) => {
      const req = expectValue<MemoryFactsParams>(MemoryFactsRpc, params, "memory.facts");
      return guard("memory.facts", () => {
        const page = ensureStore().facts(req.q, req.offset, req.limit);
        return Value.Check(FactWindow, page) ? page : { reason: "memory host sent a bad payload" };
      });
    },
    "memory.memories": async (params) => {
      const req = expectValue<MemoryMemoriesParams>(MemoryMemoriesRpc, params, "memory.memories");
      return guard("memory.memories", () => {
        const page = ensureStore().memories(req.q, req.offset, req.limit);
        return Value.Check(UnitWindow, page) ? page : { reason: "memory host sent a bad payload" };
      });
    },
    "memory.neighborhood": async (params) => {
      const req = expectValue<MemoryNeighborhoodParams>(MemoryNeighborhoodRpc, params, "memory.neighborhood");
      return guard("memory.neighborhood", () => {
        const graph = ensureStore().neighborhood(req.focusId);
        return Value.Check(Neighborhood, graph) ? graph : { reason: "neighborhood exceeded the cap" };
      });
    },
  };

  return {
    methods,
    start() {
      ensureStore();
    },
    stop() {
      chatEpoch += 1;
      activeProbe?.abort();
      activeProbe = null;
      activeAsk?.abort();
      activeAsk = null;
      cliChat = null;
      connectInflight = null;
      const closing = driver;
      driver = null;
      store = null;
      if (closing !== null) {
        try {
          closing.close();
        } catch {
          /* already closed */
        }
      }
    },
    health() {
      return {
        role: "memory",
        active: driver !== null,
        connected: cliChat !== null,
      };
    },
  };
}
