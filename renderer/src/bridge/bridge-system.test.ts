import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBridge } from "./index";
import { installRpc, installShell, restoreWebSocket, stubWebSocket, tick, type ShellStub } from "./test-harness";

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

const ENGINE = { run: { port: 51234, token: "run-token" } };

describe("bridge bootstrap", () => {
  it("applies the legacy mock/script flag rule and defaults when shell_flags fails", async () => {
    installShell({
      flags: {
        test: false,
        mock: true,
        mockScript: "/tmp/fixture.json",
        live: true,
      },
    });
    installRpc({});
    window.__ULTRA_TEST_ENGINE__ = ENGINE;
    const first = await createBridge();
    expect(first.flags).toEqual({
      test: false,
      mock: false,
      mockScript: null,
      live: true,
    });

    installShell({
      extra: {
        shell_flags: () => {
          throw new Error("flags unavailable");
        },
      },
    });
    window.__ULTRA_TEST_ENGINE__ = ENGINE;
    const second = await createBridge();
    expect(second.flags).toEqual({
      test: false,
      mock: false,
      mockScript: null,
      live: false,
    });
  });

  it("registers shell listeners before bootstrap queries and queues early events", async () => {
    let shell!: ShellStub;
    let listenersDuringFlags = 0;
    shell = installShell({
      dark: true,
      flags: { test: false, mock: false, mockScript: null, live: false },
      extra: {
        shell_flags: () => {
          listenersDuringFlags = shell.listenerCount("shell:appearance");
          shell.emit("shell:appearance", { dark: false });
          shell.emit("shell:opened-with", { path: "/opened/during-boot" });
          return { test: false, mock: false, mockScript: null, live: false };
        },
      },
    });
    installRpc({});
    window.__ULTRA_TEST_ENGINE__ = ENGINE;
    const opened: string[] = [];
    const onOpened = (event: Event): void => {
      opened.push((event as CustomEvent<string>).detail);
    };
    window.addEventListener("ultra:opened-with", onOpened);
    try {
      const bridge = await createBridge();
      expect(listenersDuringFlags).toBe(1);
      expect(bridge.appearance.sync()).toBe(false);
      expect(opened).toEqual(["/opened/during-boot"]);
      shell.emit("shell:opened-with", { path: "/opened/after-boot" });
      expect(opened).toEqual(["/opened/during-boot", "/opened/after-boot"]);
    } finally {
      window.removeEventListener("ultra:opened-with", onOpened);
    }
  });

  it("maps only meaningful updater statuses and ignores progress/checking states", async () => {
    const shell = installShell();
    installRpc({});
    window.__ULTRA_TEST_ENGINE__ = ENGINE;
    const bridge = await createBridge();
    const events: unknown[] = [];
    bridge.run.onEvent((event) => events.push(event));
    shell.emit("updater:status", { kind: "checking" });
    shell.emit("updater:status", { kind: "download-progress", percent: 40 });
    shell.emit("updater:status", { kind: "up-to-date" });
    shell.emit("updater:status", { kind: "installing" });
    expect(events).toEqual([]);
    shell.emit("updater:status", {
      kind: "update_downloaded",
      version: "2.0.0",
    });
    shell.emit("updater:status", { kind: "update-failed" });
    expect(events).toEqual([
      { kind: "update-downloaded", version: "2.0.0" },
      { kind: "update-error", message: "the update failed" },
    ]);
  });
});

