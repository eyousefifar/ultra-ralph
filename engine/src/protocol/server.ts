import { timingSafeEqual } from "node:crypto";
import { Value } from "@sinclair/typebox/value";
import { EngineNotice, HelloParams, RpcRequest, type EngineRoleT, type RpcRequestT } from "@shared/contracts/engine";
import {
  ProtocolError,
  type ClientConnection,
  type EngineContext,
  type EngineModule,
  type MethodHandler,
  type ProtocolServerHandle,
  type ProtocolServerOptions,
} from "./types";
import { protocolError } from "./errors";

const MAX_BODY_BYTES = 16 * 1024 * 1024;
const NOTICE_RING_CAP = 5_000;
const ALLOWED_ORIGIN =
  /^(?:https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?|tauri:\/\/localhost|https?:\/\/tauri\.localhost)$/i;

function allowedOrigin(origin: string | null): string | null {
  if (origin === null) return null;
  return ALLOWED_ORIGIN.test(origin) ? origin : null;
}

export function createToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function tokenMatches(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

interface WsData {
  id: number;
  kind: "events" | "pty";
  authed: boolean;
  helloTimer: ReturnType<typeof setTimeout> | null;
}

interface NoticeEntry {
  seq: number;
  json: string;
}

interface ConnState extends ClientConnection {
  ws: Bun.ServerWebSocket<WsData> | null;
  sendRawText(json: string): void;
}

function corsHeaders(origin: string | null): Record<string, string> {
  if (origin === null) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-max-age": "600",
    vary: "Origin",
  };
}

function jsonResponse(body: unknown, status = 200, origin: string | null = null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...corsHeaders(origin),
    },
  });
}

