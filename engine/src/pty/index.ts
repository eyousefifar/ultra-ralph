import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { PtySessionId, PtySessionNotice } from "@shared/contracts/pty";
import { expectValue } from "../protocol/errors";
import { ProtocolError, type ClientConnection, type EngineContext, type EngineModule } from "../protocol/types";
import { createPtyRegistry, type PtyRegistry, type PtySessionInfo } from "./registry";
import type { PtyDriver } from "./terminal-adapter";
export type { PtyRegistry, PtySessionInfo } from "./registry";
export { createPtyRegistry } from "./registry";
export { BunTerminalDriver } from "./terminal-adapter";
export type { PtyDriver, PtyHandle, PtySpawnOptions } from "./terminal-adapter";

/**
 * Engine PTY module (protocol v1 `/v1/pty`).
 *
 * Control is JSON text frames; chunk bytes ride binary frames:
 *   server -> client: [u32 BE seq][u16 BE streamId][bytes]
 *   client -> server: [u16 BE streamId][raw bytes]  (write, max 64 KB)
 *
 * Before the registry replays its ring on attach, a targeted `pty.attached`
 * notice carrying the streamId is sent to that connection so the bridge can
 * map streamId -> sessionId before the first binary frame arrives. Only the
 * connection that owns the current attachment receives bytes; generation
 * tokens guard stale detach/attach races.
 */

const MAX_WRITE_BYTES = 65_536;
const SessionOnly = Type.Object({ sessionId: PtySessionId }, { additionalProperties: false });
const DetachParams = Type.Object(
  {
    sessionId: PtySessionId,
    token: Type.String({ minLength: 8, maxLength: 64 }),
  },
  { additionalProperties: false },
);
const ResizeParams = Type.Object(
  {
    sessionId: PtySessionId,
    cols: Type.Integer({ minimum: 2, maximum: 500 }),
    rows: Type.Integer({ minimum: 2, maximum: 200 }),
  },
  { additionalProperties: false },
);
const AckParams = Type.Object(
  {
    sessionId: PtySessionId,
    bytes: Type.Integer({ minimum: 0, maximum: 1e9 }),
    token: Type.Optional(Type.String({ minLength: 8, maxLength: 64 })),
  },
  { additionalProperties: false },
);

interface StreamEntry {
  sessionId: string;
  token: string;
}

interface ConnPtyState {
  nextStreamId: number;
  streams: Map<number, StreamEntry>;
  sessions: Map<string, { streamId: number; token: string }>;
}

interface SessionAttachment {
  connId: number;
  conn: ClientConnection;
  streamId: number;
  token: string;
  state: ConnPtyState;
}

export interface PtyModule extends EngineModule {
  /** Valid after module start. */
  registry(): PtyRegistry;
}

export interface PtyModuleOptions {
  env?: Record<string, string | undefined>;
  /** Test seam: swap the Bun.Terminal driver for a fake. */
  driver?: PtyDriver;
}

function encodeServerFrame(seq: number, streamId: number, bytes: Uint8Array): Uint8Array {
  const frame = new Uint8Array(6 + bytes.byteLength);
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  view.setUint32(0, seq >>> 0, false);
  view.setUint16(4, streamId & 0xffff, false);
  frame.set(bytes, 6);
  return frame;
}

