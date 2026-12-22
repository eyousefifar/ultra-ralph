export type EngineRole = "run" | "memory";

export interface EngineInfo {
  port: number;
  token: string;
  protocol?: number;
  pid?: number;
}

export interface RpcOptions {
  timeoutMs?: number;
}

export interface EngineClientOptions {
  run?: EngineInfo | null;
  memory?: EngineInfo | null;
  fetchImpl?: typeof fetch;
  /** Override WebSocket constructor (tests). `null` disables WS connects. */
  webSocketImpl?: typeof WebSocket | null;
  /** Defaults to true outside jsdom; jsdom tests do not spin reconnect loops. */
  reconnect?: boolean;
  defaultTimeoutMs?: number;
}

export function isJsdom(): boolean {
  return typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent ?? "");
}

export function normalizeEngineInfo(raw: unknown): EngineInfo | null {
  if (raw === null || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const port = record.port;
  const token = record.token;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (typeof token !== "string" || token === "") return null;
  const protocol = typeof record.protocol === "number" ? record.protocol : 1;
  const pid = typeof record.pid === "number" ? record.pid : undefined;
  return { port, token, protocol, ...(pid !== undefined ? { pid } : {}) };
}

export function sameEngineInfo(a: EngineInfo | null, b: EngineInfo | null): boolean {
  if (a === null || b === null) return a === b;
  return a.port === b.port && a.token === b.token && a.pid === b.pid;
}
