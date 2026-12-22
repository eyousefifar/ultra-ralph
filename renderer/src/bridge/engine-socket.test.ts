import { afterEach, describe, expect, it } from "vitest";
import { EngineClient } from "./engine-client";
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

function client(reconnect = false): EngineClient {
  return new EngineClient({
    run: { port: 5000, token: "run-token" },
    webSocketImpl: fakeWebSocket(),
    reconnect,
    fetchImpl: null as unknown as typeof fetch,
  });
}

function auth(socket: FakeSocket): Array<Record<string, unknown>> {
  socket.open();
  const hello = socket.jsonSent()[0]!;
  socket.receive(JSON.stringify({ id: hello.id, result: { ok: true, protocol: 1 } }));
  return [hello];
}

async function settle(ms = 0): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(() => {
  FakeSocket.instances = [];
});

describe("events socket sequencing and lifecycle", () => {
  it("drops duplicate or older event seq and keeps the high-water mark", () => {
    const engine = client();
    const events: unknown[] = [];
    engine.subscribe("run.event", (params) => events.push(params));
    engine.start();
    const ws = FakeSocket.instances.find((item) => item.url.endsWith("/v1/events"))!;
    auth(ws);
    ws.receive(JSON.stringify({ seq: 2, method: "run.event", params: { n: 2 } }));
    ws.receive(JSON.stringify({ seq: 2, method: "run.event", params: { n: 2 } }));
    ws.receive(JSON.stringify({ seq: 1, method: "run.event", params: { n: 1 } }));
    ws.receive(JSON.stringify({ seq: 3, method: "run.event", params: { n: 3 } }));
    expect(events).toEqual([{ n: 2 }, { n: 3 }]);
    engine.dispose();
  });

  it("clears sockets and reconnect timers on stop/dispose", async () => {
    const engine = client(true);
    engine.start();
    const events = FakeSocket.instances.find((item) => item.url.endsWith("/v1/events"))!;
    const pty = FakeSocket.instances.find((item) => item.url.endsWith("/v1/pty"))!;
    auth(events);
    auth(pty);
    events.serverClose();
    engine.stop();
    engine.dispose();
    const count = FakeSocket.instances.length;
    await settle(320);
    expect(FakeSocket.instances).toHaveLength(count);
    expect(engine.engineInfo("run")).toBeNull();
    expect(pty.readyState).toBe(3);
  });

  it("does not spin reconnect timers in jsdom before a first successful auth", async () => {
    const engine = client(true);
    engine.start();
    const events = FakeSocket.instances.find((item) => item.url.endsWith("/v1/events"))!;
    events.serverClose();
    await settle(320);
    expect(FakeSocket.instances.filter((item) => item.url.endsWith("/v1/events"))).toHaveLength(1);
    engine.dispose();
  });
});

