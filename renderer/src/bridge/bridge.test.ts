import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBridge, onShellClosing } from "./index";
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

describe("createBridge boot and shell API", () => {
  it("boots flags, appearance, update, window background and API members", async () => {
    const shell = installShell({
      flags: {
        test: true,
        mock: true,
        mockScript: "/tmp/fixture.json",
        live: true,
      },
      dark: true,
    });
    installRpc({});
    window.__ULTRA_TEST_ENGINE__ = {
      run: { port: 51234, token: "run-token" },
      memory: { port: 51235, token: "memory-token" },
    };
    const bridge = await createBridge();
    expect(bridge.flags).toEqual({
      test: true,
      mock: true,
      mockScript: "/tmp/fixture.json",
      live: true,
    });
    expect(bridge.appearance.sync()).toBe(true);
    const commands = shell.calls.map((call) => call.command);
    expect(commands).toContain("shell_flags");
    expect(commands).toContain("appearance_sync");
    expect(commands).not.toContain("engine_info");

    for (const key of [
      "flags",
      "appearance",
      "setWindowBackground",
      "run",
      "pty",
      "state",
      "config",
      "update",
      "project",
      "graph",
      "package",
      "workflow",
      "ui",
      "studio",
      "chat",
      "memory",
    ] as const) {
      expect((bridge as unknown as Record<string, unknown>)[key], `missing ${key}`).toBeDefined();
    }
    expect(typeof bridge.state.flush).toBe("function");

    const seen: boolean[] = [];
    const unsubscribe = bridge.appearance.subscribe((dark) => seen.push(dark));
    shell.emit("shell:appearance", { dark: false });
    expect(bridge.appearance.sync()).toBe(false);
    shell.emit("shell:appearance", true);
    expect(bridge.appearance.sync()).toBe(true);
    expect(seen).toEqual([false, true]);
    unsubscribe();
    shell.emit("shell:appearance", false);
    expect(seen).toEqual([false, true]);
    expect(bridge.appearance.sync()).toBe(false);

    bridge.setWindowBackground("#0d1220");
    bridge.update!.download();
    bridge.update!.install();
    await tick();
    expect(shell.calls.find((call) => call.command === "set_window_background")?.args).toEqual({ hex: "#0d1220" });
    expect(shell.calls.some((call) => call.command === "updater_download")).toBe(true);
    expect(shell.calls.some((call) => call.command === "updater_install")).toBe(true);
  });

  it("falls back to shell engine_info when no test engine global is present", async () => {
    const shell = installShell({
      extra: {
        engine_info: (args) => {
          if (args?.role === "run") return { port: 4100, token: "run-token", protocol: 1, pid: 10 };
          return null;
        },
      },
    });
    const bridge = await createBridge();
    const engineInfoCalls = shell.calls.filter((call) => call.command === "engine_info");
    expect(engineInfoCalls.map((call) => call.args?.role).sort()).toEqual(["memory", "run"]);
    const result = await bridge.memory!.disconnect();
    expect(result).toEqual({ reason: "memory is not available" });
  });

  it("accepts the __ULTRA_SHELL_STUB__ alias", async () => {
    window.__ULTRA_SHELL_STUB__ = {
      invoke: async (command) => {
        if (command === "shell_flags") return { test: false, mock: false, mockScript: null, live: true };
        if (command === "appearance_sync") return false;
        return null;
      },
      listen: () => () => {},
    };
    window.__ULTRA_TEST_ENGINE__ = { run: { port: 51234, token: "run-token" } };
    const bridge = await createBridge();
    expect(bridge.flags).toEqual({
      test: false,
      mock: false,
      mockScript: null,
      live: true,
    });
    expect(bridge.appearance.sync()).toBe(false);
  });

  it("handles the shell closing handshake with beforeunload and a deferred prefs_flush", async () => {
    const shell = installShell();
    await createBridge();
    let beforeUnload = 0;
    let closingHandler = 0;
    const onBeforeUnload = (): void => {
      beforeUnload += 1;
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    const offClosing = onShellClosing(() => {
      closingHandler += 1;
    });
    try {
      shell.emit("shell:closing", {});
      expect(beforeUnload).toBe(1);
      expect(closingHandler).toBe(1);
      expect(shell.calls.some((call) => call.command === "prefs_flush")).toBe(false);
      await tick(10);
      expect(shell.calls.some((call) => call.command === "prefs_flush")).toBe(true);
      expect(shell.calls.some((call) => call.command === "shell_close_ready")).toBe(true);
    } finally {
      offClosing();
      window.removeEventListener("beforeunload", onBeforeUnload);
    }
  });

  it("waits for in-flight graph and Studio writes before flushing prefs and acknowledging close", async () => {
    const shell = installShell({
      prefs: {
        version: 2,
        recentProjects: ["/proj-a"],
        open: { projectPath: "/proj-a", graphFile: "main.graph" },
      },
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const rpc = installRpc({
      "graph.write": async () => {
        await gate;
        return { ok: true };
      },
      "studio.write": async () => {
        await gate;
        return { ok: true };
      },
    });
    window.__ULTRA_TEST_ENGINE__ = { run: { port: 51234, token: "run-token" } };
    const bridge = await createBridge();
    await bridge.state.load();

    bridge.graph!.write!({ version: 2, nodes: [], edges: [] });
    bridge.studio!.write({ version: 1, agents: {} });
    await tick(5);
    expect(rpc.calls.filter((call) => call.method === "graph.write")).toHaveLength(1);
    expect(rpc.calls.filter((call) => call.method === "studio.write")).toHaveLength(1);

    shell.emit("shell:closing", {});
    await tick(10);
    expect(shell.calls.some((call) => call.command === "prefs_flush")).toBe(false);
    expect(shell.calls.some((call) => call.command === "shell_close_ready")).toBe(false);

    release();
    await tick(20);
    const commands = shell.calls.map((call) => call.command);
    const flushAt = commands.lastIndexOf("prefs_flush");
    const readyAt = commands.lastIndexOf("shell_close_ready");
    expect(flushAt).toBeGreaterThanOrEqual(0);
    expect(readyAt).toBeGreaterThan(flushAt);
  });
});
