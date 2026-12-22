import { describe, expect, it } from "bun:test";
import { Value } from "@sinclair/typebox/value";
import { PtySessionNotice } from "@shared/contracts/pty";
import type { ClientConnection, EngineContext } from "../protocol/types";
import { ProtocolError } from "../protocol/types";
import { startProtocolServer } from "../protocol/server";
import { createPtyModule } from "./index";
import type { PtyDriver, PtyHandle } from "./terminal-adapter";

function fakeDriver() {
  const writes: Array<string | Uint8Array> = [];
  const resizes: Array<{ cols: number; rows: number }> = [];
  let data: ((bytes: Uint8Array) => void) | null = null;
  let exit: ((code: number) => void) | null = null;
  const driver: PtyDriver = {
    spawn: (): PtyHandle => ({
      pid: 1001,
      write(chunk) {
        writes.push(chunk);
      },
      resize(cols, rows) {
        resizes.push({ cols, rows });
      },
      kill() {},
      onData(cb) {
        data = cb;
        return () => {};
      },
      onExit(cb) {
        exit = cb;
        return () => {};
      },
    }),
  };
  return {
    driver,
    writes,
    resizes,
    emitData(bytes: Uint8Array) {
      data?.(bytes);
    },
    emitExit(code: number) {
      exit?.(code);
    },
  };
}

function fakeConn(id: number, kind: ClientConnection["kind"] = "pty") {
  const text: unknown[] = [];
  const binary: Uint8Array[] = [];
  const conn: ClientConnection = {
    id,
    kind,
    sendText(payload) {
      text.push(payload);
    },
    sendBinary(bytes) {
      binary.push(bytes);
    },
    close() {},
  };
  return { conn, text, binary };
}

function fakeCtx(): EngineContext & {
  ptyNotices: Array<{ method: string; params: unknown }>;
} {
  const ptyNotices: Array<{ method: string; params: unknown }> = [];
  return {
    role: "run",
    dataDir: "/tmp",
    env: {},
    version: "0.2.0",
    notify() {},
    notifyPty(method, params) {
      ptyNotices.push({ method, params });
    },
    ptyNotices,
  };
}

function parseFrame(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    seq: view.getUint32(0, false),
    streamId: view.getUint16(4, false),
    payload: bytes.subarray(6),
  };
}

