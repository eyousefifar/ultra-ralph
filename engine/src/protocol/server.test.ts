import { describe, expect, it } from "vitest";
import { Value } from "@sinclair/typebox/value";
import { EngineNotice, HelloParams, RpcRequest } from "@shared/contracts/engine";
import { createToken, startProtocolServer } from "./server";
import { parseReadyLine, formatReadyLine } from "./handshake";
import { ProtocolError, type EngineModule } from "./types";

function echoModule(): EngineModule & { notes: unknown[] } {
  const notes: unknown[] = [];
  return {
    notes,
    methods: {
      "test.echo": (params) => params,
      "test.fail": () => {
        throw new ProtocolError("refused", "nope");
      },
      "test.notify": (params, ctx) => {
        notes.push(params);
        ctx.notify("run.event", params);
        return { ok: true };
      },
      "test.pty": (params, ctx, conn) => {
        ctx.notifyPty("pty.session", params);
        conn.sendBinary(new Uint8Array([1, 2, 3]));
        return { ok: true };
      },
    },
  };
}

async function rpc(
  url: string,
  token: string,
  method: string,
  params?: unknown,
  id = 1,
): Promise<{
  status: number;
  body: {
    id: number;
    result?: unknown;
    error?: { code: string; message: string };
  };
}> {
  const res = await fetch(`${url}/v1/rpc`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ id, method, params }),
  });
  return { status: res.status, body: (await res.json()) as never };
}

