import { afterEach, describe, expect, it } from "vitest";
import { BridgeError, EngineClient } from "./engine-client";
import { decodePtyWriteFrame, encodePtyDataFrame } from "./pty-binary";

class FakeSocket {
  static instances: FakeSocket[] = [];
  readonly url: string;
  binaryType = "blob";
  readyState = 0;
  sent: unknown[] = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  private closed = false;

  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  send(data: unknown): void {
    this.sent.push(data);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({});
  }

  serverClose(): void {
    this.readyState = 3;
    this.closed = true;
    this.onclose?.({});
  }

  receive(data: string | ArrayBuffer): void {
    this.onmessage?.({ data });
  }

  jsonSent(): Array<Record<string, unknown>> {
    return this.sent
      .filter((item): item is string => typeof item === "string")
      .map((item) => JSON.parse(item) as Record<string, unknown>);
  }

  binarySent(): Uint8Array[] {
    return this.sent
      .filter((item) => item instanceof ArrayBuffer || item instanceof Uint8Array)
      .map((item) => (item instanceof Uint8Array ? item : new Uint8Array(item as ArrayBuffer)));
  }
}

function fakeWebSocket(): typeof WebSocket {
  return FakeSocket as unknown as typeof WebSocket;
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  FakeSocket.instances = [];
});

describe("EngineClient RPC", () => {
  it("posts the JSON envelope with bearer auth and returns result", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify({ id: 1, result: { answer: 42 } }), {
        status: 200,
      });
    }) as unknown as typeof fetch;
    const client = new EngineClient({
      run: { port: 4321, token: "secret-token" },
      fetchImpl,
      webSocketImpl: null,
    });
    const result = await client.rpc<{ answer: number }>("run", "demo.method", {
      a: 1,
    });
    expect(result).toEqual({ answer: 42 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("http://127.0.0.1:4321/v1/rpc");
    expect(calls[0]!.url).not.toContain("secret-token");
    const headers = calls[0]!.init?.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer secret-token");
    expect(headers["content-type"]).toBe("application/json");
    const body = JSON.parse(String(calls[0]!.init?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ method: "demo.method", params: { a: 1 } });
    expect(typeof body.id).toBe("number");
  });

  it("surfaces engine errors as typed BridgeError values", async () => {
    const fetchImpl = (async () => {
      return new Response(
        JSON.stringify({
          id: 1,
          error: { code: "invalid_params", message: "bad params" },
        }),
        {
          status: 200,
        },
      );
    }) as unknown as typeof fetch;
    const client = new EngineClient({
      run: { port: 1, token: "t" },
      fetchImpl,
      webSocketImpl: null,
    });
    await expect(client.rpc("run", "bad")).rejects.toMatchObject({
      name: "BridgeError",
      code: "invalid_params",
      message: "bad params",
    });
    await expect(client.rpc("memory", "bad")).rejects.toMatchObject({
      code: "engine_unavailable",
    });
  });

  it("times out a hung request with BridgeError timeout", async () => {
    const fetchImpl = ((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    }) as unknown as typeof fetch;
    const client = new EngineClient({
      run: { port: 1, token: "t" },
      fetchImpl,
      webSocketImpl: null,
      defaultTimeoutMs: 5_000,
    });
    await expect(client.rpc("run", "slow", {}, { timeoutMs: 15 })).rejects.toBeInstanceOf(BridgeError);
    await expect(client.rpc("run", "slow2", {}, { timeoutMs: 15 })).rejects.toMatchObject({ code: "timeout" });
  });
});

