import { afterEach, describe, expect, it } from "vitest";
import { Value } from "@sinclair/typebox/value";
import { RendererUiRequest, type RendererUiRequestT } from "@shared/contracts/ui-ipc";
import { startProtocolServer } from "../protocol/server";
import { ProtocolError, type ClientConnection, type EngineContext, type ProtocolServerHandle } from "../protocol/types";
import { createUiModule, RendererUiHost } from "./index";

interface Notice {
  method: string;
  params: unknown;
}

function fakeContext(): { ctx: EngineContext; notices: Notice[] } {
  const notices: Notice[] = [];
  return {
    notices,
    ctx: {
      role: "run",
      dataDir: "/tmp/ui-host-test",
      env: {},
      version: "test",
      notify(method, params) {
        notices.push({ method, params });
      },
      notifyPty() {},
    },
  };
}

function fakeConn(): ClientConnection {
  return {
    id: 1,
    kind: "http",
    sendText() {},
    sendBinary() {},
    close() {},
  };
}

describe("ui host module", () => {
  let srv: ProtocolServerHandle | null = null;

  afterEach(async () => {
    await srv?.shutdown();
    srv = null;
  });

  it("creates the renderer host on start and rejects unsupported window ops", async () => {
    const ui = createUiModule({ dataDir: "/tmp/ui-host-test", env: {} });
    expect(ui.host()).toBeNull();
    const { ctx } = fakeContext();
    await ui.start?.(ctx);
    const host = ui.host();
    expect(host).toBeInstanceOf(RendererUiHost);
    const renderer = host as RendererUiHost;

    await expect(renderer.open({ html: "<p>hi</p>", title: "Hi" })).rejects.toMatchObject({
      code: "host_error",
      message: "harness HTML windows are not available in this build",
    });
    await expect(renderer.update({ id: "ui-1", title: "New" })).rejects.toMatchObject({ code: "host_error" });
    await expect(renderer.wait({ id: "ui-1", timeoutMs: 100 })).rejects.toMatchObject({ code: "host_error" });
    await expect(renderer.screenshot({ id: "ui-1" })).rejects.toMatchObject({
      code: "host_error",
    });
    await expect(renderer.close({ id: "ui-1" })).rejects.toMatchObject({
      code: "host_error",
    });

    await expect(renderer.askUser({ title: "", fields: [] })).rejects.toMatchObject({ code: "bad_request" });
    await expect(renderer.askUser({ title: "Q", fields: [] })).rejects.toMatchObject({ code: "bad_request" });
    await expect(
      renderer.renderUi({
        spec: { version: 1, title: "Broken", root: "missing", elements: {} },
      }),
    ).rejects.toMatchObject({ code: "bad_request" });
    await expect(renderer.waitUi({ surfaceId: "bad id" })).rejects.toMatchObject({
      code: "bad_request",
    });
    await expect(renderer.closeUi({ surfaceId: "bad id" })).rejects.toMatchObject({
      code: "bad_request",
    });

    await expect(
      renderer.openExternal({
        url: "https://example.com/docs",
        reason: "docs",
      }),
    ).resolves.toEqual({ denied: true });
    await expect(renderer.openExternal({ url: "file:///etc/passwd" })).rejects.toMatchObject({
      code: "bad_request",
    });

    await ui.stop?.(ctx);
    expect(ui.host()).toBeNull();
  });

  it("emits ui.request and resolves or rejects matching ui.respond calls", async () => {
    const ui = createUiModule({ dataDir: "/tmp/ui-host-test", env: {} });
    const { ctx, notices } = fakeContext();
    await ui.start?.(ctx);
    const host = ui.host() as RendererUiHost;
    const respond = ui.methods?.["ui.respond"];
    if (respond === undefined) throw new Error("ui.respond method missing");

    const asked = host.askUser({
      title: "Who?",
      fields: [{ id: "name", label: "Name", kind: "text" }],
    });
    expect(notices).toHaveLength(1);
    expect(notices[0]?.method).toBe("ui.request");
    expect(Value.Check(RendererUiRequest, notices[0]?.params)).toBe(true);
    const askRequest = notices[0]?.params as RendererUiRequestT;
    expect(askRequest).toMatchObject({
      kind: "renderer-ui-request",
      reqId: 1,
      op: "ask_user",
    });
    expect(
      respond(
        {
          response: {
            reqId: askRequest.reqId,
            result: { values: { name: "Ada" } },
          },
        },
        ctx,
        fakeConn(),
      ),
    ).toEqual({ ok: true });
    await expect(asked).resolves.toEqual({ values: { name: "Ada" } });

    const waited = host.waitUi({ surfaceId: "ui-1", timeoutMs: 250 });
    const waitRequest = notices.at(-1)?.params as RendererUiRequestT;
    expect(waitRequest).toMatchObject({
      kind: "renderer-ui-request",
      op: "wait_ui",
    });
    await respond(
      {
        response: {
          reqId: waitRequest.reqId,
          error: { code: "closed", message: "dismissed" },
        },
      },
      ctx,
      fakeConn(),
    );
    await expect(waited).rejects.toMatchObject({
      code: "closed",
      message: "dismissed",
    });

    expect(respond({ response: { reqId: 999, result: { ok: true } } }, ctx, fakeConn())).toEqual({ ok: true });

    let thrown: unknown;
    try {
      respond({ response: { reqId: 0 } }, ctx, fakeConn());
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ProtocolError);
    expect(thrown).toMatchObject({ code: "invalid_params" });
  });

  it("caps pending requests and rejects them on stop", async () => {
    const ui = createUiModule({ dataDir: "/tmp/ui-host-test", env: {} });
    const { ctx, notices } = fakeContext();
    await ui.start?.(ctx);
    const host = ui.host() as RendererUiHost;

    const pending: Array<Promise<unknown>> = [];
    for (let i = 0; i < 64; i += 1) {
      const request = host.askUser({
        title: `Question ${i}`,
        fields: [{ id: "answer", label: "Answer", kind: "text" }],
      });
      request.catch(() => undefined);
      pending.push(request);
    }
    await expect(
      host.askUser({
        title: "One too many",
        fields: [{ id: "a", label: "A", kind: "text" }],
      }),
    ).rejects.toMatchObject({ code: "bad_request" });
    expect(notices).toHaveLength(64);

    await ui.stop?.(ctx);
    for (const request of pending) {
      await expect(request).rejects.toMatchObject({ code: "closed" });
    }
    expect(ui.host()).toBeNull();
    expect(host.pendingCount).toBe(0);
  });

  it("streams ui.request over the protocol event socket and responds via RPC", async () => {
    const ui = createUiModule({ dataDir: "/tmp/ui-host-test", env: {} });
    srv = await startProtocolServer({
      role: "run",
      dataDir: "/tmp/ui-host-test",
      token: "a".repeat(64),
      modules: [ui],
    });
    const server = srv;
    const notices: Notice[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/v1/events`);
    await new Promise<void>((resolve, reject) => {
      ws.onerror = () => reject(new Error("websocket error"));
      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            id: 1,
            method: "hello",
            params: { token: server.token, protocol: 1 },
          }),
        );
      };
      ws.onmessage = (event) => {
        if (typeof event.data !== "string") return;
        const parsed = JSON.parse(event.data) as {
          id?: number;
          method?: string;
          params?: unknown;
          result?: unknown;
        };
        if (parsed.id === 1 && parsed.result !== undefined) {
          resolve();
          return;
        }
        if (parsed.method !== undefined) {
          notices.push({ method: parsed.method, params: parsed.params });
        }
      };
    });

    const host = ui.host() as RendererUiHost;
    const answer = host.askUser({
      title: "Pick one",
      fields: [{ id: "choice", label: "Choice", kind: "text" }],
    });
    for (let i = 0; i < 100 && notices.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(notices).toHaveLength(1);
    expect(notices[0]?.method).toBe("ui.request");
    expect(Value.Check(RendererUiRequest, notices[0]?.params)).toBe(true);
    const request = notices[0]?.params as RendererUiRequestT;

    const response = await fetch(`${server.url}/v1/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${server.token}`,
      },
      body: JSON.stringify({
        id: 7,
        method: "ui.respond",
        params: {
          response: {
            reqId: request.reqId,
            result: { values: { choice: "A" } },
          },
        },
      }),
    });
    expect(await response.json()).toEqual({ id: 7, result: { ok: true } });
    await expect(answer).resolves.toEqual({ values: { choice: "A" } });

    const stale = await fetch(`${server.url}/v1/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${server.token}`,
      },
      body: JSON.stringify({
        id: 8,
        method: "ui.respond",
        params: { response: { reqId: 404, result: { ok: true } } },
      }),
    });
    expect(await stale.json()).toEqual({ id: 8, result: { ok: true } });

    const invalid = await fetch(`${server.url}/v1/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${server.token}`,
      },
      body: JSON.stringify({
        id: 9,
        method: "ui.respond",
        params: { response: { reqId: 0 } },
      }),
    });
    expect(await invalid.json()).toMatchObject({
      id: 9,
      error: { code: "invalid_params" },
    });
    ws.close();
  });
});