describe("bridge error mapping", () => {
  it("maps config, memory and library failures to legacy fallback shapes", async () => {
    installShell();
    const rpc = installRpc({
      "config.liveConfig": {
        __rpcError: { code: "internal", message: "discovery failed" },
      },
      "config.models": {
        __rpcError: { code: "internal", message: "catalog failed" },
      },
      "memory.connect": { bogus: true },
      "memory.facts": { __rpcError: { code: "timeout", message: "slow" } },
      "memory.ask": { __rpcError: { code: "timeout", message: "slow" } },
      "library.importFromDir": {
        __rpcError: { code: "busy", message: "engine busy" },
      },
    });
    window.__ULTRA_TEST_ENGINE__ = {
      run: { port: 51234, token: "run-token" },
      memory: { port: 51235, token: "mem-token" },
    };
    const bridge = await createBridge();
    expect(await bridge.config.liveConfig()).toEqual({ available: false });
    expect(await bridge.config.models!("zcode")).toEqual({
      models: [],
      unavailable: "catalog failed",
    });
    const body = {
      embed: { where: "local" as const, endpoint: "", model: "" },
      llm: { where: "local" as const, endpoint: "", model: "" },
    };
    expect(await bridge.memory!.connect(body)).toEqual({
      reason: "memory host sent a bad payload",
    });
    expect((await bridge.memory!.facts({ offset: 0, limit: 10, q: "" })) as unknown).toEqual({
      reason: "memory host timed out",
    });
    expect(await bridge.memory!.ask({ text: "why" })).toEqual({
      reason: "memory host timed out",
    });
    expect(await bridge.library!.importFromDir("/notes")).toEqual({
      files: [],
      rejected: [{ name: "/notes", reason: "engine busy" }],
    });
    void rpc;
  });

  it("maps package and workflow transport errors to refusal/reason envelopes", async () => {
    const shell = installShell({
      extra: {
        pick_directory: () => "/pkg",
        pick_file: () => "/tmp/release.ultra",
        pick_save_path: () => "/tmp/out.txt",
      },
    });
    installRpc({
      "package.open": { __rpcError: { code: "busy", message: "engine busy" } },
      "package.root": { __rpcError: { code: "busy", message: "engine busy" } },
      "package.close": { __rpcError: { code: "busy", message: "engine busy" } },
      "package.list": { __rpcError: { code: "busy", message: "engine busy" } },
      "package.read": { __rpcError: { code: "busy", message: "engine busy" } },
      "package.write": { __rpcError: { code: "busy", message: "engine busy" } },
      "package.compile": {
        __rpcError: { code: "busy", message: "engine busy" },
      },
      "workflow.catalog": {
        __rpcError: { code: "busy", message: "engine busy" },
      },
      "workflow.install": {
        __rpcError: { code: "busy", message: "engine busy" },
      },
      "workflow.installLocal": {
        __rpcError: { code: "busy", message: "engine busy" },
      },
      "workflow.installArchive": {
        __rpcError: { code: "busy", message: "engine busy" },
      },
      "workflow.uninstall": {
        __rpcError: { code: "busy", message: "engine busy" },
      },
      "workflow.start": {
        __rpcError: { code: "busy", message: "engine busy" },
      },
      "workflow.gate": { __rpcError: { code: "busy", message: "engine busy" } },
      "workflow.cancel": {
        __rpcError: { code: "busy", message: "engine busy" },
      },
      "workflow.get": { __rpcError: { code: "busy", message: "engine busy" } },
      "workflow.readArtifact": {
        __rpcError: { code: "busy", message: "engine busy" },
      },
      "workflow.exportArtifact": {
        __rpcError: { code: "busy", message: "engine busy" },
      },
    });
    window.__ULTRA_TEST_ENGINE__ = ENGINE;
    const bridge = await createBridge();
    expect(await bridge.package!.open()).toEqual({ refused: "engine busy" });
    expect(await bridge.package!.root()).toEqual({ root: null });
    expect(await bridge.package!.close()).toEqual({ ok: true });
    expect(await bridge.package!.list()).toEqual({ refused: "engine busy" });
    expect(await bridge.package!.read({ path: "workflow.json" })).toEqual({
      path: "workflow.json",
      reason: "engine busy",
    });
    expect(await bridge.package!.write({ path: "workflow.json", text: "x" })).toEqual({
      path: "workflow.json",
      reason: "engine busy",
    });
    expect(await bridge.package!.compile()).toEqual({
      ok: false,
      issues: [{ file: "(package)", field: "(root)", message: "engine busy" }],
    });
    expect(await bridge.workflow!.catalog()).toEqual({
      entries: [],
      installed: [],
      runs: [],
    });
    expect(await bridge.workflow!.install({ id: "a/b", version: "1.0.0" })).toEqual({
      ok: false,
      reason: "engine busy",
    });
    expect(await bridge.workflow!.installLocal()).toEqual({
      ok: false,
      reason: "engine busy",
    });
    expect(await bridge.workflow!.installArchive()).toEqual({
      ok: false,
      reason: "engine busy",
    });
    expect(await bridge.workflow!.uninstall({ id: "a/b", version: "1.0.0" })).toEqual({
      ok: false,
      reason: "engine busy",
    });
    expect(
      await bridge.workflow!.start({
        workflowId: "a/b",
        version: "1.0.0",
        inputs: {},
      }),
    ).toEqual({ ok: false, reason: "engine busy" });
    expect(
      await bridge.workflow!.gate({
        runId: "run-1",
        stepId: "s",
        action: "approve",
        values: {},
      }),
    ).toEqual({ ok: false, reason: "engine busy" });
    expect(await bridge.workflow!.cancel("run-1")).toEqual({
      ok: false,
      reason: "engine busy",
    });
    expect(await bridge.workflow!.get("run-1")).toEqual({
      ok: false,
      reason: "engine busy",
    });
    expect(await bridge.workflow!.readArtifact({ runId: "run-1", name: "a.md" })).toEqual({
      ok: false,
      reason: "engine busy",
    });
    expect(await bridge.workflow!.exportArtifact({ runId: "run-1", name: "a.md" })).toEqual({
      ok: false,
      reason: "engine busy",
    });

    shell.options.extra = {
      pick_directory: () => {
        throw new Error("dialog broke");
      },
      pick_save_path: () => {
        throw new Error("dialog broke");
      },
    };
    expect(await bridge.package!.open()).toEqual({ refused: "dialog broke" });
    expect(await bridge.workflow!.installLocal()).toEqual({
      ok: false,
      reason: "dialog broke",
    });
    expect(await bridge.workflow!.exportArtifact({ runId: "run-1", name: "a.md" })).toEqual({
      ok: false,
      reason: "dialog broke",
    });
    await tick();
  });
});
