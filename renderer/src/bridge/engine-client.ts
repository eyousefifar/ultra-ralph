import { BridgeError, errorText } from "./errors";
import { EngineEventsSocket } from "./engine-events";
import { EnginePtySocket } from "./engine-pty";
import {
  normalizeEngineInfo,
  sameEngineInfo,
  type EngineClientOptions,
  type EngineInfo,
  type EngineRole,
  type RpcOptions,
} from "./engine-types";

export { BridgeError } from "./errors";
export { normalizeEngineInfo } from "./engine-types";
export type { EngineClientOptions, EngineInfo, EngineRole, RpcOptions } from "./engine-types";

type Unsubscribe = () => void;

/**
 * Loopback engine transport: HTTP RPC (`/v1/rpc`) plus the events and PTY
 * WebSockets (`/v1/events`, `/v1/pty`). Bearer tokens stay in memory and only
 * ride the Authorization header or the first-frame hello — never URLs/logs.
 */
export class EngineClient {
  private info: Record<EngineRole, EngineInfo | null>;
  private readonly fetchImpl?: typeof fetch;
  private readonly wsImpl: typeof WebSocket | null | undefined;
  private readonly reconnectDefault: boolean;
  private readonly defaultTimeoutMs: number;
  private stopped = false;
  private disposed = false;
  private idSeq = 1;
  private readonly listeners = new Map<string, Set<(params: unknown) => void>>();
  private readonly lostListeners = new Set<() => void>();
  private readonly events: EngineEventsSocket;
  private readonly pty: EnginePtySocket;

  constructor(options: EngineClientOptions = {}) {
    this.info = {
      run: normalizeEngineInfo(options.run),
      memory: normalizeEngineInfo(options.memory),
    };
    this.fetchImpl = options.fetchImpl;
    this.wsImpl = options.webSocketImpl;
    this.reconnectDefault = options.reconnect ?? true;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30_000;
    const deps = {
      getInfo: () => this.info.run,
      isStopped: () => this.stopped,
      isDisposed: () => this.disposed,
      nextId: () => this.nextId(),
      socketCtor: () => this.socketCtor(),
      reconnect: this.reconnectDefault,
      emit: (method: string, params: unknown) => this.emit(method, params),
    };
    this.events = new EngineEventsSocket({
      ...deps,
      onConnectionLost: () => this.notifyConnectionLost(),
    });
    this.pty = new EnginePtySocket(deps);
  }

  hasRole(role: EngineRole): boolean {
    return this.info[role] !== null;
  }

  engineInfo(role: EngineRole): EngineInfo | null {
    return this.info[role];
  }

