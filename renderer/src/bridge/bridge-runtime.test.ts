import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBridge } from "./index";
import { installRpc, installShell, restoreWebSocket, stubWebSocket, tick } from "./test-harness";

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;

beforeEach(() => {
  stubWebSocket();
});

afterEach(() => {
  restoreWebSocket(originalWebSocket);
  (globalThis as unknown as { fetch: typeof fetch }).fetch = originalFetch;
  delete window.__ULTRA_TEST_SHELL__;
  delete window.__ULTRA_SHELL_STUB__;
  delete window.__ULTRA_TEST_ENGINE__;
});

describe("state flush and persistence errors", () => {
  it("flushes through prefs_save + prefs_flush and reports save failures", async () => {
    const shell = installShell({ saveError: "disk full" });
    installRpc({});
    window.__ULTRA_TEST_ENGINE__ = { run: { port: 51234, token: "run-token" } };
    const bridge = await createBridge();
    const events: unknown[] = [];
    bridge.run.onEvent((event) => events.push(event));

    expect(bridge.state.flushSync!({ version: 2, recentProjects: ["/p"] })).toBe(true);
    await tick(5);
    expect(events).toContainEqual({
      kind: "persistence-error",
      message: "disk full",
    });

    events.length = 0;
    shell.options.saveError = undefined;
    shell.calls.length = 0;
    expect(await bridge.state.flush!({ version: 2, recentProjects: ["/q"] })).toBe(true);
    expect(shell.calls.map((call) => call.command)).toEqual(["prefs_save", "prefs_flush"]);
    expect(events).toHaveLength(0);

    shell.options.flushResult = false;
    expect(await bridge.state.flush!({ version: 2, recentProjects: ["/q"] })).toBe(false);
    expect(events).toContainEqual({
      kind: "persistence-error",
      message: "state flush failed",
    });

    shell.options.saveError = "read-only disk";
    expect(await bridge.state.flush!({ version: 2, recentProjects: ["/r"] })).toBe(false);
    expect(events).toContainEqual({
      kind: "persistence-error",
      message: "read-only disk",
    });
  });
});