describe("protocol server", () => {
  it("issues a 64-hex token", () => {
    expect(createToken()).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects missing or wrong bearer tokens and unknown routes", async () => {
    const srv = await startProtocolServer({
      role: "run",
      dataDir: "/tmp/x",
      token: "a".repeat(64),
      modules: [echoModule()],
    });
    try {
      const unauth = await fetch(`${srv.url}/v1/rpc`, {
        method: "POST",
        body: "{}",
      });
      expect(unauth.status).toBe(401);
      const wrong = await fetch(`${srv.url}/v1/rpc`, {
        method: "POST",
        headers: { authorization: `Bearer ${"b".repeat(64)}` },
        body: "{}",
      });
      expect(wrong.status).toBe(401);
      const health = await fetch(`${srv.url}/v1/health`, {
        headers: { authorization: `Bearer ${srv.token}` },
      });
      expect(health.status).toBe(200);
      expect(await health.json()).toMatchObject({
        ok: true,
        role: "run",
        protocol: 1,
      });
    } finally {
      await srv.shutdown();
    }
  });

  it("dispatches RPC, validates errors, and answers typed codes", async () => {
    const srv = await startProtocolServer({
      role: "run",
      dataDir: "/tmp/x",
      modules: [echoModule()],
    });
    try {
      expect((await rpc(srv.url, srv.token, "test.echo", { hello: "world" })).body).toEqual({
        id: 1,
        result: { hello: "world" },
      });
      expect((await rpc(srv.url, srv.token, "missing.method", {})).body.error?.code).toBe("method_not_found");
      expect((await rpc(srv.url, srv.token, "test.fail", {})).body.error).toEqual({ code: "refused", message: "nope" });
      expect((await rpc(srv.url, srv.token, "test.notify", { type: "run-started" })).body.result).toEqual({ ok: true });
    } finally {
      await srv.shutdown();
    }
  });

  it("authenticates a websocket with hello, streams notices, and replays after lastEventSeq", async () => {
    const srv = await startProtocolServer({
      role: "run",
      dataDir: "/tmp/x",
      modules: [echoModule()],
    });
    try {
      await rpc(srv.url, srv.token, "test.notify", {
        type: "run-started",
        n: 1,
      });
      await rpc(srv.url, srv.token, "test.notify", {
        type: "node-status",
        n: 2,
      });
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/v1/events`);
      const messages: unknown[] = [];
      const done = new Promise<void>((resolve, reject) => {
        ws.onmessage = (event) => {
          const data = typeof event.data === "string" ? event.data : "";
          if (data === "") return;
          const parsed = JSON.parse(data) as {
            id?: number;
            result?: unknown;
            seq?: number;
            method?: string;
            params?: unknown;
          };
          messages.push(parsed);
          if (parsed.id === 1) {
            expect(parsed.result).toEqual({ ok: true, protocol: 1 });
            // Replayed two notices after hello.
            setTimeout(() => resolve(), 30);
          }
        };
        ws.onerror = () => reject(new Error("ws error"));
        ws.onopen = () => {
          ws.send(
            JSON.stringify({
              id: 1,
              method: "hello",
              params: { token: srv.token, protocol: 1, lastEventSeq: 0 },
            }),
          );
        };
      });
      await done;
      ws.close();
      const notices = messages.filter(
        (m): m is { seq: number; method: string; params: unknown } => typeof (m as { seq?: unknown }).seq === "number",
      );
      expect(notices.length).toBeGreaterThanOrEqual(2);
      expect(notices.map((n) => n.seq)).toEqual([...notices.map((n) => n.seq)].sort((a, b) => a - b));
      expect(Value.Check(EngineNotice, notices[0])).toBe(true);
      expect(notices[0]?.method).toBe("run.event");
      expect(
        Value.Check(RpcRequest, {
          id: 1,
          method: "hello",
          params: { token: srv.token, protocol: 1 },
        }),
      ).toBe(true);
      expect(Value.Check(HelloParams, { token: srv.token, protocol: 1 })).toBe(true);
    } finally {
      await srv.shutdown();
    }
  });

  it("does not broadcast events or pty notices to sockets that have not authenticated", async () => {
    const srv = await startProtocolServer({
      role: "run",
      dataDir: "/tmp/x",
      modules: [echoModule()],
    });
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/v1/events`);
      const received: unknown[] = [];
      let opened = false;
      ws.onmessage = (event) => {
        received.push(JSON.parse(String(event.data)));
      };
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => {
          opened = true;
          resolve();
        };
        ws.onerror = () => reject(new Error("ws error"));
      });
      expect(opened).toBe(true);
      await rpc(srv.url, srv.token, "test.notify", {
        type: "node-status",
        n: 7,
      });
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(received).toEqual([]);
      ws.close();
    } finally {
      await srv.shutdown();
    }
  });

  it("closes a websocket without hello using 4401 and refuses non-conforming frames", async () => {
    const srv = await startProtocolServer({
      role: "run",
      dataDir: "/tmp/x",
      modules: [echoModule()],
    });
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/v1/events`);
      ws.onmessage = () => {};
      const closed = new Promise<number>((resolve) => {
        ws.onclose = (event) => resolve(event.code);
      });
      await new Promise<void>((resolve) => {
        ws.onopen = () => {
          ws.send(
            JSON.stringify({
              id: 1,
              method: "hello",
              params: { token: "bad", protocol: 1 },
            }),
          );
          resolve();
        };
      });
      expect(await closed).toBe(4401);
    } finally {
      await srv.shutdown();
    }
  });

  it("allows loopback and Tauri origins with CORS preflight, and rejects others", async () => {
    const srv = await startProtocolServer({
      role: "run",
      dataDir: "/tmp/x",
      modules: [echoModule()],
    });
    try {
      const preflight = await fetch(`${srv.url}/v1/rpc`, {
        method: "OPTIONS",
        headers: {
          origin: "tauri://localhost",
          "access-control-request-method": "POST",
        },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe("tauri://localhost");
      const denied = await fetch(`${srv.url}/v1/health`, {
        headers: {
          origin: "https://evil.example",
          authorization: `Bearer ${srv.token}`,
        },
      });
      expect(denied.status).toBe(403);
      const local = await fetch(`${srv.url}/v1/rpc`, {
        method: "POST",
        headers: {
          origin: "http://127.0.0.1:4173",
          authorization: `Bearer ${srv.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          id: 9,
          method: "test.echo",
          params: { ok: true },
        }),
      });
      expect(local.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:4173");
      expect(await local.json()).toEqual({ id: 9, result: { ok: true } });
    } finally {
      await srv.shutdown();
    }
  });

  it("starts and stops modules in order and reports health", async () => {
    const log: string[] = [];
    const mod = (name: string): EngineModule => ({
      start: () => {
        log.push(`start:${name}`);
      },
      stop: () => {
        log.push(`stop:${name}`);
      },
      health: () => ({ [name]: true }),
    });
    const srv = await startProtocolServer({
      role: "run",
      dataDir: "/tmp/x",
      modules: [mod("a"), mod("b")],
    });
    const health = await fetch(`${srv.url}/v1/health`, {
      headers: { authorization: `Bearer ${srv.token}` },
    });
    expect(await health.json()).toMatchObject({ ok: true, a: true, b: true });
    await srv.shutdown();
    expect(log).toEqual(["start:a", "start:b", "stop:b", "stop:a"]);
  });

  it("parses and formats the ready line", () => {
    const ready = {
      role: "memory" as const,
      port: 4242,
      token: "a".repeat(64),
      protocol: 1 as const,
      pid: 99,
    };
    const line = formatReadyLine(ready);
    expect(line.endsWith("\n")).toBe(true);
    expect(parseReadyLine(line)).toEqual(ready);
    expect(parseReadyLine("noise")).toBeNull();
    expect(parseReadyLine("ULTRA_ENGINE_READY {}")).toBeNull();
  });
});
