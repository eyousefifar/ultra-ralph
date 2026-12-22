import type { UiToolServer } from "./tool-server";

interface McpToolResult {
  content?: Array<{ type?: string; text?: string }>;
  isError?: boolean;
}

/** Minimal MCP client shape for tests. It goes through the same JSON-RPC
 *  handler a real harness uses, not the host methods directly. */
async function callTool<T>(server: UiToolServer, name: string, args: unknown): Promise<T> {
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  const result = response?.result as McpToolResult | undefined;
  const text = result?.content?.[0]?.text;
  if (result?.isError) throw new Error(text ?? "tool call failed");
  if (typeof text !== "string") throw new Error("tool call returned no text");
  return JSON.parse(text) as T;
}

export interface FakeHarnessResult {
  windowId: string;
  event: string;
  screenshot: { sha256: string; handle: string };
  closed: boolean;
}

/**
 * Deterministic tool-capable harness for CI: open a window, receive a click,
 * capture a screenshot, close. No vendor CLI and no visible window.
 */
export async function runFakeUiHarness(server: UiToolServer): Promise<FakeHarnessResult> {
  const opened = await callTool<{ id: string }>(server, "ui_open", {
    html: '<!doctype html><button id="approve">Approve</button>',
    title: "Approve the design",
    width: 720,
    height: 480,
  });
  const event = await callTool<{ type: string }>(server, "ui_wait", {
    id: opened.id,
    timeoutMs: 5_000,
  });
  const shot = await callTool<{ artifact: { sha256: string; handle: string } }>(server, "ui_screenshot", {
    id: opened.id,
  });
  await callTool<{ ok: true }>(server, "ui_close", { id: opened.id });
  return {
    windowId: opened.id,
    event: event.type,
    screenshot: shot.artifact,
    closed: true,
  };
}