describe("shell notices and engine lifecycle", () => {
  it("translates updater status and run.start rejection into run notices", async () => {
    const shell = installShell({
      prefs: { version: 2, recentProjects: ["/proj-a"] },
    });
    const rpc = installRpc({
      "run.start": {
        __rpcError: { code: "invalid_params", message: "bad run request" },
      },
    });
    window.__ULTRA_TEST_ENGINE__ = { run: { port: 51234, token: "run-token" } };
    const bridge = await createBridge();
    const events: unknown[] = [];
    bridge.run.onEvent((event) => events.push(event));
    await bridge.state.load();

    shell.emit("updater:status", { state: "available" });
    shell.emit("updater:status", {
      event: "update-downloaded",
      version: "1.2.3",
    });
    shell.emit("updater:status", { state: "error", message: "offline" });
    expect(events).toEqual([
      { kind: "update-available" },
      { kind: "update-downloaded", version: "1.2.3" },
      { kind: "update-error", message: "offline" },
    ]);

    bridge.run.start({
      graphPath: "main.graph",
      approved: true,
      transport: "mock",
    });
    await tick(5);
    const call = rpc.calls.find((item) => item.method === "run.start");
    expect(call?.params).toMatchObject({
      projectRoot: "/proj-a",
      graphPath: "main.graph",
      approved: true,
      transport: "mock",
    });
    expect(events.at(-1)).toEqual({
      kind: "error",
      message: "bad run request",
    });

    shell.emit("engine:ready", {
      role: "run",
      port: 6000,
      token: "new-token",
      protocol: 1,
      pid: 99,
    });
    expect(events.at(-1)).toEqual({
      kind: "error",
      message: "run engine restarted",
    });
    shell.emit("engine:status", { role: "run", state: "fenced" });
    expect(events.at(-1)).toEqual({
      kind: "error",
      message: "run engine fenced",
    });
    const countAfterFence = events.filter(
      (item) => (item as { message?: string }).message === "run engine fenced",
    ).length;
    shell.emit("engine:status", { role: "run", state: "fenced" });
    expect(events.filter((item) => (item as { message?: string }).message === "run engine fenced").length).toBe(
      countAfterFence,
    );
    expect(await bridge.memory!.disconnect()).toEqual({
      reason: "memory is not available",
    });
  });

  it("errors run.start locally when no project is open", async () => {
    installShell();
    installRpc({});
    window.__ULTRA_TEST_ENGINE__ = { run: { port: 51234, token: "run-token" } };
    const bridge = await createBridge();
    const events: unknown[] = [];
    bridge.run.onEvent((event) => events.push(event));
    bridge.run.start({
      graphPath: "main.graph",
      approved: true,
      transport: "mock",
    });
    expect(events).toEqual([{ kind: "error", message: "no project is open" }]);
  });

  it("never re-posts an in-flight run on engine restart or exit", async () => {
    const shell = installShell({
      prefs: { version: 2, recentProjects: ["/proj-a"] },
    });
    const rpc = installRpc({ "run.start": { ok: true } });
    window.__ULTRA_TEST_ENGINE__ = { run: { port: 51234, token: "run-token" } };
    const bridge = await createBridge();
    const events: unknown[] = [];
    bridge.run.onEvent((event) => events.push(event));
    await bridge.state.load();
    bridge.run.start({
      graphPath: "main.graph",
      approved: true,
      transport: "mock",
    });
    await tick(5);
    expect(rpc.calls.filter((call) => call.method === "run.start")).toHaveLength(1);

    shell.emit("engine:ready", {
      role: "run",
      port: 6000,
      token: "new-token",
      protocol: 1,
      pid: 99,
    });
    expect(events.at(-1)).toEqual({
      kind: "error",
      message: "run engine restarted",
    });
    expect(rpc.calls.filter((call) => call.method === "run.start")).toHaveLength(1);

    shell.emit("engine:status", { role: "run", state: "exited" });
    expect(events.at(-1)).toEqual({
      kind: "error",
      message: "run engine disconnected",
    });
    shell.emit("engine:status", { role: "run", state: "fenced" });
    expect(events.at(-1)).toEqual({
      kind: "error",
      message: "run engine fenced",
    });
    shell.emit("engine:status", { role: "run", state: "fenced" });
    expect(events.filter((item) => (item as { message?: string }).message === "run engine fenced")).toHaveLength(1);
    expect(rpc.calls.filter((call) => call.method === "run.start")).toHaveLength(1);
  });

  it("keeps the shell-owned project root when run.start receives extra fields", async () => {
    installShell({ prefs: { version: 2, recentProjects: ["/proj-a"] } });
    const rpc = installRpc({ "run.start": { ok: true } });
    window.__ULTRA_TEST_ENGINE__ = { run: { port: 51234, token: "run-token" } };
    const bridge = await createBridge();
    await bridge.state.load();
    bridge.run.start({
      graphPath: "main.graph",
      approved: true,
      transport: "mock",
      projectRoot: "/evil",
      extra: "drop-me",
    } as Parameters<typeof bridge.run.start>[0]);
    await tick(5);
    expect(rpc.calls.find((call) => call.method === "run.start")?.params).toEqual({
      projectRoot: "/proj-a",
      graphPath: "main.graph",
      approved: true,
      transport: "mock",
    });
  });
});

