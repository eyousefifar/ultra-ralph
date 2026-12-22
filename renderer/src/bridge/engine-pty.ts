import { Value } from "@sinclair/typebox/value";
import { PtyAttachedNotice, PtyDataNotice, PtySessionNotice } from "@shared/contracts/pty";
import { MAX_PTY_WRITE_BYTES, decodePtyDataFrame, encodePtyWriteFrame } from "./pty-binary";
import { EngineSocket, type EngineSocketDeps } from "./engine-socket";

export type EnginePtyDeps = EngineSocketDeps;

interface PtySessionState {
  streamId?: number;
  token?: string;
}

interface PendingAttach {
  sessionId: string;
}

/**
 * `/v1/pty` WebSocket: JSON PTY control requests, ordered binary frames
 * decoded through `pty-binary.ts`, per-stream session mapping, bounded
 * pre-attach write queue (64 KB per session), and reconnect re-attach.
 */
export class EnginePtySocket extends EngineSocket {
  private readonly active = new Set<string>();
  private readonly streams = new Map<number, string>();
  private readonly sessionInfo = new Map<string, PtySessionState>();
  private readonly forwardedToken = new Map<string, string>();
  private readonly writeQueue = new Map<string, Uint8Array[]>();
  private readonly queuedBytes = new Map<string, number>();
  private readonly attachPending = new Map<number, PendingAttach>();
  private readonly attachInFlight = new Set<string>();
  private readonly resizeQueue = new Map<string, { cols: number; rows: number }>();

  constructor(deps: EngineSocketDeps) {
    super(deps, "pty");
  }

  resetAll(keepActive = false): void {
    this.resetState();
    this.resetConnection();
    this.forwardedToken.clear();
    this.sessionInfo.clear();
    this.writeQueue.clear();
    this.queuedBytes.clear();
    this.resizeQueue.clear();
    if (!keepActive) this.active.clear();
  }

  attach(sessionId: string): void {
    if (typeof sessionId !== "string" || sessionId === "") return;
    this.active.add(sessionId);
    if (this.authed) this.sendAttach(sessionId);
  }

  detach(sessionId: string, token: string): void {
    const state = this.sessionInfo.get(sessionId);
    // A stale token from an older view must not detach a newer attachment.
    if (token !== "" && state?.token !== undefined && state.token !== token) return;
    const effectiveToken = token !== "" ? token : state?.token;
    if (effectiveToken !== undefined && effectiveToken !== "") {
      this.sendJson({
        id: this.deps.nextId(),
        method: "pty.detach",
        params: { sessionId, token: effectiveToken },
      });
    }
    if (state?.streamId !== undefined) this.streams.delete(state.streamId);
    this.sessionInfo.delete(sessionId);
    this.forwardedToken.delete(sessionId);
    this.active.delete(sessionId);
    this.attachInFlight.delete(sessionId);
    this.resizeQueue.delete(sessionId);
    for (const [id, pending] of this.attachPending) {
      if (pending.sessionId === sessionId) this.attachPending.delete(id);
    }
    this.writeQueue.delete(sessionId);
    this.queuedBytes.delete(sessionId);
  }

  write(sessionId: string, bytes: Uint8Array): void {
    if (typeof sessionId !== "string" || sessionId === "") return;
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (data.byteLength === 0) return;
    const state = this.sessionInfo.get(sessionId);
    if (state?.streamId !== undefined && this.authed && this.ws !== null) {
      const hasQueued = (this.writeQueue.get(sessionId)?.length ?? 0) > 0;
      if (!hasQueued) {
        const sent = this.sendWriteFrames(state.streamId, data);
        if (sent < data.byteLength) this.appendQueued(sessionId, data.subarray(sent));
        return;
      }
      this.flushWrites(sessionId);
      this.appendQueued(sessionId, data);
      this.flushWrites(sessionId);
      return;
    }
    this.appendQueued(sessionId, data);
  }

  resize(sessionId: string, cols: number, rows: number): void {
    this.resizeQueue.set(sessionId, { cols, rows });
    this.flushResize(sessionId);
  }

  ack(sessionId: string, bytes: number): void {
    const token = this.sessionInfo.get(sessionId)?.token;
    this.sendJson({
      id: this.deps.nextId(),
      method: "pty.ack",
      params: { sessionId, bytes, ...(token === undefined ? {} : { token }) },
    });
  }

