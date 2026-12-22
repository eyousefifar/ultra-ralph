import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "bun:test";
import { Value } from "@sinclair/typebox/value";
import { FactWindow, Neighborhood, UnitWindow } from "@shared/contracts/engine";
import { ProtocolError, type ClientConnection, type EngineContext, type MethodHandler } from "../protocol/types";
import { openDatabase } from "./driver";
import { createMemoryModule } from "./index";

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-memory-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const ctx = {} as EngineContext;
const conn = {} as ClientConnection;

async function call(mod: ReturnType<typeof createMemoryModule>, method: string, params?: unknown): Promise<unknown> {
  const handler = mod.methods?.[method] as MethodHandler | undefined;
  if (!handler) throw new Error(`missing method ${method}`);
  return await handler(params, ctx, conn);
}

describe("memory module", () => {
  it("serves the authored seed through validated contracts", async () => {
    const dataDir = tempDir();
    const mod = createMemoryModule({ dataDir, env: {} });
    const file = path.join(dataDir, "memory.sqlite");
    expect(fs.existsSync(file)).toBe(false);
    expect(mod.health?.(ctx)).toMatchObject({ role: "memory", active: false });

    await mod.start?.(ctx);
    expect(fs.existsSync(file)).toBe(true);

    const facts = (await call(mod, "memory.facts", {
      offset: 0,
      limit: 20,
      q: "",
    })) as {
      total: number;
      matched: number;
      rows: Array<{ id: string; unitId: string }>;
    };
    expect(Value.Check(FactWindow, facts)).toBe(true);
    expect(facts.total).toBe(4);
    expect(facts.rows).toHaveLength(4);

    const linked = (await call(mod, "memory.facts", {
      offset: 0,
      limit: 20,
      q: "LINK",
    })) as {
      total: number;
      matched: number;
      rows: Array<{ id: string; unitId: string }>;
    };
    expect(Value.Check(FactWindow, linked)).toBe(true);
    expect(linked.total).toBe(4);
    expect(linked.matched).toBe(1);
    expect(linked.rows[0]?.unitId).toBe("u-4877");

    const memories = (await call(mod, "memory.memories", {
      offset: 0,
      limit: 20,
      q: "cite",
    })) as {
      total: number;
      matched: number;
      rows: unknown[];
    };
    expect(Value.Check(UnitWindow, memories)).toBe(true);
    expect(memories.total).toBe(6);
    expect(memories.matched).toBe(3);

    const graph = (await call(mod, "memory.neighborhood", {
      focusId: "u-4877",
    })) as {
      nodes: Array<{ id: string }>;
      edges: unknown[];
      clipped: boolean;
    };
    expect(Value.Check(Neighborhood, graph)).toBe(true);
    expect(graph.clipped).toBe(false);
    expect(graph.nodes.map((node) => node.id)).toEqual(expect.arrayContaining(["u-4877", "u-2201", "u-1944"]));
    expect(mod.health?.(ctx)).toMatchObject({ role: "memory", active: true });

    await mod.stop?.(ctx);
    expect(mod.health?.(ctx)).toMatchObject({
      role: "memory",
      active: false,
      connected: false,
    });
  });

  it("enables WAL, foreign keys, and a busy timeout", () => {
    const file = path.join(tempDir(), "pragmas.sqlite");
    const db = openDatabase(file);
    try {
      db.exec(
        "CREATE TABLE parent (id INTEGER PRIMARY KEY); CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id))",
      );
      db.run("INSERT INTO parent (id) VALUES (?)", [1]);
      expect(() => db.run("INSERT INTO child (id, parent_id) VALUES (?, ?)", [1, 99])).toThrow();
      const mode = db.all("PRAGMA journal_mode")[0]?.journal_mode;
      const fk = db.all("PRAGMA foreign_keys")[0]?.foreign_keys;
      const busy = db.all("PRAGMA busy_timeout")[0]?.timeout;
      expect(String(mode).toLowerCase()).toBe("wal");
      expect(Number(fk)).toBe(1);
      expect(Number(busy)).toBe(5000);
    } finally {
      db.close();
    }
  });

  it("uses ULTRA_MEMORY_DB when set and opens lazily", async () => {
    const dataDir = tempDir();
    const customFile = path.join(tempDir(), "nested", "custom.sqlite");
    const mod = createMemoryModule({
      dataDir,
      env: { ULTRA_MEMORY_DB: customFile },
    });
    const facts = (await call(mod, "memory.facts", {
      offset: 0,
      limit: 20,
      q: "",
    })) as { total: number };
    expect(facts.total).toBe(4);
    expect(fs.existsSync(customFile)).toBe(true);
    expect(fs.existsSync(path.join(dataDir, "memory.sqlite"))).toBe(false);
    await mod.stop?.(ctx);
  });

  it("rejects invalid params with invalid_params", async () => {
    const mod = createMemoryModule({ dataDir: tempDir(), env: {} });
    await expect(call(mod, "memory.facts", { offset: -1, limit: 20, q: "" })).rejects.toBeInstanceOf(ProtocolError);
    await expect(call(mod, "memory.neighborhood", { focusId: "" })).rejects.toMatchObject({ code: "invalid_params" });
    await expect(call(mod, "memory.ask", { text: "" })).rejects.toMatchObject({
      code: "invalid_params",
    });
  });

  it("wraps store failures as a bounded reason", async () => {
    const notADir = path.join(tempDir(), "file");
    fs.writeFileSync(notADir, "not a directory");
    const mod = createMemoryModule({ dataDir: notADir, env: {} });
    const result = (await call(mod, "memory.facts", {
      offset: 0,
      limit: 20,
      q: "",
    })) as { reason: string };
    expect(typeof result.reason).toBe("string");
    expect(result.reason.length).toBeGreaterThan(0);
    expect(result.reason.length).toBeLessThanOrEqual(400);
    expect(result.reason).not.toContain("\n    at ");
  });

  it("returns provider reasons without touching the network and handles disconnect", async () => {
    const mod = createMemoryModule({ dataDir: tempDir(), env: {} });
    expect(await call(mod, "memory.ask", { text: "hi" })).toEqual({
      reason: "Ask needs a connected CLI language model",
    });
    expect(
      await call(mod, "memory.connect", {
        embed: { where: "local", endpoint: " ", model: "x" },
        llm: { where: "local", endpoint: "http://127.0.0.1:1/v1", model: "y" },
      }),
    ).toEqual({ reason: "Both models need an endpoint and a model." });
    expect(await call(mod, "memory.disconnect", {})).toEqual({ ok: true });
  });

  it("shares one in-flight provider probe between concurrent connects", async () => {
    const originalFetch = globalThis.fetch;
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      calls.push(String(input));
      await gate;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    try {
      const mod = createMemoryModule({ dataDir: tempDir(), env: {} });
      const embed = {
        where: "local" as const,
        endpoint: "http://127.0.0.1:8081/v1",
        model: "e",
      };
      const llm = {
        where: "local" as const,
        endpoint: "http://127.0.0.1:8080/v1",
        model: "l",
      };
      const first = call(mod, "memory.connect", { embed, llm });
      const second = call(mod, "memory.connect", { embed, llm });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(calls).toHaveLength(2);
      release();
      expect(await first).toEqual({ ok: true });
      expect(await second).toEqual({ ok: true });
      expect(calls).toHaveLength(2);
    } finally {
      release();
      globalThis.fetch = originalFetch;
    }
  });

  it("binds a CLI language model for ask and clears it on disconnect", async () => {
    const binDir = tempDir();
    const fakeDroid = path.join(binDir, "droid");
    fs.writeFileSync(
      fakeDroid,
      '#!/bin/sh\nprintf \'%s\\n\' \'{"type":"result","subtype":"success","result":"pong"}\'\n',
    );
    fs.chmodSync(fakeDroid, 0o755);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
    try {
      const mod = createMemoryModule({
        dataDir: tempDir(),
        env: { PATH: `${binDir}:${process.env.PATH ?? ""}` },
      });
      const connected = await call(mod, "memory.connect", {
        embed: {
          where: "local",
          endpoint: "http://127.0.0.1:8081/v1",
          model: "e",
        },
        llm: { where: "cli", endpoint: "droid", model: "glm-5.3-flash" },
      });
      expect(connected).toEqual({ ok: true });
      expect(mod.health?.(ctx)).toMatchObject({ connected: true });
      expect(await call(mod, "memory.ask", { text: "what?" })).toEqual({
        text: "pong",
      });
      expect(await call(mod, "memory.disconnect", {})).toEqual({ ok: true });
      expect(mod.health?.(ctx)).toMatchObject({ connected: false });
      expect(await call(mod, "memory.ask", { text: "what?" })).toEqual({
        reason: "Ask needs a connected CLI language model",
      });
      await mod.stop?.(ctx);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