describe("memory role RPCs", () => {
  it("routes memory methods to the memory engine port and surfaces failures as reasons", async () => {
    installShell();
    const rpc = installRpc({
      "memory.connect": { ok: true },
      "memory.disconnect": { ok: true },
      "memory.facts": { total: 1, matched: 1, rows: [] },
      "memory.ask": {
        __rpcError: { code: "internal", message: "provider failed" },
      },
      "memory.neighborhood": { nodes: [], edges: [], clipped: false },
    });
    window.__ULTRA_TEST_ENGINE__ = {
      run: { port: 51234, token: "run-token" },
      memory: { port: 51235, token: "mem-token" },
    };
    const bridge = await createBridge();
    const body = {
      embed: {
        where: "local" as const,
        endpoint: "http://embed",
        model: "embed-model",
      },
      llm: {
        where: "local" as const,
        endpoint: "http://llm",
        model: "llm-model",
      },
    };
    expect(await bridge.memory!.connect(body)).toEqual({ ok: true });
    const connectCall = rpc.calls.at(-1)!;
    expect(connectCall.url).toBe("http://127.0.0.1:51235/v1/rpc");
    expect(connectCall.authorization).toBe("Bearer mem-token");
    expect(connectCall.params).toEqual(body);

    expect(await bridge.memory!.facts({ offset: 0, limit: 10, q: "x" })).toEqual({
      total: 1,
      matched: 1,
      rows: [],
    });
    expect(await bridge.memory!.ask({ text: "why" })).toEqual({
      reason: "provider failed",
    });
    expect(await bridge.memory!.neighborhood({ focusId: "u-1" })).toEqual({
      nodes: [],
      edges: [],
      clipped: false,
    });
    expect(await bridge.memory!.disconnect()).toEqual({ ok: true });
  });
});

describe("workflow pickers and ui channel", () => {
  it("routes pickers to shell invokes and workflow RPCs", async () => {
    const shell = installShell({
      extra: {
        pick_directory: (args) => (args?.title === "Install workflow package folder" ? "/pkg/dir" : null),
        pick_file: () => "/tmp/release.ultra",
        pick_save_path: () => "/tmp/out.txt",
      },
    });
    const rpc = installRpc({
      "workflow.installLocal": { ok: true, item: { id: "x" } },
      "workflow.installArchive": { ok: false, reason: "bad archive" },
      "workflow.exportArtifact": { ok: true },
      "ui.respond": { ok: true },
    });
    window.__ULTRA_TEST_ENGINE__ = { run: { port: 51234, token: "run-token" } };
    const bridge = await createBridge();
    expect(await bridge.workflow!.installLocal()).toMatchObject({ ok: true });
    expect(rpc.calls.at(-1)).toMatchObject({
      method: "workflow.installLocal",
      params: { dir: "/pkg/dir" },
    });
    expect(await bridge.workflow!.installArchive()).toEqual({
      ok: false,
      reason: "bad archive",
    });
    expect(rpc.calls.at(-1)).toMatchObject({
      method: "workflow.installArchive",
      params: { path: "/tmp/release.ultra" },
    });
    expect(
      await bridge.workflow!.exportArtifact({
        runId: "run-1",
        name: "out.txt",
      }),
    ).toEqual({ ok: true });
    expect(rpc.calls.at(-1)).toMatchObject({
      method: "workflow.exportArtifact",
      params: { runId: "run-1", name: "out.txt", destination: "/tmp/out.txt" },
    });
    shell.options.extra = {
      pick_directory: () => null,
      pick_file: () => null,
      pick_save_path: () => null,
    };
    expect(await bridge.workflow!.installLocal()).toEqual({ cancelled: true });
    expect(await bridge.workflow!.installArchive()).toEqual({
      cancelled: true,
    });
    expect(
      await bridge.workflow!.exportArtifact({
        runId: "run-1",
        name: "out.txt",
      }),
    ).toEqual({ cancelled: true });

    const off = bridge.ui!.onRequest(() => {});
    expect(typeof off).toBe("function");
    off();
    bridge.ui!.respond({ reqId: 1, result: {} });
    await tick(5);
    expect(rpc.calls.at(-1)).toMatchObject({
      method: "ui.respond",
      params: { response: { reqId: 1, result: {} } },
    });
  });
});