  kill(sessionId: string): void {
    this.sendJson({
      id: this.deps.nextId(),
      method: "pty.kill",
      params: { sessionId },
    });
  }

  protected override onConnectionReset(): void {
    this.resetConnection();
  }

  protected override onAuthed(): void {
    for (const sessionId of [...this.active]) this.sendAttach(sessionId);
    for (const sessionId of this.resizeQueue.keys()) this.flushResize(sessionId);
  }

  protected handleMessage(ws: WebSocket, data: unknown): void {
    if (typeof data === "string") {
      this.handleText(ws, data);
      return;
    }
    if (data instanceof ArrayBuffer) {
      this.handleBinary(new Uint8Array(data));
      return;
    }
    if (ArrayBuffer.isView(data)) {
      this.handleBinary(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      return;
    }
    if (typeof Blob !== "undefined" && data instanceof Blob) {
      void data
        .arrayBuffer()
        .then((buffer) => {
          if (this.ws === ws) this.handleBinary(new Uint8Array(buffer));
        })
        .catch(() => {});
    }
  }

  private resetConnection(): void {
    this.streams.clear();
    for (const state of this.sessionInfo.values()) state.streamId = undefined;
    this.forwardedToken.clear();
    this.attachPending.clear();
    this.attachInFlight.clear();
  }

  private handleText(ws: WebSocket, text: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return;
    }
    if (raw === null || typeof raw !== "object") return;
    const message = raw as Record<string, unknown>;
    if (typeof message.id === "number" || typeof message.id === "string") {
      if (this.helloId !== null && message.id === this.helloId) {
        this.handleHelloResult(ws, message);
        return;
      }
      if (typeof message.id !== "number") return;
      const pending = this.attachPending.get(message.id);
      if (pending === undefined) return;
      this.attachPending.delete(message.id);
      this.attachInFlight.delete(pending.sessionId);
      if ("result" in message) this.handleAttachResult(pending.sessionId, message.result);
      return;
    }
    if (message.method === "pty.session") {
      if (Value.Check(PtySessionNotice, message.params)) this.deps.emit("pty.session", message.params);
      return;
    }
    if (message.method === "pty.attached") this.handleAttachedNotice(message.params);
  }

  private handleBinary(bytes: Uint8Array): void {
    const frame = decodePtyDataFrame(bytes);
    if (frame === null) return;
    const sessionId = this.streams.get(frame.streamId);
    if (sessionId === undefined) return;
    const notice = {
      kind: "pty-data",
      sessionId,
      seq: frame.seq,
      chunk: frame.chunk,
    };
    if (!Value.Check(PtyDataNotice, notice)) return;
    this.deps.emit("pty.data", notice);
  }

  private handleAttachResult(sessionId: string, result: unknown): void {
    if (result === null || typeof result !== "object") return;
    const record = result as Record<string, unknown>;
    const token = typeof record.token === "string" ? record.token : undefined;
    const cols = typeof record.cols === "number" ? record.cols : undefined;
    const rows = typeof record.rows === "number" ? record.rows : undefined;
    const streamId = validStreamId(record.streamId);
    if (!this.active.has(sessionId)) {
      if (token !== undefined) {
        this.sendJson({
          id: this.deps.nextId(),
          method: "pty.detach",
          params: { sessionId, token },
        });
      }
      return;
    }
    const state = this.sessionInfo.get(sessionId) ?? {};
    if (streamId !== undefined) {
      if (state.streamId !== undefined && state.streamId !== streamId) this.streams.delete(state.streamId);
      state.streamId = streamId;
      this.streams.set(streamId, sessionId);
    }
    if (token !== undefined) state.token = token;
    this.sessionInfo.set(sessionId, state);
    if (token !== undefined && cols !== undefined && rows !== undefined) {
      this.forwardAttached(sessionId, token, cols, rows);
    }
    this.flushResize(sessionId);
    this.flushWrites(sessionId);
  }