  subscribe(method: string, listener: (params: unknown) => void): Unsubscribe {
    let set = this.listeners.get(method);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(method, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set !== undefined && set.size === 0) this.listeners.delete(method);
    };
  }

  on(method: string, listener: (params: unknown) => void): Unsubscribe {
    return this.subscribe(method, listener);
  }

  onConnectionLost(listener: () => void): Unsubscribe {
    this.lostListeners.add(listener);
    return () => {
      this.lostListeners.delete(listener);
    };
  }

  setEngineInfo(role: EngineRole, raw: EngineInfo | null): void {
    const next = normalizeEngineInfo(raw);
    if (role === "memory") {
      this.info.memory = next;
      return;
    }
    const previous = this.info.run;
    if (sameEngineInfo(previous, next)) {
      if (next !== null && !this.stopped && !this.disposed) this.start();
      return;
    }
    this.events.close();
    this.events.clearTimer();
    this.events.resetState();
    this.pty.close();
    this.pty.clearTimer();
    this.pty.resetAll(true);
    this.info.run = next;
    if (next !== null && !this.stopped && !this.disposed) this.start();
  }

  setStopped(stopped: boolean): void {
    if (this.stopped === stopped) {
      if (!stopped) this.start();
      return;
    }
    this.stopped = stopped;
    if (stopped) {
      this.events.close();
      this.events.clearTimer();
      this.events.resetState();
      this.pty.close();
      this.pty.clearTimer();
      this.pty.resetAll();
    } else {
      this.start();
    }
  }

  stop(): void {
    this.setStopped(true);
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
    this.info = { run: null, memory: null };
    this.listeners.clear();
    this.lostListeners.clear();
  }

  start(): void {
    if (this.disposed || this.stopped || this.info.run === null) return;
    this.events.start();
    this.pty.start();
  }

  async rpc<T = unknown>(role: EngineRole, method: string, params?: unknown, options?: RpcOptions): Promise<T> {
    const info = this.info[role];
    if (info === null) throw new BridgeError(`engine ${role} is not available`, "engine_unavailable");
    const fetchFn = this.fetchImpl ?? (typeof fetch !== "undefined" ? fetch.bind(globalThis) : null);
    if (fetchFn === null) throw new BridgeError("fetch is unavailable", "engine_unavailable");
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;
    let body: string;
    try {
      body = JSON.stringify({ id: this.nextId(), method, params });
    } catch (error) {
      throw new BridgeError(errorText(error, "could not encode engine request"), "invalid_request");
    }
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller?.abort();
        reject(new BridgeError(`engine ${role} ${method} timed out`, "timeout"));
      }, timeoutMs);
      (timer as unknown as { unref?: () => void }).unref?.();
    });
    const init: RequestInit = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${info.token}`,
      },
      body,
      ...(controller !== null ? { signal: controller.signal } : {}),
    };
    try {
      const url = `http://127.0.0.1:${info.port}/v1/rpc`;
      const responsePromise = Promise.resolve().then(() => fetchFn(url, init));
      const response = await Promise.race([responsePromise, timeout]);
      const jsonPromise = Promise.resolve()
        .then(() => response.json())
        .catch(() => null);
      const parsed = await Promise.race([jsonPromise, timeout]);
      if (!response.ok) throw BridgeError.from(parsed, response.status);
      if (parsed === null || typeof parsed !== "object") {
        throw new BridgeError("invalid engine response envelope", "invalid_response");
      }
      const record = parsed as Record<string, unknown>;
      if ("error" in record && record.error !== undefined && record.error !== null) {
        throw BridgeError.from(record, response.status);
      }
      if (!("result" in record)) {
        throw new BridgeError("engine response is missing result", "invalid_response");
      }
      return record.result as T;
    } catch (error) {
      if (error instanceof BridgeError) throw error;
      throw new BridgeError(errorText(error), "network_error");
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  ptyAttach(sessionId: string): void {
    this.pty.attach(sessionId);
  }

  ptyDetach(sessionId: string, token: string): void {
    this.pty.detach(sessionId, token);
  }

  ptyWrite(sessionId: string, bytes: Uint8Array): void {
    this.pty.write(sessionId, bytes);
  }

  ptyResize(sessionId: string, cols: number, rows: number): void {
    this.pty.resize(sessionId, cols, rows);
  }

  ptyAck(sessionId: string, bytes: number): void {
    this.pty.ack(sessionId, bytes);
  }

  ptyKill(sessionId: string): void {
    this.pty.kill(sessionId);
  }

  private nextId(): number {
    const id = this.idSeq;
    this.idSeq += 1;
    return id;
  }

  private socketCtor(): typeof WebSocket | null {
    if (this.wsImpl !== undefined) return this.wsImpl;
    return typeof WebSocket !== "undefined" ? WebSocket : null;
  }

  private emit(method: string, params: unknown): void {
    const set = this.listeners.get(method);
    if (set === undefined) return;
    for (const listener of [...set]) {
      try {
        listener(params);
      } catch (error) {
        console.error(`[bridge] event listener failed (${method}):`, error);
      }
    }
  }

  private notifyConnectionLost(): void {
    for (const listener of [...this.lostListeners]) {
      try {
        listener();
      } catch {
        /* listener errors must not break reconnect */
      }
    }
  }
}