/** Starts the loopback HTTP+WS protocol server. Prints nothing itself. */
export async function startProtocolServer(options: ProtocolServerOptions): Promise<ProtocolServerHandle> {
  const role: EngineRoleT = options.role;
  const protocol = 1 as const;
  const version = options.version ?? "0.2.0";
  const token = options.token ?? createToken();
  const env = options.env ?? process.env;
  const modules = options.modules;

  const handlers = new Map<string, MethodHandler>();
  for (const mod of modules) {
    for (const [method, handler] of Object.entries(mod.methods ?? {})) {
      if (handlers.has(method)) throw new Error(`protocol: duplicate method handler "${method}"`);
      handlers.set(method, handler);
    }
  }

  const eventClients = new Map<number, ConnState>();
  const ptyClients = new Map<number, ConnState>();
  const allClients = new Map<number, ConnState>();
  let nextConnId = 1;
  let noticeSeq = 0;
  let ready = false;
  let shuttingDown = false;
  const noticeRing: NoticeEntry[] = [];

  const makeConn = (id: number, kind: ClientConnection["kind"], ws: Bun.ServerWebSocket<WsData> | null): ConnState => {
    const sendRawText = (json: string): void => {
      if (ws === null) return;
      try {
        ws.send(json);
      } catch {
        /* a closing socket is not an error */
      }
    };
    return {
      id,
      kind,
      ws,
      sendRawText,
      sendText(payload: unknown) {
        if (ws === null) return;
        try {
          ws.send(JSON.stringify(payload));
        } catch {
          /* a closing socket is not an error */
        }
      },
      sendBinary(bytes: Uint8Array) {
        if (ws === null) return;
        try {
          ws.send(bytes);
        } catch {
          /* a closing socket is not an error */
        }
      },
      close(code?: number, reason?: string) {
        try {
          ws?.close(code, reason);
        } catch {
          /* already closed */
        }
      },
    };
  };

  const ctx: EngineContext = {
    role,
    dataDir: options.dataDir,
    env,
    version,
    notify(method: string, params: unknown) {
      noticeSeq += 1;
      const notice = { seq: noticeSeq, method, params };
      if (!Value.Check(EngineNotice, notice)) {
        console.error("[protocol] refused non-conformant notice", method);
        return;
      }
      const json = JSON.stringify(notice);
      if (method === "run.event") {
        const record = params as { type?: unknown } | null;
        if (record !== null && typeof record === "object" && record.type === "run-started") noticeRing.length = 0;
        noticeRing.push({ seq: notice.seq, json });
        if (noticeRing.length > NOTICE_RING_CAP) noticeRing.shift();
      }
      for (const client of eventClients.values()) {
        if (client.ws?.data.authed === true) client.sendRawText(json);
      }
    },
    notifyPty(method: string, params: unknown) {
      const payload = JSON.stringify({ method, params });
      for (const client of ptyClients.values()) {
        if (client.ws?.data.authed === true) client.sendRawText(payload);
      }
    },
  };

  async function dispatch(method: string, params: unknown, conn: ClientConnection): Promise<unknown> {
    const handler = handlers.get(method);
    if (handler === undefined) throw new ProtocolError("method_not_found", `unknown method: ${method}`);
    return await handler(params, ctx, conn);
  }

  async function handleEnvelope(conn: ConnState, raw: unknown): Promise<void> {
    if (!Value.Check(RpcRequest, raw)) {
      conn.sendText({
        id: 0,
        error: { code: "invalid_request", message: "invalid request envelope" },
      });
      return;
    }
    const request = raw as RpcRequestT;
    const hasId = request.id !== undefined;
    const id = request.id ?? 0;
    try {
      const result = await dispatch(request.method, request.params, conn);
      if (hasId) conn.sendText({ id, result: result === undefined ? null : result });
    } catch (error) {
      const failure = protocolError(error);
      if (!(error instanceof ProtocolError)) console.error(`[protocol] ${request.method} failed:`, error);
      if (hasId)
        conn.sendText({
          id,
          error: { code: failure.code, message: failure.message },
        });
    }
  }

  function handleWsHello(ws: Bun.ServerWebSocket<WsData>, conn: ConnState, raw: unknown): void {
    if (!Value.Check(RpcRequest, raw) || (raw as RpcRequestT).method !== "hello") {
      conn.sendText({
        id: 0,
        error: { code: "unauthorized", message: "hello is required first" },
      });
      conn.close(4401, "unauthorized");
      return;
    }
    const request = raw as RpcRequestT;
    const id = request.id ?? 0;
    if (!Value.Check(HelloParams, request.params)) {
      conn.sendText({
        id,
        error: { code: "invalid_params", message: "invalid hello params" },
      });
      conn.close(4401, "unauthorized");
      return;
    }
    if (!tokenMatches(token, request.params.token)) {
      conn.sendText({
        id,
        error: { code: "unauthorized", message: "invalid token" },
      });
      conn.close(4401, "unauthorized");
      return;
    }
    if (ws.data.helloTimer !== null) {
      clearTimeout(ws.data.helloTimer);
      ws.data.helloTimer = null;
    }
    ws.data.authed = true;
    conn.sendText({ id, result: { ok: true, protocol } });
    if (ws.data.kind === "events") {
      // A fresh renderer (no lastEventSeq) gets the whole current run buffer,
      // matching the old main-side replay on did-finish-load. Reconnects get
      // only notices after their high-water mark.
      const after = typeof request.params.lastEventSeq === "number" ? request.params.lastEventSeq : 0;
      for (const entry of noticeRing) {
        if (entry.seq > after) conn.sendRawText(entry.json);
      }
    }
  }

  const server = Bun.serve<WsData, never>({
    hostname: "127.0.0.1",
    port: 0,
    maxRequestBodySize: MAX_BODY_BYTES,
    async fetch(req, srv) {
      const originHeader = req.headers.get("origin");
      const origin = allowedOrigin(originHeader);
      if (originHeader !== null && origin === null) {
        return jsonResponse({ error: { code: "forbidden", message: "origin not allowed" } }, 403);
      }
      const url = new URL(req.url);
      if (req.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: corsHeaders(origin),
        });
      }
      if (!ready || shuttingDown) {
        return jsonResponse(
          {
            error: {
              code: shuttingDown ? "shutting_down" : "starting",
              message: shuttingDown ? "engine is shutting down" : "engine is starting",
            },
          },
          503,
          origin,
        );
      }
      if (url.pathname === "/v1/events" || url.pathname === "/v1/pty") {
        if (req.method !== "GET")
          return jsonResponse({ error: { code: "method_not_allowed", message: "GET required" } }, 405, origin);
        const kind = url.pathname === "/v1/events" ? "events" : "pty";
        const id = nextConnId++;
        const upgraded = srv.upgrade(req, {
          data: { id, kind, authed: false, helloTimer: null },
        });
        if (upgraded) return undefined as unknown as Response;
        return jsonResponse(
          {
            error: {
              code: "upgrade_failed",
              message: "websocket upgrade failed",
            },
          },
          400,
          origin,
        );
      }

      const bearer = req.headers.get("authorization");
      const provided = bearer?.startsWith("Bearer ") ? bearer.slice(7) : "";
      if (provided === "" || !tokenMatches(token, provided)) {
        return jsonResponse(
          {
            error: {
              code: "unauthorized",
              message: "missing or invalid bearer token",
            },
          },
          401,
          origin,
        );
      }

      if (url.pathname === "/v1/health") {
        if (req.method !== "GET")
          return jsonResponse({ error: { code: "method_not_allowed", message: "GET required" } }, 405, origin);
        let details: Record<string, unknown> = {};
        try {
          for (const mod of modules) {
            if (mod.health !== undefined) Object.assign(details, await mod.health(ctx));
          }
        } catch (error) {
          console.error("[protocol] health failed:", error);
        }
        return jsonResponse({ ok: true, role, protocol, version, pid: process.pid, ...details }, 200, origin);
      }

      if (url.pathname === "/v1/shutdown") {
        if (req.method !== "POST")
          return jsonResponse({ error: { code: "method_not_allowed", message: "POST required" } }, 405, origin);
        setTimeout(() => {
          if (options.onShutdown !== undefined) options.onShutdown();
          else void handle.shutdown();
        }, 5);
        return jsonResponse({ ok: true }, 200, origin);
      }

      if (url.pathname === "/v1/rpc") {
        if (req.method !== "POST")
          return jsonResponse({ error: { code: "method_not_allowed", message: "POST required" } }, 405, origin);
        let raw: unknown;
        try {
          raw = await req.json();
        } catch {
          return jsonResponse(
            {
              id: 0,
              error: {
                code: "invalid_request",
                message: "body is not valid JSON",
              },
            },
            400,
            origin,
          );
        }
        if (!Value.Check(RpcRequest, raw)) {
          return jsonResponse(
            {
              id: 0,
              error: {
                code: "invalid_request",
                message: "invalid request envelope",
              },
            },
            400,
            origin,
          );
        }
        const request = raw as RpcRequestT;
        const id = request.id ?? 0;
        const httpConn: ConnState = makeConn(nextConnId++, "http", null);
        try {
          const result = await dispatch(request.method, request.params, httpConn);
          return jsonResponse({ id, result: result === undefined ? null : result }, 200, origin);
        } catch (error) {
          const failure = protocolError(error);
          if (!(error instanceof ProtocolError)) console.error(`[protocol] ${request.method} failed:`, error);
          return jsonResponse({ id, error: { code: failure.code, message: failure.message } }, 200, origin);
        } finally {
          for (const mod of modules) {
            try {
              mod.connectionClosed?.(httpConn, ctx);
            } catch (error) {
              console.error("[protocol] connectionClosed handler failed:", error);
            }
          }
        }
      }

      return jsonResponse({ error: { code: "not_found", message: "unknown route" } }, 404, origin);
    },
    websocket: {
      maxPayloadLength: MAX_BODY_BYTES,
      idleTimeout: 960,
      open(ws) {
        const conn = makeConn(ws.data.id, ws.data.kind, ws);
        allClients.set(ws.data.id, conn);
        if (ws.data.kind === "events") eventClients.set(ws.data.id, conn);
        else ptyClients.set(ws.data.id, conn);
        const timer = setTimeout(() => {
          if (ws.data.authed) return;
          const pending = allClients.get(ws.data.id);
          if (pending !== undefined) {
            pending.sendText({
              id: 0,
              error: { code: "unauthorized", message: "hello timed out" },
            });
            pending.close(4401, "unauthorized");
          }
        }, 5_000);
        (timer as unknown as { unref?: () => void }).unref?.();
        ws.data.helloTimer = timer;
      },
      async message(ws, message) {
        const conn = allClients.get(ws.data.id);
        if (conn === undefined) return;
        if (typeof message !== "string") {
          if (!ws.data.authed) {
            conn.close(4401, "unauthorized");
            return;
          }
          if (ws.data.kind === "pty") {
            const bytes = new Uint8Array(message);
            for (const mod of modules) {
              try {
                mod.ptyBinary?.(bytes, ctx, conn);
              } catch (error) {
                console.error("[protocol] pty binary handler failed:", error);
              }
            }
          }
          return;
        }
        let raw: unknown;
        try {
          raw = JSON.parse(message);
        } catch {
          conn.sendText({
            id: 0,
            error: {
              code: "invalid_request",
              message: "frame is not valid JSON",
            },
          });
          return;
        }
        if (!ws.data.authed) {
          handleWsHello(ws, conn, raw);
          return;
        }
        if (Value.Check(RpcRequest, raw) && (raw as RpcRequestT).method === "hello") {
          const id = (raw as RpcRequestT).id ?? 0;
          conn.sendText({
            id,
            error: {
              code: "invalid_request",
              message: "already authenticated",
            },
          });
          return;
        }
        await handleEnvelope(conn, raw);
      },
      close(ws) {
        if (ws.data.helloTimer !== null) {
          clearTimeout(ws.data.helloTimer);
          ws.data.helloTimer = null;
        }
        const conn = allClients.get(ws.data.id);
        if (conn !== undefined) {
          for (const mod of modules) {
            try {
              mod.connectionClosed?.(conn, ctx);
            } catch (error) {
              console.error("[protocol] connectionClosed handler failed:", error);
            }
          }
        }
        allClients.delete(ws.data.id);
        eventClients.delete(ws.data.id);
        ptyClients.delete(ws.data.id);
      },
    },
  });

  const started: EngineModule[] = [];
  for (const mod of modules) {
    try {
      await mod.start?.(ctx);
      started.push(mod);
    } catch (error) {
      for (const prev of [...started].reverse()) {
        try {
          await prev.stop?.(ctx);
        } catch (stopError) {
          console.error("[protocol] module rollback stop failed:", stopError);
        }
      }
      await server.stop(true);
      throw error;
    }
  }
  ready = true;

  let stopping: Promise<void> | null = null;
  async function shutdown(): Promise<void> {
    if (stopping !== null) return stopping;
    shuttingDown = true;
    ready = false;
    stopping = (async () => {
      for (const mod of [...modules].reverse()) {
        try {
          await mod.stop?.(ctx);
        } catch (error) {
          console.error("[protocol] module stop failed:", error);
        }
      }
      for (const conn of allClients.values()) {
        try {
          conn.ws?.close(1001, "server shutting down");
        } catch {
          /* already closed */
        }
      }
      allClients.clear();
      eventClients.clear();
      ptyClients.clear();
      await server.stop(true);
    })();
    return stopping;
  }

  const port = server.port;
  if (port === undefined || port === null) {
    await server.stop(true);
    throw new Error("protocol: server did not bind a port");
  }
  const handle: ProtocolServerHandle = {
    role,
    port,
    token,
    protocol,
    pid: process.pid,
    url: `http://127.0.0.1:${port}`,
    shutdown,
  };
  return handle;
}
