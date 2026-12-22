import type { TestShell } from "./tauri";

export class NoopWebSocket {
  binaryType = "blob";
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  constructor(readonly url: string) {}
  send(_data: unknown): void {}
  close(): void {
    this.readyState = 3;
  }
}

export function stubWebSocket(): void {
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = NoopWebSocket;
}

export function restoreWebSocket(original: unknown): void {
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = original;
}

export interface ShellOptions {
  flags?: unknown;
  dark?: boolean;
  prefs?: unknown;
  prefsLoadError?: string;
  saveError?: string;
  flushResult?: boolean;
  pickDir?: string | null;
  openRecent?: string | null;
  extra?: Record<string, (args?: Record<string, unknown>) => unknown>;
}

export interface ShellCall {
  command: string;
  args?: Record<string, unknown>;
}

export interface ShellStub {
  options: ShellOptions;
  calls: ShellCall[];
  emit(event: string, payload: unknown): void;
  listenerCount(event: string): number;
}

export function installShell(options: ShellOptions = {}): ShellStub {
  const calls: ShellCall[] = [];
  const handlers = new Map<string, Set<(event: unknown) => void>>();
  const invoke = async (command: string, args?: Record<string, unknown>): Promise<unknown> => {
    calls.push({ command, ...(args !== undefined ? { args } : {}) });
    const extra = options.extra?.[command];
    if (extra) return extra(args);
    switch (command) {
      case "shell_flags":
        return (
          options.flags ?? {
            test: false,
            mock: true,
            mockScript: "fixture.json",
            live: true,
          }
        );
      case "appearance_sync":
        return options.dark ?? true;
      case "prefs_load":
        if (options.prefsLoadError) throw new Error(options.prefsLoadError);
        return options.prefs ?? { version: 2, recentProjects: [] };
      case "prefs_save":
        if (options.saveError) throw new Error(options.saveError);
        return undefined;
      case "prefs_flush":
        return options.flushResult ?? true;
      case "pick_directory":
        return options.pickDir ?? null;
      case "open_recent_project":
        return options.openRecent ?? null;
      default:
        return null;
    }
  };
  const listen = (event: string, handler: (raw: unknown) => void): (() => void) => {
    let set = handlers.get(event);
    if (set === undefined) {
      set = new Set();
      handlers.set(event, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  };
  const shell: TestShell = { invoke, listen };
  window.__ULTRA_TEST_SHELL__ = shell;
  return {
    options,
    calls,
    emit(event, payload) {
      for (const handler of [...(handlers.get(event) ?? [])]) handler({ payload });
    },
    listenerCount(event) {
      return handlers.get(event)?.size ?? 0;
    },
  };
}

export type RpcEntry = unknown | ((params: unknown) => unknown) | { __rpcError: { code: string; message: string } };

export interface RpcCall {
  url: string;
  method: string;
  params: unknown;
  authorization: string | null;
  id: number | string;
}

export interface RpcStub {
  calls: RpcCall[];
  results: Record<string, RpcEntry>;
}

export function installRpc(initial: Record<string, RpcEntry> = {}): RpcStub {
  const results: Record<string, RpcEntry> = { ...initial };
  const calls: RpcCall[] = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = JSON.parse(String(init?.body)) as {
      id: number | string;
      method: string;
      params?: unknown;
    };
    calls.push({
      url,
      method: body.method,
      params: body.params,
      authorization: headers.authorization ?? null,
      id: body.id,
    });
    const entry = results[body.method];
    if (entry !== null && typeof entry === "object" && "__rpcError" in entry) {
      return new Response(
        JSON.stringify({
          id: body.id,
          error: (entry as { __rpcError: unknown }).__rpcError,
        }),
        {
          status: 200,
        },
      );
    }
    let result: unknown;
    if (typeof entry === "function") result = await (entry as (params: unknown) => unknown)(body.params);
    else if (entry === undefined) result = null;
    else result = entry;
    return new Response(JSON.stringify({ id: body.id, result }), {
      status: 200,
    });
  };
  (globalThis as unknown as { fetch: typeof fetch }).fetch = fetchImpl as typeof fetch;
  return { calls, results };
}

export function tick(ms = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
