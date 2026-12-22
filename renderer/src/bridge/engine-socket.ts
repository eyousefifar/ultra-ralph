import { isJsdom, type EngineInfo } from "./engine-types";

export interface EngineSocketDeps {
  getInfo: () => EngineInfo | null;
  isStopped: () => boolean;
  isDisposed: () => boolean;
  nextId: () => number;
  socketCtor: () => typeof WebSocket | null;
  reconnect: boolean;
  emit: (method: string, params: unknown) => void;
}

/**
 * Shared loopback WebSocket lifecycle for `/v1/events` and `/v1/pty`:
 * first-frame hello auth, reconnect backoff (250 ms exponential capped at 2 s)
 * and timer/socket cleanup. Tokens only ride the hello frame, never the URL.
 */
export abstract class EngineSocket {
  protected ws: WebSocket | null = null;
  protected authed = false;
  protected helloId: number | null = null;
  protected attempt = 0;
  protected hadConnection = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private helloTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    protected readonly deps: EngineSocketDeps,
    private readonly path: "events" | "pty",
  ) {}

  start(): void {
    if (this.deps.isDisposed() || this.deps.isStopped()) return;
    if (this.ws !== null || this.timer !== null) return;
    if (this.deps.getInfo() === null) return;
    this.open();
  }

  close(): void {
    this.clearTimer();
    this.clearHelloTimer();
    const ws = this.ws;
    this.ws = null;
    this.authed = false;
    this.helloId = null;
    this.onConnectionReset();
    if (ws !== null) {
      try {
        ws.close();
      } catch {
        /* already closed */
      }
    }
  }

  clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private clearHelloTimer(): void {
    if (this.helloTimer !== null) clearTimeout(this.helloTimer);
    this.helloTimer = null;
  }

  resetState(): void {
    this.attempt = 0;
    this.hadConnection = false;
  }

  protected helloParams(info: EngineInfo): Record<string, unknown> {
    return { token: info.token, protocol: 1, client: "renderer" };
  }

  /** Clear per-connection mappings; called for explicit close and socket loss. */
  protected onConnectionReset(): void {}

  protected onAuthed(_ws: WebSocket): void {}

  protected onAuthenticatedClose(): void {}

  protected abstract handleMessage(ws: WebSocket, data: unknown): void;

  protected sendJson(payload: unknown): boolean {
    if (!this.authed || this.ws === null) return false;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  protected handleHelloResult(ws: WebSocket, message: Record<string, unknown>): void {
    this.helloId = null;
    this.clearHelloTimer();
    const result = message.result;
    const ok =
      !("error" in message && message.error !== undefined && message.error !== null) &&
      result !== null &&
      typeof result === "object" &&
      (result as { ok?: unknown }).ok === true &&
      (result as { protocol?: unknown }).protocol === 1;
    if (!ok) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      return;
    }
    this.authed = true;
    this.attempt = 0;
    this.hadConnection = true;
    this.onAuthed(ws);
  }

  private open(): void {
    if (this.ws !== null || this.timer !== null) return;
    const info = this.deps.getInfo();
    const Ctor = this.deps.socketCtor();
    if (info === null || Ctor === null) return;
    let ws: WebSocket;
    try {
      ws = new Ctor(`ws://127.0.0.1:${info.port}/v1/${this.path}`);
    } catch {
      this.schedule();
      return;
    }
    try {
      ws.binaryType = "arraybuffer";
    } catch {
      /* fake sockets may be frozen */
    }
    this.ws = ws;
    this.authed = false;
    this.helloId = null;
    this.onConnectionReset();
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.sendHello(ws, info);
    };
    ws.onmessage = (event: MessageEvent) => {
      if (this.ws !== ws) return;
      this.handleMessage(ws, event.data);
    };
    ws.onerror = () => {
      /* onclose carries the reconnect decision */
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.handleClose();
    };
  }

  private sendHello(ws: WebSocket, info: EngineInfo): void {
    const id = this.deps.nextId();
    this.helloId = id;
    this.clearHelloTimer();
    const timer = setTimeout(() => {
      this.helloTimer = null;
      if (this.ws !== ws || this.authed) return;
      try {
        ws.close();
      } catch {
        /* already closed */
      }
    }, 5_000);
    (timer as unknown as { unref?: () => void }).unref?.();
    this.helloTimer = timer;
    try {
      ws.send(JSON.stringify({ id, method: "hello", params: this.helloParams(info) }));
    } catch {
      this.clearHelloTimer();
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
  }

  private handleClose(): void {
    this.ws = null;
    this.clearHelloTimer();
    const wasAuthed = this.authed;
    this.authed = false;
    this.helloId = null;
    this.onConnectionReset();
    if (wasAuthed && this.hadConnection) this.onAuthenticatedClose();
    this.schedule();
  }

  private schedule(): void {
    if (!this.deps.reconnect || this.deps.isStopped() || this.deps.isDisposed()) return;
    if (isJsdom() && !this.hadConnection) return;
    if (this.deps.getInfo() === null || this.timer !== null) return;
    const delay = Math.min(250 * 2 ** this.attempt, 2000);
    this.attempt += 1;
    const timer = setTimeout(() => {
      this.timer = null;
      if (this.deps.isStopped() || this.deps.isDisposed()) return;
      this.open();
    }, delay);
    (timer as unknown as { unref?: () => void }).unref?.();
    this.timer = timer;
  }
}
