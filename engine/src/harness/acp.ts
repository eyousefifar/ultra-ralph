import type { ChildProcess } from "node:child_process";
import { HarnessTurnError } from "./spawn";

interface Rpc {
  jsonrpc?: string;
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { message?: string };
}

export interface AcpSession {
  request(method: string, params: unknown, timeoutMs: number): Promise<unknown>;
  close(): void;
}

/**
 * Newline-delimited JSON-RPC, the framing ACP uses on stdio.
 * Notifications are read while a request is in flight.
 */
export function attachAcp(
  child: ChildProcess,
  onText: (text: string) => void,
  onRequest: (method: string, params: unknown) => unknown,
): AcpSession {
  let buf = "";
  let next = 1;
  let failed: Error | null = null;
  const pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();

  const failAll = (err: Error): void => {
    if (!failed) failed = err;
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
    pending.clear();
  };

  const send = (payload: unknown): boolean => {
    if (failed) return false;
    const stdin = child.stdin;
    if (stdin === null || stdin.destroyed || !stdin.writable) {
      failAll(new HarnessTurnError("the CLI input is closed"));
      return false;
    }
    try {
      stdin.write(`${JSON.stringify(payload)}\n`);
      return true;
    } catch {
      failAll(new HarnessTurnError("the CLI input is closed"));
      return false;
    }
  };

  const reply = (id: number, result: unknown): void => {
    send({ jsonrpc: "2.0", id, result });
  };

  const handle = (msg: Rpc): void => {
    if (typeof msg.method === "string" && typeof msg.id === "number") {
      try {
        reply(msg.id, onRequest(msg.method, msg.params));
      } catch (err) {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32603, message: err instanceof Error ? err.message : "request failed" },
        });
      }
      return;
    }
    if (typeof msg.id === "number" && pending.has(msg.id)) {
      const waiter = pending.get(msg.id)!;
      pending.delete(msg.id);
      clearTimeout(waiter.timer);
      if (msg.error) waiter.reject(new HarnessTurnError(msg.error.message || "ACP request failed"));
      else waiter.resolve(msg.result);
      return;
    }
    const text = chunkText(msg);
    if (text) onText(text);
  };

  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    buf += chunk;
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      nl = buf.indexOf("\n");
      if (line === "") continue;
      try {
        handle(JSON.parse(line) as Rpc);
      } catch {
        /* a non-JSON line is not a turn result */
      }
    }
  });
  child.on("exit", () => failAll(new HarnessTurnError("the CLI exited before the turn finished")));
  child.on("error", () => failAll(new HarnessTurnError("the CLI could not be started")));

  return {
    request(method, params, timeoutMs) {
      if (failed) return Promise.reject(failed);
      const id = next;
      next += 1;
      if (!send({ jsonrpc: "2.0", id, method, params })) {
        return Promise.reject(failed ?? new HarnessTurnError("the CLI input is closed"));
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new HarnessTurnError(`${method} timed out`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
      });
    },
    close() {
      failAll(new HarnessTurnError("the turn was closed"));
    },
  };
}

function chunkText(msg: Rpc): string {
  if (msg.method !== "session/update" || !msg.params || typeof msg.params !== "object") return "";
  const update = (
    msg.params as {
      update?: {
        sessionUpdate?: string;
        content?: { type?: string; text?: string };
      };
    }
  ).update;
  if (update?.sessionUpdate !== "agent_message_chunk") return "";
  if (update.content?.type !== "text") return "";
  return update.content.text ?? "";
}

export function permissionResult(
  params: unknown,
  access: "read" | "write",
): { outcome: { outcome: string; optionId?: string } } {
  if (access === "read") return { outcome: { outcome: "cancelled" } };
  const options =
    params && typeof params === "object" && Array.isArray((params as { options?: unknown }).options)
      ? (params as { options: Array<{ optionId?: string; kind?: string }> }).options
      : [];
  const allow = options.find((option) => option.kind === "allow_once" && option.optionId);
  if (!allow?.optionId) return { outcome: { outcome: "cancelled" } };
  return { outcome: { outcome: "selected", optionId: allow.optionId } };
}