describe("EngineClient WebSockets", () => {
  it("authenticates events with hello, emits notices, and replays lastEventSeq", async () => {
    const client = new EngineClient({
      run: { port: 5000, token: "run-token" },
      webSocketImpl: fakeWebSocket(),
      reconnect: false,
      fetchImpl: null as unknown as typeof fetch,
    });
    const events: unknown[] = [];
    const lost = { count: 0 };
    client.subscribe("run.event", (params) => events.push(params));
    client.onConnectionLost(() => {
      lost.count += 1;
    });
    client.start();
    const ws = FakeSocket.instances.find((item) => item.url.endsWith("/v1/events"))!;
    expect(ws.url).toBe("ws://127.0.0.1:5000/v1/events");
    expect(ws.url).not.toContain("run-token");
    ws.open();
    const hello = ws.jsonSent()[0]!;
    expect(hello.method).toBe("hello");
    expect(hello.params).toMatchObject({
      token: "run-token",
      protocol: 1,
      client: "renderer",
    });
    ws.receive(JSON.stringify({ id: hello.id, result: { ok: true, protocol: 1 } }));
    ws.receive(
      JSON.stringify({
        seq: 1,
        method: "run.event",
        params: { type: "run-started", seq: 1, runId: "r" },
      }),
    );
    expect(events).toHaveLength(1);
    ws.serverClose();
    expect(lost.count).toBe(1);

    FakeSocket.instances = [];
    const client2 = new EngineClient({
      run: { port: 5000, token: "run-token" },
      webSocketImpl: fakeWebSocket(),
      fetchImpl: null as unknown as typeof fetch,
    });
    client2.start();
    const socketA = FakeSocket.instances.find((item) => item.url.endsWith("/v1/events"))!;
    socketA.open();
    const helloA = socketA.jsonSent()[0]!;
    socketA.receive(JSON.stringify({ id: helloA.id, result: { ok: true, protocol: 1 } }));
    socketA.receive(JSON.stringify({ seq: 7, method: "run.event", params: { x: 1 } }));
    socketA.serverClose();
    await new Promise((resolve) => setTimeout(resolve, 280));
    const socketB = FakeSocket.instances.filter((item) => item.url.endsWith("/v1/events")).at(-1)!;
    expect(socketB).not.toBe(socketA);
    socketB.open();
    expect(socketB.jsonSent()[0]!.params).toMatchObject({ lastEventSeq: 7 });
    client2.stop();
  });

  it("handles pty attach, binary frames, queued writes, reconnect and detach", async () => {
    const client = new EngineClient({
      run: { port: 5000, token: "run-token" },
      webSocketImpl: fakeWebSocket(),
      reconnect: false,
      fetchImpl: null as unknown as typeof fetch,
    });
    const attached: unknown[] = [];
    const data: Array<{ sessionId: string; seq: number; chunk: number[] }> = [];
    const sessions: unknown[] = [];
    client.subscribe("pty.attached", (notice) => attached.push(notice));
    client.subscribe("pty.data", (notice) => {
      const item = notice as {
        sessionId: string;
        seq: number;
        chunk: Uint8Array;
      };
      data.push({
        sessionId: item.sessionId,
        seq: item.seq,
        chunk: Array.from(item.chunk),
      });
    });
    client.subscribe("pty.session", (notice) => sessions.push(notice));
    client.start();
    const ws = FakeSocket.instances.find((item) => item.url.endsWith("/v1/pty"))!;
    expect(ws.url).toBe("ws://127.0.0.1:5000/v1/pty");
    ws.open();
    const hello = ws.jsonSent()[0]!;
    ws.receive(JSON.stringify({ id: hello.id, result: { ok: true, protocol: 1 } }));

    client.ptyAttach("pty-1");
    const attach = ws.jsonSent().find((item) => item.method === "pty.attach")!;
    expect(attach.params).toEqual({ sessionId: "pty-1" });
    client.ptyWrite("pty-1", new Uint8Array([1, 2]));
    expect(ws.binarySent()).toHaveLength(0);

    ws.receive(
      JSON.stringify({
        method: "pty.attached",
        params: {
          kind: "pty-attached",
          sessionId: "pty-1",
          token: "0123456789abcdef",
          cols: 80,
          rows: 24,
          streamId: 7,
        },
      }),
    );
    expect(attached).toEqual([
      {
        kind: "pty-attached",
        sessionId: "pty-1",
        token: "0123456789abcdef",
        cols: 80,
        rows: 24,
      },
    ]);
    const writeFrame = decodePtyWriteFrame(ws.binarySent()[0]!);
    expect(writeFrame).toEqual({ streamId: 7, bytes: new Uint8Array([1, 2]) });

    ws.receive(
      JSON.stringify({
        id: attach.id,
        result: { token: "0123456789abcdef", cols: 80, rows: 24, streamId: 7 },
      }),
    );
    expect(attached).toHaveLength(1);

    const frame = encodePtyDataFrame(3, 7, new Uint8Array([104, 105]));
    ws.receive(frame.buffer as ArrayBuffer);
    expect(data).toEqual([{ sessionId: "pty-1", seq: 3, chunk: [104, 105] }]);

    ws.receive(
      JSON.stringify({
        method: "pty.session",
        params: {
          kind: "pty-session",
          runId: "run-1",
          sessionId: "pty-1",
          nodeId: "node-a",
          agent: "zcode",
          state: "running",
        },
      }),
    );
    expect(sessions).toHaveLength(1);

    client.ptyResize("pty-1", 100, 30);
    client.ptyAck("pty-1", 1024);
    client.ptyKill("pty-1");
    const json = ws.jsonSent();
    expect(json.at(-3)).toMatchObject({
      method: "pty.resize",
      params: { sessionId: "pty-1", cols: 100, rows: 30 },
    });
    expect(json.at(-2)).toMatchObject({
      method: "pty.ack",
      params: { sessionId: "pty-1", bytes: 1024 },
    });
    expect(json.at(-1)).toMatchObject({
      method: "pty.kill",
      params: { sessionId: "pty-1" },
    });

    ws.serverClose();
    expect(data).toHaveLength(1);
    client.start();
    const ws2 = FakeSocket.instances.at(-1)!;
    expect(ws2).not.toBe(ws);
    ws2.open();
    const hello2 = ws2.jsonSent()[0]!;
    ws2.receive(JSON.stringify({ id: hello2.id, result: { ok: true, protocol: 1 } }));
    expect(
      ws2
        .jsonSent()
        .some((item) => item.method === "pty.attach" && (item.params as { sessionId: string }).sessionId === "pty-1"),
    ).toBe(true);
    ws2.receive(
      JSON.stringify({
        method: "pty.attached",
        params: {
          kind: "pty-attached",
          sessionId: "pty-1",
          token: "fedcba9876543210",
          cols: 80,
          rows: 24,
          streamId: 2,
        },
      }),
    );
    ws2.receive(encodePtyDataFrame(4, 2, new Uint8Array([65])).buffer as ArrayBuffer);
    expect(data).toEqual([
      { sessionId: "pty-1", seq: 3, chunk: [104, 105] },
      { sessionId: "pty-1", seq: 4, chunk: [65] },
    ]);

    client.ptyDetach("pty-1", "stale-token");
    ws2.receive(encodePtyDataFrame(5, 2, new Uint8Array([66])).buffer as ArrayBuffer);
    expect(data).toHaveLength(3);
    client.ptyDetach("pty-1", "fedcba9876543210");
    ws2.receive(encodePtyDataFrame(6, 2, new Uint8Array([67])).buffer as ArrayBuffer);
    expect(data).toHaveLength(3);
    await settle();
    client.dispose();
  });
});