describe("pty module", () => {
  it("sends targeted pty.attached before ring replay and frames binary chunks", async () => {
    const fake = fakeDriver();
    const mod = createPtyModule({ driver: fake.driver });
    const ctx = fakeCtx();
    await mod.start?.(ctx);
    const handle = mod.registry().spawn({
      runId: "run-test",
      nodeId: "node-a",
      agent: "zcode",
      command: "fake",
      args: [],
      cwd: "/tmp",
      env: {},
    });
    expect(ctx.ptyNotices).toHaveLength(1);
    expect(Value.Check(PtySessionNotice, ctx.ptyNotices[0]!.params)).toBe(true);

    fake.emitData(new TextEncoder().encode("early\n"));
    await new Promise((r) => setTimeout(r, 40));
    const owner = fakeConn(7);
    const result = mod.methods!["pty.attach"]!({ sessionId: handle.id }, ctx, owner.conn) as {
      token: string;
      cols: number;
      rows: number;
      streamId: number;
    };
    expect(result.cols).toBe(120);
    expect(result.rows).toBe(32);
    expect(result.streamId).toBe(1);
    expect(owner.text).toHaveLength(1);
    expect(owner.text[0]).toEqual({
      method: "pty.attached",
      params: {
        kind: "pty-attached",
        sessionId: handle.id,
        token: result.token,
        cols: 120,
        rows: 32,
        streamId: 1,
      },
    });
    expect(owner.binary).toHaveLength(1);
    const parsed = parseFrame(owner.binary[0]!);
    expect(parsed.seq).toBe(1);
    expect(parsed.streamId).toBe(1);
    expect(new TextDecoder().decode(parsed.payload)).toBe("early\n");

    // live output goes only to the owner connection
    const other = fakeConn(8);
    fake.emitData(new TextEncoder().encode("live"));
    await new Promise((r) => setTimeout(r, 40));
    expect(owner.binary).toHaveLength(2);
    expect(other.binary).toHaveLength(0);
    expect(new TextDecoder().decode(parseFrame(owner.binary[1]!).payload)).toBe("live");

    // binary client write is routed via the streamId mapping
    mod.ptyBinary?.(new Uint8Array([0, 1, ...new TextEncoder().encode("typed")]), ctx, owner.conn);
    expect(fake.writes.map((w) => (typeof w === "string" ? w : new TextDecoder().decode(w)))).toContain("typed");

    // a non-owner connection with no mapping cannot write
    mod.ptyBinary?.(new Uint8Array([0, 1, 0x78]), ctx, other.conn);
    expect(fake.writes.length).toBe(1);

    // oversized write frames are ignored
    const huge = new Uint8Array(2 + 65_537);
    huge[0] = 0;
    huge[1] = 1;
    mod.ptyBinary?.(huge, ctx, owner.conn);
    expect(fake.writes.length).toBe(1);

    // stale detach is ignored; fresh attach overrides the old owner
    mod.methods!["pty.detach"]!({ sessionId: handle.id, token: "tok-stale-stale" }, ctx, owner.conn);
    const second = fakeConn(9);
    const next = mod.methods!["pty.attach"]!({ sessionId: handle.id }, ctx, second.conn) as {
      token: string;
      streamId: number;
    };
    expect(next.streamId).toBe(1);
    expect(next.token).not.toBe(result.token);
    fake.emitData(new TextEncoder().encode("new"));
    await new Promise((r) => setTimeout(r, 40));
    expect(owner.binary).toHaveLength(2); // old connection stopped receiving
    expect(second.binary.length).toBeGreaterThan(0);
    // old connection's binary write mapping was removed by the override
    const writesBefore = fake.writes.length;
    mod.ptyBinary?.(new Uint8Array([0, 1, 0x79]), ctx, owner.conn);
    expect(fake.writes.length).toBe(writesBefore);

    // connection close detaches the sink and removes mappings
    mod.connectionClosed?.(second.conn, ctx);
    fake.emitData(new TextEncoder().encode("after-close"));
    await new Promise((r) => setTimeout(r, 40));
    const secondCount = second.binary.length;
    expect(secondCount).toBeGreaterThan(0);
    // no new frames delivered after close
    await new Promise((r) => setTimeout(r, 30));
    expect(second.binary.length).toBe(secondCount);

    fake.emitExit(0);
    await mod.stop?.(ctx);
  });

  it("validates params and returns typed errors", async () => {
    const mod = createPtyModule({ driver: fakeDriver().driver });
    const ctx = fakeCtx();
    await mod.start?.(ctx);
    const conn = fakeConn(1);
    expect(() => mod.methods!["pty.attach"]!({}, ctx, conn.conn)).toThrow(ProtocolError);
    expect(() => mod.methods!["pty.resize"]!({ sessionId: "pty-x-1", cols: 1, rows: 24 }, ctx, conn.conn)).toThrow(
      /cols|minimum/i,
    );
    expect(() => mod.methods!["pty.ack"]!({ sessionId: "pty-x-1", bytes: -1 }, ctx, conn.conn)).toThrow(
      /bytes|minimum/i,
    );
    expect(mod.methods!["pty.resize"]!({ sessionId: "pty-x-1", cols: 80, rows: 24 }, ctx, conn.conn)).toEqual({
      ok: true,
    });
    expect(mod.methods!["pty.kill"]!({ sessionId: "pty-x-1" }, ctx, conn.conn)).toEqual({ ok: true });
    await mod.stop?.(ctx);
  });

  it("serves the /v1/pty websocket: hello, attach notice before binary, write, close detach", async () => {
    const fake = fakeDriver();
    const mod = createPtyModule({ driver: fake.driver });
    const token = "a".repeat(64);
    const srv = await startProtocolServer({
      role: "run",
      dataDir: "/tmp",
      token,
      modules: [mod],
    });
    try {
      const handle = mod.registry().spawn({
        runId: "run-ws",
        nodeId: "node-a",
        agent: "zcode",
        command: "fake",
        args: [],
        cwd: "/tmp",
        env: {},
      });
      fake.emitData(new TextEncoder().encode("early"));
      await new Promise((r) => setTimeout(r, 40));
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/v1/pty`);
      ws.binaryType = "arraybuffer";
      const order: string[] = [];
      let attachResult: { streamId: number; token: string } | null = null;
      let binaryFrame: Uint8Array | null = null;
      const attached = new Promise<void>((resolve, reject) => {
        ws.onerror = () => reject(new Error("ws error"));
        ws.onopen = () => {
          ws.send(
            JSON.stringify({
              id: 1,
              method: "hello",
              params: { token, protocol: 1 },
            }),
          );
        };
        ws.onmessage = (event) => {
          if (typeof event.data === "string") {
            const msg = JSON.parse(event.data) as {
              id?: number;
              result?: { ok?: boolean; streamId?: number; token?: string };
              method?: string;
              params?: { kind?: string; streamId?: number };
            };
            if (msg.id === 1) {
              ws.send(
                JSON.stringify({
                  id: 2,
                  method: "pty.attach",
                  params: { sessionId: handle.id },
                }),
              );
              return;
            }
            if (msg.method === "pty.attached") {
              order.push("notice");
              expect(msg.params?.kind).toBe("pty-attached");
              expect(msg.params?.streamId).toBe(1);
              return;
            }
            if (msg.id === 2 && msg.result) {
              order.push("response");
              attachResult = msg.result as { streamId: number; token: string };
              resolve();
            }
          } else {
            order.push("binary");
            const buffer =
              event.data instanceof ArrayBuffer
                ? new Uint8Array(event.data)
                : new Uint8Array(event.data as ArrayBuffer);
            binaryFrame = buffer;
          }
        };
      });
      await attached;
      await new Promise((r) => setTimeout(r, 20));
      expect(order.indexOf("notice")).toBeLessThan(order.indexOf("binary"));
      expect(attachResult).not.toBeNull();
      expect(binaryFrame).not.toBeNull();
      const parsed = parseFrame(binaryFrame!);
      expect(parsed.streamId).toBe(1);
      expect(new TextDecoder().decode(parsed.payload)).toBe("early");
      // client binary frame: [u16 streamId][raw bytes] writes to the session
      ws.send(new Uint8Array([0, 1, ...new TextEncoder().encode("hello")]));
      const deadline = Date.now() + 500;
      while (fake.writes.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
      expect(fake.writes.map((w) => (typeof w === "string" ? w : new TextDecoder().decode(w)))).toContain("hello");
      ws.close();
      await new Promise((r) => setTimeout(r, 50));
      fake.emitData(new TextEncoder().encode("after-close"));
      await new Promise((r) => setTimeout(r, 40));
      fake.emitExit(0);
    } finally {
      await srv.shutdown();
    }
  });
});
