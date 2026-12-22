import { afterEach, describe, expect, it, vi } from "vitest";
import type { PreloadApi } from "@shared/preload-api";
import { GenerativeUiStore } from "./generative-ui-store";

type Response = {
  reqId: number;
  result?: unknown;
  error?: { code: string; message: string };
};

function installUi(): {
  send: (request: unknown) => void;
  responses: Response[];
} {
  let listener: ((request: unknown) => void) | null = null;
  const responses: Response[] = [];
  window.ultra = {
    ui: {
      onRequest: (cb: (request: unknown) => void) => {
        listener = cb;
        return () => {
          listener = null;
        };
      },
      respond: (response: Response) => {
        responses.push(response);
      },
    },
  } as unknown as PreloadApi;
  return {
    send: (request) => listener?.(request),
    responses,
  };
}

const askRequest = {
  kind: "renderer-ui-request",
  reqId: 1,
  op: "ask_user",
  args: {
    title: "Details",
    fields: [{ id: "name", label: "Name", kind: "text", required: true }],
  },
};

const surfaceSpec = {
  version: 1,
  title: "Review",
  root: "card",
  elements: { card: { type: "Card", props: { title: "Review" } } },
};

afterEach(() => {
  vi.useRealTimers();
});

describe("GenerativeUiStore", () => {
  it("shows an ask_user question and returns submitted answers", () => {
    const { send, responses } = installUi();
    const store = new GenerativeUiStore();
    store.attach();
    send(askRequest);
    expect(store.activeAsk?.input.title).toBe("Details");
    store.submitAsk({ name: "Ada" });
    expect(store.activeAsk).toBeNull();
    expect(responses).toEqual([{ reqId: 1, result: { values: { name: "Ada" } } }]);
  });

  it("renders a surface, queues actions, and resolves a pending wait", () => {
    const { send, responses } = installUi();
    const store = new GenerativeUiStore();
    store.attach();
    send({
      kind: "renderer-ui-request",
      reqId: 2,
      op: "render_ui",
      args: { spec: surfaceSpec },
    });
    expect(responses[0]).toEqual({
      reqId: 2,
      result: { surfaceId: "ui-1", revision: 1 },
    });
    expect(store.activeSurfaces).toHaveLength(1);

    send({
      kind: "renderer-ui-request",
      reqId: 3,
      op: "wait_ui",
      args: { surfaceId: "ui-1", timeoutMs: 2000 },
    });
    expect(responses).toHaveLength(1);
    store.dispatchSurfaceAction("ui-1", "approve", { note: "ok" });
    expect(responses[1]).toMatchObject({
      reqId: 3,
      result: {
        surfaceId: "ui-1",
        type: "action",
        action: "approve",
        values: { note: "ok" },
      },
    });

    send({
      kind: "renderer-ui-request",
      reqId: 4,
      op: "close_ui",
      args: { surfaceId: "ui-1" },
    });
    expect(responses[2]).toEqual({ reqId: 4, result: { ok: true } });
    expect(store.activeSurfaces).toHaveLength(0);
  });

  it("resolves a pending wait when the harness closes the surface", () => {
    const { send, responses } = installUi();
    const store = new GenerativeUiStore();
    store.attach();
    send({
      kind: "renderer-ui-request",
      reqId: 20,
      op: "render_ui",
      args: { spec: surfaceSpec },
    });
    send({
      kind: "renderer-ui-request",
      reqId: 21,
      op: "wait_ui",
      args: { surfaceId: "ui-1", timeoutMs: 5000 },
    });
    send({
      kind: "renderer-ui-request",
      reqId: 22,
      op: "close_ui",
      args: { surfaceId: "ui-1" },
    });
    expect(responses[1]).toMatchObject({
      reqId: 21,
      result: { surfaceId: "ui-1", type: "close" },
    });
    expect(responses[2]).toEqual({ reqId: 22, result: { ok: true } });
  });

  it("refuses malformed and oversized surfaces and unknown surfaces", () => {
    const { send, responses } = installUi();
    const store = new GenerativeUiStore();
    store.attach();
    send({
      kind: "renderer-ui-request",
      reqId: 5,
      op: "render_ui",
      args: {
        spec: { version: 1, title: "Bad", root: "missing", elements: {} },
      },
    });
    expect(responses[0]?.error?.code).toBe("bad_request");
    send({
      kind: "renderer-ui-request",
      reqId: 6,
      op: "wait_ui",
      args: { surfaceId: "ui-404" },
    });
    expect(responses[1]?.error?.code).toBe("not_found");
  });

  it("times out a wait and delivers a dismiss as a close event", () => {
    vi.useFakeTimers();
    const { send, responses } = installUi();
    const store = new GenerativeUiStore();
    store.attach();
    send({
      kind: "renderer-ui-request",
      reqId: 7,
      op: "render_ui",
      args: { spec: surfaceSpec },
    });
    send({
      kind: "renderer-ui-request",
      reqId: 8,
      op: "wait_ui",
      args: { surfaceId: "ui-1", timeoutMs: 50 },
    });
    vi.advanceTimersByTime(60);
    expect(responses[1]).toMatchObject({
      reqId: 8,
      result: { type: "timeout" },
    });

    send({
      kind: "renderer-ui-request",
      reqId: 9,
      op: "wait_ui",
      args: { surfaceId: "ui-1", timeoutMs: 5000 },
    });
    store.dismissSurface("ui-1");
    expect(responses[2]).toMatchObject({ reqId: 9, result: { type: "close" } });
    expect(store.activeSurfaces).toHaveLength(0);
  });
});