export function createPtyModule(options: PtyModuleOptions = {}): PtyModule {
  let registryInstance: PtyRegistry | null = null;
  let ctxRef: EngineContext | null = null;
  const connStates = new Map<number, ConnPtyState>();
  const attachments = new Map<string, SessionAttachment>();

  const connState = (conn: ClientConnection): ConnPtyState => {
    let state = connStates.get(conn.id);
    if (state === undefined) {
      state = { nextStreamId: 1, streams: new Map(), sessions: new Map() };
      connStates.set(conn.id, state);
    }
    return state;
  };

  const allocateStreamId = (state: ConnPtyState): number => {
    for (let i = 0; i < 65_535; i += 1) {
      const id = state.nextStreamId;
      state.nextStreamId = id >= 65_535 ? 1 : id + 1;
      if (!state.streams.has(id)) return id;
    }
    throw new ProtocolError("busy", "no free PTY stream ids on this connection");
  };

  const clearAttachment = (sessionId: string): void => {
    const att = attachments.get(sessionId);
    if (att === undefined) return;
    const stream = att.state.streams.get(att.streamId);
    if (stream !== undefined && stream.token === att.token) att.state.streams.delete(att.streamId);
    const session = att.state.sessions.get(sessionId);
    if (session !== undefined && session.token === att.token) att.state.sessions.delete(sessionId);
    attachments.delete(sessionId);
  };

  const requireRegistry = (): PtyRegistry => {
    if (registryInstance === null) throw new ProtocolError("internal", "pty module is not started");
    return registryInstance;
  };

  const notifySession = (ctx: EngineContext, info: PtySessionInfo, detail?: string): void => {
    const notice = {
      kind: "pty-session" as const,
      runId: info.runId,
      sessionId: info.sessionId,
      nodeId: info.nodeId,
      agent: info.agent,
      state: info.state,
      ...(detail !== undefined ? { detail: detail.slice(0, 300) } : {}),
    };
    if (Value.Check(PtySessionNotice, notice)) ctx.notifyPty("pty.session", notice);
  };

  return {
    registry() {
      return requireRegistry();
    },
    start(ctx) {
      ctxRef = ctx;
      registryInstance = createPtyRegistry(
        {
          onState: (info, detail) => {
            notifySession(ctxRef ?? ctx, info, detail);
          },
          onAttached: () => {
            /* the module sends the targeted pty.attached notice in beforeReplay */
          },
          onDataChunk: (sessionId, seq, bytes, token) => {
            const att = attachments.get(sessionId);
            if (att === undefined) return;
            if (token !== undefined && att.token !== token) return;
            const stream = att.state.streams.get(att.streamId);
            if (stream === undefined || stream.sessionId !== sessionId || stream.token !== att.token) return;
            att.conn.sendBinary(encodeServerFrame(seq, att.streamId, bytes));
          },
          onReset: () => {
            attachments.clear();
            connStates.clear();
          },
        },
        options.driver === undefined ? {} : { driver: options.driver },
      );
    },
    stop() {
      for (const sessionId of [...attachments.keys()]) clearAttachment(sessionId);
      connStates.clear();
      const current = registryInstance;
      registryInstance = null;
      ctxRef = null;
      if (current !== null) {
        return current.killAll();
      }
      return undefined;
    },
    health() {
      const sessions = registryInstance?.sessions() ?? [];
      return {
        activePtys: sessions.filter((s) => s.state === "starting" || s.state === "running").length,
      };
    },
    methods: {
      "pty.attach": (params, _ctx, conn) => {
        const { sessionId } = expectValue<{ sessionId: string }>(SessionOnly, params, "pty.attach");
        const registry = requireRegistry();
        const state = connState(conn);
        let result: {
          token: string;
          cols: number;
          rows: number;
          streamId: number;
        } | null = null;
        const token = registry.attach(sessionId, (info) => {
          // Replacing an existing sink: drop the stale connection's mapping so
          // its later binary frames cannot write into the new attachment.
          clearAttachment(sessionId);
          const streamId = allocateStreamId(state);
          state.streams.set(streamId, { sessionId, token: info.token });
          state.sessions.set(sessionId, { streamId, token: info.token });
          attachments.set(sessionId, {
            connId: conn.id,
            conn,
            streamId,
            token: info.token,
            state,
          });
          // CRITICAL: targeted text notice precedes the ring replay binary frames.
          conn.sendText({
            method: "pty.attached",
            params: {
              kind: "pty-attached",
              sessionId,
              token: info.token,
              cols: info.cols,
              rows: info.rows,
              streamId,
            },
          });
          result = {
            token: info.token,
            cols: info.cols,
            rows: info.rows,
            streamId,
          };
        });
        if (token === null || result === null) {
          throw new ProtocolError("not_found", `pty session not found: ${sessionId}`);
        }
        return result;
      },
      "pty.detach": (params) => {
        const { sessionId, token } = expectValue<{
          sessionId: string;
          token: string;
        }>(DetachParams, params, "pty.detach");
        requireRegistry().detach(sessionId, token);
        const att = attachments.get(sessionId);
        if (att !== undefined && att.token === token) clearAttachment(sessionId);
        return { ok: true as const };
      },
      "pty.resize": (params) => {
        const { sessionId, cols, rows } = expectValue<{
          sessionId: string;
          cols: number;
          rows: number;
        }>(ResizeParams, params, "pty.resize");
        requireRegistry().resize(sessionId, cols, rows);
        return { ok: true as const };
      },
      "pty.ack": (params, _ctx, conn) => {
        const { sessionId, bytes, token } = expectValue<{
          sessionId: string;
          bytes: number;
          token?: string;
        }>(AckParams, params, "pty.ack");
        // Only the connection that owns the current attachment may ack it, and
        // a stale token from a replaced attachment is ignored.
        const att = attachments.get(sessionId);
        if (att === undefined || att.connId !== conn.id) return { ok: true as const };
        if (token !== undefined && att.token !== token) return { ok: true as const };
        requireRegistry().ack(sessionId, bytes);
        return { ok: true as const };
      },
      "pty.kill": (params) => {
        const { sessionId } = expectValue<{ sessionId: string }>(SessionOnly, params, "pty.kill");
        requireRegistry().kill(sessionId);
        return { ok: true as const };
      },
    },
    ptyBinary(bytes, _ctx, conn) {
      if (bytes.byteLength < 2) return;
      const streamId = (bytes[0]! << 8) | bytes[1]!;
      const payloadLength = bytes.byteLength - 2;
      if (payloadLength === 0 || payloadLength > MAX_WRITE_BYTES) return;
      const state = connStates.get(conn.id);
      if (state === undefined) return;
      const entry = state.streams.get(streamId);
      if (entry === undefined) return;
      const att = attachments.get(entry.sessionId);
      if (att === undefined || att.connId !== conn.id || att.token !== entry.token) return;
      const payload = new Uint8Array(payloadLength);
      payload.set(bytes.subarray(2));
      registryInstance?.write(entry.sessionId, payload);
    },
    connectionClosed(conn) {
      const state = connStates.get(conn.id);
      if (state === undefined) return;
      for (const [sessionId, entry] of [...state.sessions]) {
        const att = attachments.get(sessionId);
        if (att !== undefined && att.connId === conn.id && att.token === entry.token) {
          registryInstance?.detach(sessionId, entry.token);
          attachments.delete(sessionId);
        }
        const stream = state.streams.get(entry.streamId);
        if (stream !== undefined && stream.token === entry.token) state.streams.delete(entry.streamId);
        const session = state.sessions.get(sessionId);
        if (session !== undefined && session.token === entry.token) state.sessions.delete(sessionId);
      }
      for (const [streamId, entry] of [...state.streams]) {
        const att = attachments.get(entry.sessionId);
        if (att === undefined || att.connId !== conn.id || att.token !== entry.token) state.streams.delete(streamId);
      }
      connStates.delete(conn.id);
    },
  };
}
