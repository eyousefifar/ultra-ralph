import net from "node:net";
import {
  type UiCloseInputT,
  type UiErrorCodeT,
  type UiOpenInputT,
  type UiOpenResultT,
  type UiScreenshotInputT,
  type UiScreenshotResultT,
  type UiUpdateInputT,
  type UiWaitInputT,
  type UiWaitResultT,
} from "@shared/contracts/ui";
import { UiToolFailure, type UiHost } from "./tool-server";
import type { OpenExternalInputT } from "@shared/contracts/ui";
import type {
  AskUserInputT,
  AskUserResultT,
  UiRenderInputT,
  UiRenderResultT,
  UiWaitEventT,
  UiWaitInputT as UiSurfaceWaitInputT,
} from "@shared/contracts/generative-ui";

interface BrokerReply {
  id?: number | null;
  result?: unknown;
  error?: { code?: string; message?: string };
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/** A UiHost backed by the per-run Unix-socket broker. The stdio bridge uses
 *  this; the broker owns the real window host in the app process. */
export class RemoteUiHost implements UiHost {
  private socket: net.Socket | null = null;
  private connectingSocket: net.Socket | null = null;
  private connecting: Promise<net.Socket> | null = null;
  private disposed = false;
  private buf = "";
  private next = 1;
  private readonly pending = new Map<number, Pending>();

  constructor(
    private readonly socketPath: string,
    private readonly token: string,
  ) {}

  open(input: UiOpenInputT): Promise<UiOpenResultT> {
    return this.request("open", input, 30_000);
  }

  update(input: UiUpdateInputT): Promise<{ ok: true }> {
    return this.request("update", input, 30_000);
  }

  wait(input: UiWaitInputT): Promise<UiWaitResultT> {
    return this.request("wait", input, (input.timeoutMs ?? 300_000) + 5_000);
  }

  screenshot(input: UiScreenshotInputT): Promise<UiScreenshotResultT> {
    return this.request("screenshot", input, 30_000);
  }

  async close(input: UiCloseInputT): Promise<{ ok: true }> {
    return this.request("close", input, 30_000);
  }

  askUser(input: AskUserInputT): Promise<AskUserResultT> {
    return this.request("ask_user", input, 5 * 60_000);
  }

  renderUi(input: UiRenderInputT): Promise<UiRenderResultT> {
    return this.request("render_ui", input, 30_000);
  }

  waitUi(input: UiSurfaceWaitInputT): Promise<UiWaitEventT> {
    return this.request("wait_ui", input, (input.timeoutMs ?? 300_000) + 5_000);
  }

  closeUi(input: { surfaceId: string }): Promise<{ ok: true }> {
    return this.request("close_ui", input, 30_000);
  }

  openExternal(input: OpenExternalInputT): Promise<{ ok: true } | { denied: true }> {
    return this.request("open_external", input, 5 * 60_000);
  }

  /** End the transport. The broker also closes windows when the turn ends. */
  dispose(): void {
    this.disposed = true;
    this.connectingSocket?.destroy();
    this.connectingSocket = null;
    this.connecting = null;
    this.socket?.end();
    this.socket = null;
    this.failAll(new UiToolFailure("closed", "ui bridge closed"));
  }

  private request<T>(op: string, args: unknown, timeoutMs: number): Promise<T> {
    if (this.disposed) return Promise.reject(new UiToolFailure("closed", "ui bridge closed"));
    return this.connect().then(
      (socket) =>
        new Promise<T>((resolve, reject) => {
          const id = this.next;
          this.next += 1;
          const timer = setTimeout(() => {
            this.pending.delete(id);
            reject(new UiToolFailure("timeout", `${op} timed out`));
          }, timeoutMs);
          this.pending.set(id, {
            resolve: (value) => resolve(value as T),
            reject,
            timer,
          });
          try {
            socket.write(`${JSON.stringify({ id, token: this.token, op, args })}\n`);
          } catch (error) {
            const waiter = this.pending.get(id);
            if (waiter !== undefined) {
              clearTimeout(waiter.timer);
              this.pending.delete(id);
              waiter.reject(
                new UiToolFailure("host_error", error instanceof Error ? error.message : "ui bridge write failed"),
              );
            }
          }
        }),
    );
  }

  private connect(): Promise<net.Socket> {
    if (this.disposed) return Promise.reject(new UiToolFailure("closed", "ui bridge closed"));
    if (this.socket && !this.socket.destroyed) return Promise.resolve(this.socket);
    if (this.connecting) return this.connecting;
    const pending = new Promise<net.Socket>((resolve, reject) => {
      const socket = net.connect(this.socketPath);
      this.connectingSocket = socket;
      socket.setEncoding("utf8");
      socket.once("connect", () => {
        if (this.connectingSocket === socket) this.connectingSocket = null;
        if (this.disposed) {
          socket.destroy();
          reject(new UiToolFailure("closed", "ui bridge closed"));
          return;
        }
        this.socket = socket;
        this.connecting = null;
        resolve(socket);
      });
      socket.on("data", (chunk: string) => this.consume(chunk));
      socket.on("error", (err) => {
        if (this.connectingSocket === socket) this.connectingSocket = null;
        this.connecting = null;
        this.failAll(new UiToolFailure("host_error", err.message));
        reject(new UiToolFailure("host_error", err.message));
      });
      socket.on("close", () => {
        if (this.connectingSocket === socket) this.connectingSocket = null;
        if (this.socket === socket) this.socket = null;
        this.failAll(new UiToolFailure("closed", "ui bridge closed"));
      });
    });
    this.connecting = pending;
    return pending;
  }

  private consume(chunk: string): void {
    this.buf += chunk;
    let nl = this.buf.indexOf("\n");
    while (nl >= 0) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      nl = this.buf.indexOf("\n");
      if (line === "") continue;
      let reply: BrokerReply;
      try {
        reply = JSON.parse(line) as BrokerReply;
      } catch {
        continue;
      }
      if (typeof reply.id !== "number") continue;
      const waiter = this.pending.get(reply.id);
      if (!waiter) continue;
      this.pending.delete(reply.id);
      clearTimeout(waiter.timer);
      if (reply.error) {
        const code = (reply.error.code ?? "host_error") as UiErrorCodeT;
        waiter.reject(new UiToolFailure(code, reply.error.message ?? "ui broker error"));
      } else {
        waiter.resolve(reply.result);
      }
    }
  }

  private failAll(err: Error): void {
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
    this.pending.clear();
  }
}