describe("pty socket framing and write queue", () => {
  it("maps streams, preserves attach-before-replay order, strips streamId and bounds pre-attach writes", () => {
    const engine = client();
    const order: string[] = [];
    const attached: unknown[] = [];
    const data: Array<{ sessionId: string; seq: number; chunk: number[] }> = [];
    engine.subscribe("pty.attached", (notice) => {
      order.push("attached");
      attached.push(notice);
    });
    engine.subscribe("pty.data", (notice) => {
      order.push("data");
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
    engine.start();
    const ws = FakeSocket.instances.find((item) => item.url.endsWith("/v1/pty"))!;
    auth(ws);

    engine.ptyAttach("pty-1");
    engine.ptyWrite("pty-1", new Uint8Array(40_000).fill(1));
    engine.ptyWrite("pty-1", new Uint8Array(40_000).fill(2));
    expect(ws.binarySent()).toHaveLength(0);

    ws.receive(
      JSON.stringify({
        method: "pty.attached",
        params: {
          kind: "pty-attached",
          sessionId: "pty-1",
          token: "tok-12345678",
          cols: 80,
          rows: 24,
          streamId: 9,
        },
      }),
    );
    ws.receive(encodePtyDataFrame(1, 9, new Uint8Array([65, 66])).buffer as ArrayBuffer);
    expect(order).toEqual(["attached", "data"]);
    expect(attached).toHaveLength(1);
    expect(attached[0]).toEqual({
      kind: "pty-attached",
      sessionId: "pty-1",
      token: "tok-12345678",
      cols: 80,
      rows: 24,
    });
    expect(attached[0]).not.toHaveProperty("streamId");
    expect(data).toEqual([{ sessionId: "pty-1", seq: 1, chunk: [65, 66] }]);

    const queuedFrames = ws.binarySent().map(decodePtyWriteFrame);
    expect(queuedFrames.every((frame) => frame !== null && frame.streamId === 9)).toBe(true);
    expect(queuedFrames.reduce((sum, frame) => sum + (frame?.bytes.byteLength ?? 0), 0)).toBe(65_536);
    expect(queuedFrames.every((frame) => (frame?.bytes.byteLength ?? 0) <= 65_536)).toBe(true);

    const attach = ws.jsonSent().find((item) => item.method === "pty.attach")!;
    ws.receive(
      JSON.stringify({
        id: attach.id,
        result: { token: "tok-12345678", cols: 80, rows: 24, streamId: 9 },
      }),
    );
    expect(attached).toHaveLength(1);
    engine.dispose();
  });

  it("splits attached writes into <=64 KB binary frames without base64", () => {
    const engine = client();
    engine.start();
    const ws = FakeSocket.instances.find((item) => item.url.endsWith("/v1/pty"))!;
    auth(ws);
    engine.ptyAttach("pty-1");
    ws.receive(
      JSON.stringify({
        method: "pty.attached",
        params: {
          kind: "pty-attached",
          sessionId: "pty-1",
          token: "tok-12345678",
          cols: 80,
          rows: 24,
          streamId: 4,
        },
      }),
    );
    ws.sent.length = 0;
    engine.ptyWrite("pty-1", new Uint8Array(140_000).fill(7));
    const frames = ws.binarySent().map(decodePtyWriteFrame);
    expect(frames.map((frame) => frame?.bytes.byteLength)).toEqual([65_536, 65_536, 8_928]);
    expect(frames.every((frame) => frame?.streamId === 4)).toBe(true);
    expect(ws.sent.some((item) => typeof item === "string" && item.includes("base64"))).toBe(false);
    engine.dispose();
  });

  it("rejects malformed binary frames and stale detach tokens without dropping the live stream", () => {
    const engine = client();
    const attached: unknown[] = [];
    const data: Array<{ seq: number; chunk: number[] }> = [];
    engine.subscribe("pty.attached", (notice) => attached.push(notice));
    engine.subscribe("pty.data", (notice) => {
      const item = notice as { seq: number; chunk: Uint8Array };
      data.push({ seq: item.seq, chunk: Array.from(item.chunk) });
    });
    engine.start();
    const ws = FakeSocket.instances.find((item) => item.url.endsWith("/v1/pty"))!;
    auth(ws);
    engine.ptyAttach("pty-1");
    ws.receive(
      JSON.stringify({
        method: "pty.attached",
        params: {
          kind: "pty-attached",
          sessionId: "pty-1",
          token: "tok-12345678",
          cols: 80,
          rows: 24,
          streamId: 2,
        },
      }),
    );
    ws.receive(new Uint8Array([1, 2]).buffer as ArrayBuffer);
    ws.receive(new Uint8Array(6 + 262_145).buffer as ArrayBuffer);
    ws.receive(encodePtyDataFrame(0, 2, new Uint8Array([1])).buffer as ArrayBuffer);
    ws.receive(encodePtyDataFrame(2, 2, new Uint8Array([67])).buffer as ArrayBuffer);
    expect(data).toEqual([{ seq: 2, chunk: [67] }]);

    engine.ptyDetach("pty-1", "stale-token");
    ws.receive(encodePtyDataFrame(3, 2, new Uint8Array([68])).buffer as ArrayBuffer);
    expect(data).toHaveLength(2);
    engine.ptyDetach("pty-1", "tok-12345678");
    ws.receive(encodePtyDataFrame(4, 2, new Uint8Array([69])).buffer as ArrayBuffer);
    expect(data).toHaveLength(2);
    expect(attached).toHaveLength(1);
    engine.dispose();
  });
});
