import type { Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  AskUserInput,
  UiCloseSurfaceInput,
  UiRenderInput,
  UiWaitInput as UiSurfaceWaitInput,
  surfaceIssues,
  type AskUserInputT,
  type AskUserResultT,
  type UiRenderInputT,
  type UiRenderResultT,
  type UiWaitEventT,
  type UiWaitInputT as UiSurfaceWaitInputT,
} from "@shared/contracts/generative-ui";
import {
  OpenExternalInput,
  UiCloseInput,
  UiOpenInput,
  UiScreenshotInput,
  UiUpdateInput,
  UiWaitInput,
  type OpenExternalInputT,
  type UiCloseInputT,
  type UiOpenInputT,
  type UiOpenResultT,
  type UiScreenshotInputT,
  type UiScreenshotResultT,
  type UiUpdateInputT,
  type UiWaitInputT,
  type UiWaitResultT,
} from "@shared/contracts/ui";
import { RendererUiRequest, type RendererUiRequestT, type RendererUiResponseT } from "@shared/contracts/ui-ipc";
import { UiRespondRpc } from "@shared/contracts/engine";
import type { EngineContext, EngineModule } from "../protocol/types";
import { expectValue } from "../protocol/errors";
import { UiToolFailure, type UiHost } from "./tool-server";

/**
 * Engine UI module (v1).
 *
 * Harness tools `ask_user`, `ui_render`, `ui_wait_surface`, `ui_close_surface`
 * are routed to the renderer as `ui.request` notifications carrying a
 * RendererUiRequest; the renderer answers through the `ui.respond` RPC.
 *
 * v1 decisions: harness-authored HTML windows (`ui_open`/`ui_update`/
 * `ui_wait`/`ui_screenshot`/`ui_close`) are not implemented here and fail with
 * typed `host_error`. `open_external` returns `{denied: true}` until a shell
 * confirmation flow exists. Pending renderer requests are capped and
 * timeout-bounded so a dead renderer cannot hang a harness turn.
 */

export const MAX_PENDING_UI_REQUESTS = 64;
export const UI_REQUEST_TIMEOUT_MS = 30_000;
export const UI_ASK_TIMEOUT_MS = 5 * 60_000;
export const UI_DEFAULT_WAIT_MS = 5 * 60_000;
export const UI_WAIT_GRACE_MS = 5_000;

type UiRequestOp = "ask_user" | "render_ui" | "wait_ui" | "close_ui";

interface PendingRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

function checked<T>(schema: Parameters<typeof Value.Check>[0], value: unknown, op: string): T {
  if (!Value.Check(schema, value)) {
    const first = [...Value.Errors(schema, value)][0];
    const detail = first ? `${first.path || "(root)"} ${first.message}` : "invalid arguments";
    throw new UiToolFailure("bad_request", `${op}: ${detail}`.slice(0, 300));
  }
  return value as T;
}

function windowsUnavailable(): UiToolFailure {
  return new UiToolFailure("host_error", "harness HTML windows are not available in this build");
}

/** UiHost backed by the renderer through engine notifications. */
export class RendererUiHost implements UiHost {
  private nextReqId = 1;
  private readonly pending = new Map<number, PendingRequest>();

  constructor(private readonly notify: (method: string, params: unknown) => void) {}

  get pendingCount(): number {
    return this.pending.size;
  }

  async open(input: UiOpenInputT): Promise<UiOpenResultT> {
    checked<UiOpenInputT>(UiOpenInput, input, "open");
    throw windowsUnavailable();
  }

  async update(input: UiUpdateInputT): Promise<{ ok: true }> {
    checked<UiUpdateInputT>(UiUpdateInput, input, "update");
    throw windowsUnavailable();
  }

  async wait(input: UiWaitInputT): Promise<UiWaitResultT> {
    checked<UiWaitInputT>(UiWaitInput, input, "wait");
    throw windowsUnavailable();
  }

  async screenshot(input: UiScreenshotInputT): Promise<UiScreenshotResultT> {
    checked<UiScreenshotInputT>(UiScreenshotInput, input, "screenshot");
    throw windowsUnavailable();
  }

  async close(input: UiCloseInputT): Promise<{ ok: true }> {
    checked<UiCloseInputT>(UiCloseInput, input, "close");
    throw windowsUnavailable();
  }

  async askUser(input: AskUserInputT): Promise<AskUserResultT> {
    const args = checked<AskUserInputT>(AskUserInput, input, "ask_user");
    return this.request<AskUserResultT>("ask_user", args, UI_ASK_TIMEOUT_MS);
  }