  private handleAttachedNotice(params: unknown): void {
    if (params === null || typeof params !== "object") return;
    const record = params as Record<string, unknown>;
    const streamId = validStreamId(record.streamId);
    let sessionId = typeof record.sessionId === "string" && record.sessionId !== "" ? record.sessionId : undefined;
    if (sessionId === undefined && streamId !== undefined) sessionId = this.streams.get(streamId);
    if (sessionId === undefined && this.attachPending.size === 1) {
      sessionId = this.attachPending.values().next().value?.sessionId;
    }
    if (sessionId === undefined || !this.active.has(sessionId)) return;
    const state = this.sessionInfo.get(sessionId) ?? {};
    if (streamId !== undefined) {
      if (state.streamId !== undefined && state.streamId !== streamId) this.streams.delete(state.streamId);
      state.streamId = streamId;
      this.streams.set(streamId, sessionId);
    }
    const token = typeof record.token === "string" ? record.token : undefined;
    if (token !== undefined) state.token = token;
    this.sessionInfo.set(sessionId, state);
    const cols = typeof record.cols === "number" ? record.cols : undefined;
    const rows = typeof record.rows === "number" ? record.rows : undefined;
    if (token !== undefined && cols !== undefined && rows !== undefined) {
      this.forwardAttached(sessionId, token, cols, rows);
    }
    this.flushWrites(sessionId);
  }

  private forwardAttached(sessionId: string, token: string, cols: number, rows: number): void {
    if (this.forwardedToken.get(sessionId) === token) return;
    const notice = { kind: "pty-attached", sessionId, token, cols, rows };
    if (!Value.Check(PtyAttachedNotice, notice)) return;
    this.forwardedToken.set(sessionId, token);
    this.deps.emit("pty.attached", notice);
  }

  private sendAttach(sessionId: string): void {
    if (this.attachInFlight.has(sessionId)) return;
    const id = this.deps.nextId();
    this.attachPending.set(id, { sessionId });
    this.attachInFlight.add(sessionId);
    this.sendJson({ id, method: "pty.attach", params: { sessionId } });
  }

  private appendQueued(sessionId: string, data: Uint8Array): void {
    const used = this.queuedBytes.get(sessionId) ?? 0;
    if (used >= MAX_PTY_WRITE_BYTES) return;
    const take = Math.min(data.byteLength, MAX_PTY_WRITE_BYTES - used);
    if (take <= 0) return;
    const queue = this.writeQueue.get(sessionId) ?? [];
    queue.push(data.slice(0, take));
    this.writeQueue.set(sessionId, queue);
    this.queuedBytes.set(sessionId, used + take);
  }

  private flushResize(sessionId: string): void {
    const next = this.resizeQueue.get(sessionId);
    if (next === undefined) return;
    if (
      this.sendJson({
        id: this.deps.nextId(),
        method: "pty.resize",
        params: { sessionId, cols: next.cols, rows: next.rows },
      })
    ) {
      this.resizeQueue.delete(sessionId);
    }
  }

  private sendWriteFrames(streamId: number, data: Uint8Array): number {
    if (!this.authed || this.ws === null) return 0;
    let sent = 0;
    try {
      for (let offset = 0; offset < data.byteLength; offset += MAX_PTY_WRITE_BYTES) {
        const part = data.subarray(offset, offset + MAX_PTY_WRITE_BYTES);
        this.ws.send(encodePtyWriteFrame(streamId, part) as unknown as ArrayBuffer);
        sent += part.byteLength;
      }
      return sent;
    } catch {
      return sent;
    }
  }

  private flushWrites(sessionId: string): void {
    const streamId = this.sessionInfo.get(sessionId)?.streamId;
    if (streamId === undefined || !this.authed || this.ws === null) return;
    const queue = this.writeQueue.get(sessionId);
    if (queue === undefined || queue.length === 0) return;
    this.writeQueue.delete(sessionId);
    this.queuedBytes.delete(sessionId);
    for (let index = 0; index < queue.length; index += 1) {
      const chunk = queue[index]!;
      const sent = this.sendWriteFrames(streamId, chunk);
      if (sent >= chunk.byteLength) continue;
      // Re-queue only the unsent suffix (plus any later chunks) to avoid
      // replaying input that already reached the host.
      if (sent < chunk.byteLength) this.appendQueued(sessionId, chunk.subarray(sent));
      for (let rest = index + 1; rest < queue.length; rest += 1) this.appendQueued(sessionId, queue[rest]!);
      return;
    }
  }
}

function validStreamId(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xffff ? value : undefined;
}
