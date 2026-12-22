/** Shared engine protocol types (server-side). */

export type EngineRole = "run" | "memory";

export interface ClientConnection {
  /** Numeric per-process connection id (stable for this socket). */
  readonly id: number;
  readonly kind: "http" | "events" | "pty";
  sendText(payload: unknown): void;
  sendBinary(bytes: Uint8Array): void;
  close(code?: number, reason?: string): void;
}

export interface EngineContext {
  readonly role: EngineRole;
  readonly dataDir: string;
  readonly env: Record<string, string | undefined>;
  readonly version: string;
  /** Broadcast a sequenced notification on `/v1/events`. */
  notify(method: string, params: unknown): void;
  /** Broadcast a plain notification on `/v1/pty` text connections. */
  notifyPty(method: string, params: unknown): void;
}

export type MethodHandler = (params: unknown, ctx: EngineContext, conn: ClientConnection) => unknown | Promise<unknown>;

export interface EngineModule {
  readonly methods?: Record<string, MethodHandler>;
  start?(ctx: EngineContext): Promise<void> | void;
  stop?(ctx: EngineContext): Promise<void> | void;
  health?(ctx: EngineContext): Record<string, unknown> | Promise<Record<string, unknown>>;
  /** Raw binary frame received from an authenticated `/v1/pty` socket. */
  ptyBinary?(bytes: Uint8Array, ctx: EngineContext, conn: ClientConnection): void;
  connectionClosed?(conn: ClientConnection, ctx: EngineContext): void;
}

export class ProtocolError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ProtocolError";
    this.code = code;
  }
}

export interface ProtocolServerOptions {
  role: EngineRole;
  dataDir: string;
  env?: Record<string, string | undefined>;
  version?: string;
  token?: string;
  modules: EngineModule[];
  onShutdown?: () => void;
}

export interface ProtocolServerHandle {
  readonly role: EngineRole;
  readonly port: number;
  readonly token: string;
  readonly protocol: 1;
  readonly pid: number;
  readonly url: string;
  shutdown(): Promise<void>;
}