  async renderUi(input: UiRenderInputT): Promise<UiRenderResultT> {
    const args = checked<UiRenderInputT>(UiRenderInput, input, "render_ui");
    let serialized: string;
    try {
      serialized = JSON.stringify(args.spec);
    } catch {
      throw new UiToolFailure("bad_request", "render_ui: UI surface spec is not serializable");
    }
    if (serialized.length > 300_000) {
      throw new UiToolFailure("bad_request", "render_ui: UI surface spec is too large");
    }
    const issues = surfaceIssues(args.spec);
    if (issues.length > 0) {
      throw new UiToolFailure("bad_request", `render_ui: ${issues[0]}`.slice(0, 300));
    }
    return this.request<UiRenderResultT>("render_ui", args, UI_REQUEST_TIMEOUT_MS);
  }

  async waitUi(input: UiSurfaceWaitInputT): Promise<UiWaitEventT> {
    const args = checked<UiSurfaceWaitInputT>(UiSurfaceWaitInput, input, "wait_ui");
    const timeoutMs = (args.timeoutMs ?? UI_DEFAULT_WAIT_MS) + UI_WAIT_GRACE_MS;
    return this.request<UiWaitEventT>("wait_ui", args, timeoutMs);
  }

  async closeUi(input: { surfaceId: string }): Promise<{ ok: true }> {
    const args = checked<{ surfaceId: string }>(UiCloseSurfaceInput, input, "close_ui");
    return this.request<{ ok: true }>("close_ui", args, UI_REQUEST_TIMEOUT_MS);
  }

  async openExternal(input: OpenExternalInputT): Promise<{ ok: true } | { denied: true }> {
    const args = checked<OpenExternalInputT>(OpenExternalInput, input, "open_external");
    let parsed: URL;
    try {
      parsed = new URL(args.url);
    } catch {
      throw new UiToolFailure("bad_request", "open_external: invalid URL");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new UiToolFailure("bad_request", "open_external: only http(s) URLs may be opened");
    }
    // The v1 shell has no native confirmation flow; never open silently.
    return { denied: true };
  }

  /** Resolve or reject the pending request matching a renderer response. */
  respond(response: RendererUiResponseT): void {
    const waiter = this.pending.get(response.reqId);
    if (waiter === undefined) return;
    this.pending.delete(response.reqId);
    clearTimeout(waiter.timer);
    if (response.error !== undefined) {
      waiter.reject(new UiToolFailure(response.error.code, response.error.message));
    } else {
      waiter.resolve(response.result);
    }
  }

  /** Reject every pending request (module stop / renderer unavailable). */
  closeAll(): void {
    const waiters = [...this.pending.values()];
    this.pending.clear();
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(new UiToolFailure("closed", "ui host closed"));
    }
  }

  private request<T>(op: UiRequestOp, args: unknown, timeoutMs: number): Promise<T> {
    if (this.pending.size >= MAX_PENDING_UI_REQUESTS) {
      return Promise.reject(new UiToolFailure("bad_request", "too many pending UI requests"));
    }
    const reqId = this.nextReqId;
    this.nextReqId += 1;
    const request: RendererUiRequestT = {
      kind: "renderer-ui-request",
      reqId,
      op,
      args,
    };
    if (!Value.Check(RendererUiRequest, request)) {
      return Promise.reject(new UiToolFailure("bad_request", "invalid renderer UI request"));
    }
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
        this.notify("ui.request", request);
      } catch (error) {
        this.pending.delete(reqId);
        clearTimeout(timer);
        const message = error instanceof Error ? error.message : "failed to request renderer UI";
        reject(new UiToolFailure("host_error", message.slice(0, 300)));
      }
    });
  }
}

export interface UiModuleDeps {
  dataDir: string;
  env?: Record<string, string | undefined>;
}

export interface UiModuleHandle extends EngineModule {
  host(): UiHost | null;
}

type UiRespondParamsT = Static<typeof UiRespondRpc>;

export function createUiModule(deps: UiModuleDeps): UiModuleHandle {
  void deps;
  let host: RendererUiHost | null = null;
  return {
    methods: {
      "ui.respond": (params: unknown) => {
        const checkedParams = expectValue<UiRespondParamsT>(UiRespondRpc, params, "ui.respond");
        // Unknown/stale request ids are ignored: the renderer may race a
        // timeout or a run teardown and still send its late response.
        host?.respond(checkedParams.response);
        return { ok: true as const };
      },
    },
    start(ctx: EngineContext) {
      host = new RendererUiHost((method, payload) => ctx.notify(method, payload));
    },
    stop() {
      host?.closeAll();
      host = null;
    },
    health() {
      return { uiPending: host?.pendingCount ?? 0 };
    },
    host: () => host,
  };
}
