import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBridge } from "./index";
import { installRpc, installShell, restoreWebSocket, stubWebSocket, tick } from "./test-harness";

const originalWebSocket = globalThis.WebSocket;

beforeEach(() => {
  stubWebSocket();
});

afterEach(() => {
  restoreWebSocket(originalWebSocket);
  delete window.__ULTRA_TEST_SHELL__;
  delete window.__ULTRA_SHELL_STUB__;
  delete window.__ULTRA_TEST_ENGINE__;
});

describe("workflow.installLocalAt", () => {
  it("routes the package directory directly to workflow.installLocal without a picker", async () => {
    const shell = installShell();
    const rpc = installRpc({
      "workflow.installLocal": { ok: true, item: { id: "me/demo", version: "1.0.0" } },
    });
    window.__ULTRA_TEST_ENGINE__ = { run: { port: 51234, token: "run-token" } };
    const bridge = await createBridge();
    expect(await bridge.workflow!.installLocalAt(" /tmp/pkg ")).toMatchObject({
      ok: true,
      item: { id: "me/demo", version: "1.0.0" },
    });
    expect(rpc.calls.at(-1)).toMatchObject({
      method: "workflow.installLocal",
      params: { dir: "/tmp/pkg" },
    });
    expect(shell.calls.filter((call) => call.command === "pick_directory")).toHaveLength(0);
  });

  it("refuses empty directories locally and maps RPC failures to reasons", async () => {
    installShell();
    const rpc = installRpc({
      "workflow.installLocal": { __rpcError: { code: "busy", message: "engine busy" } },
    });
    window.__ULTRA_TEST_ENGINE__ = { run: { port: 51234, token: "run-token" } };
    const bridge = await createBridge();
    expect(await bridge.workflow!.installLocalAt("   ")).toMatchObject({
      ok: false,
      reason: "workflow folder is required",
    });
    expect(rpc.calls).toHaveLength(0);
    expect(await bridge.workflow!.installLocalAt("/tmp/pkg")).toEqual({
      ok: false,
      reason: "engine busy",
    });
    await tick();
  });
});
