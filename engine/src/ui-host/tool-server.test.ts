import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { FakeUiHost } from "./fake-host";
import { runFakeUiHarness } from "./fake-harness";
import { UiToolServer, serveStdio } from "./tool-server";

function textOf(response: { result?: unknown } | null): string {
  const result = response?.result as { content?: Array<{ text?: string }> } | undefined;
  const text = result?.content?.[0]?.text;
  if (typeof text !== "string") throw new Error("response has no text content");
  return text;
}

async function call(server: UiToolServer, name: string, args: unknown) {
  return server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
}

describe("ui tool server", () => {
  it("initializes and lists the ui tools", async () => {
    const server = new UiToolServer(new FakeUiHost());
    const init = await server.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
    });
    expect(init?.result).toMatchObject({ serverInfo: { name: "ultra-ui" } });

    const listed = await server.handle({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    });
    const tools = (listed?.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((tool) => tool.name)).toEqual([
      "ui_open",
      "ui_update",
      "ui_wait",
      "ui_screenshot",
      "ui_close",
      "ask_user",
      "ui_render",
      "ui_wait_surface",
      "ui_close_surface",
      "open_external",
    ]);
  });

  it("opens, updates, waits, screenshots, and closes a window", async () => {
    const host = new FakeUiHost({ now: () => 42 });
    const server = new UiToolServer(host);

    const opened = await call(server, "ui_open", {
      html: '<button id="approve">Approve</button>',
      title: "Review the design",
    });
    expect(JSON.parse(textOf(opened))).toEqual({ id: "ui-1" });
    expect(host.htmlOf("ui-1")).toContain("Approve");

    const updated = await call(server, "ui_update", {
      id: "ui-1",
      html: '<button id="approve">Approve v2</button>',
    });
    expect(JSON.parse(textOf(updated))).toEqual({ ok: true });
    expect(host.htmlOf("ui-1")).toContain("Approve v2");

    const waited = await call(server, "ui_wait", {
      id: "ui-1",
      timeoutMs: 1000,
    });
    expect(JSON.parse(textOf(waited))).toMatchObject({
      type: "click",
      windowId: "ui-1",
      selector: "#approve",
      at: 42,
    });

    const shot = await call(server, "ui_screenshot", { id: "ui-1" });
    const artifact = JSON.parse(textOf(shot)) as {
      windowId: string;
      artifact: { sha256: string; handle: string };
    };
    expect(artifact.windowId).toBe("ui-1");
    expect(artifact.artifact.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(artifact.artifact.handle).toBe("artifact://ui-1/screenshot.png");

    const closed = await call(server, "ui_close", { id: "ui-1" });
    expect(JSON.parse(textOf(closed))).toEqual({ ok: true });
    expect(host.windowIds).toEqual([]);

    const missing = await call(server, "ui_wait", { id: "ui-1" });
    expect((missing?.result as { isError?: boolean }).isError).toBe(true);
  });

  it("asks structured questions and renders declarative surfaces", async () => {
    const host = new FakeUiHost();
    const server = new UiToolServer(host);
    const asked = await call(server, "ask_user", {
      title: "A few details",
      fields: [
        { id: "audience", label: "Audience", kind: "text", required: true },
        {
          id: "tone",
          label: "Tone",
          kind: "select",
          options: [{ value: "warm", label: "Warm" }],
        },
      ],
    });
    expect(JSON.parse(textOf(asked))).toEqual({
      values: { audience: "audience-value", tone: "warm" },
    });

    const rendered = await call(server, "ui_render", {
      spec: {
        version: 1,
        title: "Review",
        root: "card",
        elements: { card: { type: "Card", props: { title: "Review" } } },
      },
    });
    const surface = JSON.parse(textOf(rendered)) as {
      surfaceId: string;
      revision: number;
    };
    expect(surface).toEqual({ surfaceId: "ui-1", revision: 1 });
    const waited = await call(server, "ui_wait_surface", {
      surfaceId: surface.surfaceId,
      timeoutMs: 1000,
    });
    expect(JSON.parse(textOf(waited))).toMatchObject({
      type: "action",
      action: "approve",
    });
    const closed = await call(server, "ui_close_surface", {
      surfaceId: surface.surfaceId,
    });
    expect(JSON.parse(textOf(closed))).toEqual({ ok: true });

    const bad = await call(server, "ui_render", {
      spec: { version: 1, title: "Broken", root: "missing", elements: {} },
    });
    expect((bad?.result as { isError?: boolean }).isError).toBe(true);
  });

  it("only lets open_external open http(s) URLs through the host", async () => {
    const host = new FakeUiHost();
    const server = new UiToolServer(host);
    const good = await call(server, "open_external", {
      url: "https://example.com/docs",
      reason: "read docs",
    });
    expect(JSON.parse(textOf(good))).toEqual({ ok: true });
    const bad = await call(server, "open_external", {
      url: "file:///etc/passwd",
    });
    expect((bad?.result as { isError?: boolean }).isError).toBe(true);
    const notUrl = await call(server, "open_external", { url: "not a url" });
    expect((notUrl?.result as { isError?: boolean }).isError).toBe(true);
  });

  it("completes the fake harness round-trip", async () => {
    const server = new UiToolServer(new FakeUiHost());
    const result = await runFakeUiHarness(server);
    expect(result.windowId).toBe("ui-1");
    expect(result.event).toBe("click");
    expect(result.screenshot.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.screenshot.handle).toBe("artifact://ui-1/screenshot.png");
    expect(result.closed).toBe(true);
  });

  it("refuses malformed arguments and the window cap as tool errors, not crashes", async () => {
    const host = new FakeUiHost({ maxWindows: 1 });
    const server = new UiToolServer(host);

    const invalid = await call(server, "ui_open", { html: "", title: "" });
    expect((invalid?.result as { isError?: boolean }).isError).toBe(true);

    const first = await call(server, "ui_open", {
      html: "<p>one</p>",
      title: "One",
    });
    expect(JSON.parse(textOf(first))).toEqual({ id: "ui-1" });
    const second = await call(server, "ui_open", {
      html: "<p>two</p>",
      title: "Two",
    });
    expect((second?.result as { isError?: boolean }).isError).toBe(true);
    expect(textOf(second)).toContain("window_cap");
  });
});

describe("ui tool stdio framing", () => {
  it("answers newline-delimited JSON-RPC in order", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let raw = "";
    output.setEncoding("utf8");
    output.on("data", (chunk: string) => {
      raw += chunk;
    });
    const done = serveStdio(new FakeUiHost(), input, output);

    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
    input.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "ui_open",
          arguments: { html: "<p>hi</p>", title: "Hi" },
        },
      })}\n`,
    );
    input.end();
    await done;

    const lines = raw
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { id: number; result?: unknown });
    expect(lines.map((line) => line.id)).toEqual([1, 2, 3]);
    expect(JSON.parse(textOf(lines[2] as { result?: unknown }))).toEqual({
      id: "ui-1",
    });
  });
});
