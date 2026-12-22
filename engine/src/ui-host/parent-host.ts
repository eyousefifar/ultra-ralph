import { Value } from "@sinclair/typebox/value";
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
import { UiHostResponse, type UiHostOpT } from "@shared/contracts/ui-ipc";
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

export interface ParentPortLike {
  postMessage(message: unknown): void;
  on(event: "message", listener: (event: { data: unknown }) => void): void;
  off?(event: "message", listener: (event: { data: unknown }) => void): void;
  removeListener?(event: "message", listener: (event: { data: unknown }) => void): void;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Run-host side of the UI host. It forwards to main over `parentPort`; main
 * owns the actual BrowserWindow/WebContentsView. Every request is correlated
 * and timeout-bounded so a dead main process cannot hang a harness turn.
 */
let nextParentReqId = 1;

export class ParentPortUiHost implements UiHost {
  private readonly pending = new Map<number, Pending>();
  private readonly listener = (event: { data: unknown }): void => this.consume(event.data);

  constructor(
    private readonly port: ParentPortLike,
    private readonly timeoutMs = 30_000,
  ) {
    port.on("message", this.listener);
  }

  open(input: UiOpenInputT): Promise<UiOpenResultT> {
    return this.request("open", input, this.timeoutMs);
  }

  update(input: UiUpdateInputT): Promise<{ ok: true }> {
    return this.request("update", input, this.timeoutMs);
  }

  wait(input: UiWaitInputT): Promise<UiWaitResultT> {
    return this.request("wait", input, Math.max(this.timeoutMs, (input.timeoutMs ?? 0) + 5_000));
  }

  screenshot(input: UiScreenshotInputT): Promise<UiScreenshotResultT> {
    return this.request("screenshot", input, this.timeoutMs);
  }

  close(input: UiCloseInputT): Promise<{ ok: true }> {
    return this.request("close", input, this.timeoutMs);
  }

  askUser(input: AskUserInputT): Promise<AskUserResultT> {
    return this.request("ask_user", input, 5 * 60_000);
  }

  renderUi(input: UiRenderInputT): Promise<UiRenderResultT> {
    return this.request("render_ui", input, this.timeoutMs);
  }

  waitUi(input: UiSurfaceWaitInputT): Promise<UiWaitEventT> {
    return this.request("wait_ui", input, Math.max(5_000, (input.timeoutMs ?? 30_000) + 5_000));
  }

  closeUi(input: { surfaceId: string }): Promise<{ ok: true }> {
    return this.request("close_ui", input, this.timeoutMs);
  }

  openExternal(input: OpenExternalInputT): Promise<{ ok: true } | { denied: true }> {
    return this.request("open_external", input, 5 * 60_000);
  }

  dispose(): void {
    if (typeof this.port.off === "function") this.port.off("message", this.listener);
    else if (typeof this.port.removeListener === "function") this.port.removeListener("message", this.listener);
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new UiToolFailure("closed", "ui host closed"));
    }
    this.pending.clear();
  }

  private request<T>(op: UiHostOpT, args: unknown, timeoutMs: number): Promise<T> {
    if (this.pending.size >= 64) {
      return Promise.reject(new UiToolFailure("bad_request", "too many pending UI requests"));
    }
    // Req ids are shared across every host instance on this port so two
    // concurrent workflow runs can never cross-resolve each other's UI calls.
    const reqId = nextParentReqId;
    nextParentReqId += 1;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new UiToolFailure("timeout", `ui ${op} timed out`));
      }, timeoutMs);
      this.pending.set(reqId, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      try {
        this.port.postMessage({ kind: "ui-host-request", reqId, op, args });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(reqId);
        reject(new UiToolFailure("host_error", error instanceof Error ? error.message : "ui host port write failed"));
      }
    });
  }

  private consume(message: unknown): void {
    if (!Value.Check(UiHostResponse, message)) return;
    const waiter = this.pending.get(message.reqId);
    if (!waiter) return;
    this.pending.delete(message.reqId);
    clearTimeout(waiter.timer);
    if (message.error) {
      waiter.reject(new UiToolFailure(message.error.code as UiErrorCodeT, message.error.message));
    } else {
      waiter.resolve(message.result);
    }
  }
}
