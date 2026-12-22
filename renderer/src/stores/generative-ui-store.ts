import { makeAutoObservable, runInAction } from "mobx";
import { Value } from "@sinclair/typebox/value";
import {
  AskUserInput,
  UiRenderInput,
  UiSurfaceSpec,
  surfaceIssues,
  type AskUserInputT,
  type UiRenderInputT,
  type UiSurfaceSpecT,
  type UiWaitEventT,
} from "@shared/contracts/generative-ui";
import { RendererUiRequest, type RendererUiRequestT } from "@shared/contracts/ui-ipc";

export interface UiSurfaceState {
  surfaceId: string;
  spec: UiSurfaceSpecT;
  revision: number;
}

export interface ActiveAsk {
  reqId: number;
  input: AskUserInputT;
}

interface SurfaceWaiter {
  reqId: number;
  timer: ReturnType<typeof setTimeout>;
}

const MAX_QUEUED_EVENTS = 8;
const DEFAULT_WAIT_MS = 30_000;
const MAX_WAIT_MS = 300_000;

function errorOf(code: string, message: string): { code: string; message: string } {
  return { code, message: message.slice(0, 300) };
}

/** Renderer-side host for ask_user and declarative surfaces requested by a
 *  running harness. Main relays requests; this store answers them. */
export class GenerativeUiStore {
  asks: ActiveAsk[] = [];
  surfaces: UiSurfaceState[] = [];
  private readonly waiters = new Map<string, SurfaceWaiter>();
  private readonly queued = new Map<string, UiWaitEventT[]>();
  private nextSurface = 1;
  private attached = false;
  private unsubscribe: (() => void) | null = null;

  constructor() {
    makeAutoObservable(this);
  }

  get activeAsk(): ActiveAsk | null {
    return this.asks[0] ?? null;
  }

  get activeSurfaces(): UiSurfaceState[] {
    return this.surfaces;
  }

  attach(): void {
    if (this.attached) return;
    const api = window.ultra?.ui;
    if (!api) return;
    this.attached = true;
    this.unsubscribe = api.onRequest((raw) => this.handleRequest(raw));
  }

  detach(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.attached = false;
    for (const waiter of this.waiters.values()) clearTimeout(waiter.timer);
    this.waiters.clear();
  }

  private respond(result: unknown, reqId: number): void {
    try {
      window.ultra?.ui?.respond({ reqId, result });
    } catch {
      /* window went away */
    }
  }

  private respondError(reqId: number, code: string, message: string): void {
    try {
      window.ultra?.ui?.respond({ reqId, error: errorOf(code, message) });
    } catch {
      /* window went away */
    }
  }

  private handleRequest(raw: unknown): void {
    if (!Value.Check(RendererUiRequest, raw)) return;
    const request = raw as RendererUiRequestT;
    if (request.op === "ask_user") this.handleAsk(request);
    else if (request.op === "render_ui") this.handleRender(request);
    else if (request.op === "wait_ui") this.handleWait(request);
    else if (request.op === "close_ui") this.handleClose(request);
  }

  private handleAsk(request: RendererUiRequestT): void {
    if (!Value.Check(AskUserInput, request.args)) {
      this.respondError(request.reqId, "bad_request", "invalid ask_user input");
      return;
    }
    if (this.asks.length >= 8) {
      this.respondError(request.reqId, "window_cap", "too many questions are already pending");
      return;
    }
    runInAction(() => {
      this.asks = [...this.asks, { reqId: request.reqId, input: request.args as AskUserInputT }];
    });
  }

  private nextSurfaceId(): string {
    let id = `ui-${this.nextSurface.toString(36)}`;
    this.nextSurface += 1;
    while (this.surfaces.some((surface) => surface.surfaceId === id)) {
      id = `ui-${this.nextSurface.toString(36)}`;
      this.nextSurface += 1;
    }
    return id;
  }

  private handleRender(request: RendererUiRequestT): void {
    if (!Value.Check(UiRenderInput, request.args)) {
      this.respondError(request.reqId, "bad_request", "invalid ui_render input");
      return;
    }
    const input = request.args as UiRenderInputT;
    try {
      if (JSON.stringify(input.spec).length > 300_000) {
        this.respondError(request.reqId, "bad_request", "UI surface spec is too large");
        return;
      }
    } catch {
      this.respondError(request.reqId, "bad_request", "UI surface spec is not serializable");
      return;
    }
    if (!Value.Check(UiSurfaceSpec, input.spec)) {
      this.respondError(request.reqId, "bad_request", "invalid UI surface spec");
      return;
    }
    const issues = surfaceIssues(input.spec);
    if (issues.length > 0) {
      this.respondError(request.reqId, "bad_request", issues[0] as string);
      return;
    }
    let result: { surfaceId: string; revision: number } | null = null;
    runInAction(() => {
      const existingIndex =
        input.surfaceId === undefined
          ? -1
          : this.surfaces.findIndex((surface) => surface.surfaceId === input.surfaceId);
      if (existingIndex !== -1) {
        const existing = this.surfaces[existingIndex] as UiSurfaceState;
        const next = {
          ...existing,
          spec: input.spec as UiSurfaceSpecT,
          revision: existing.revision + 1,
        };
        const copy = [...this.surfaces];
        copy[existingIndex] = next;
        this.surfaces = copy;
        result = { surfaceId: next.surfaceId, revision: next.revision };
        return;
      }
      const surfaceId = input.surfaceId ?? this.nextSurfaceId();
      if (this.surfaces.length >= 4) {
        result = null;
        return;
      }
      const next = {
        surfaceId,
        spec: input.spec as UiSurfaceSpecT,
        revision: 1,
      };
      this.surfaces = [...this.surfaces, next];
      result = { surfaceId, revision: 1 };
    });
    if (result === null) {
      this.respondError(request.reqId, "window_cap", "at most 4 UI surfaces may be open");
      return;
    }
    this.respond(result, request.reqId);
  }

  private handleWait(request: RendererUiRequestT): void {
    const args = request.args as {
      surfaceId?: unknown;
      timeoutMs?: unknown;
    } | null;
    if (args === null || typeof args !== "object" || typeof args.surfaceId !== "string") {
      this.respondError(request.reqId, "bad_request", "invalid ui_wait_surface input");
      return;
    }
    const surfaceId = args.surfaceId;
    if (!this.surfaces.some((surface) => surface.surfaceId === surfaceId)) {
      this.respondError(request.reqId, "not_found", `surface ${surfaceId} is not open`);
      return;
    }
    const queue = this.queued.get(surfaceId);
    if (queue !== undefined && queue.length > 0) {
      const event = queue.shift() as UiWaitEventT;
      if (queue.length === 0) this.queued.delete(surfaceId);
      this.respond(event, request.reqId);
      return;
    }
    if (this.waiters.has(surfaceId)) {
      this.respondError(request.reqId, "bad_request", "a wait is already pending for this surface");
      return;
    }
    const requested =
      typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs)
        ? Math.max(1, Math.min(Math.round(args.timeoutMs), MAX_WAIT_MS))
        : DEFAULT_WAIT_MS;
    const timer = setTimeout(() => {
      const current = this.waiters.get(surfaceId);
      if (current === undefined || current.reqId !== request.reqId) return;
      this.waiters.delete(surfaceId);
      this.respond({ surfaceId, type: "timeout", at: Date.now() }, request.reqId);
    }, requested);
    this.waiters.set(surfaceId, { reqId: request.reqId, timer });
  }

  private handleClose(request: RendererUiRequestT): void {
    const args = request.args as { surfaceId?: unknown } | null;
    if (args === null || typeof args !== "object" || typeof args.surfaceId !== "string") {
      this.respondError(request.reqId, "bad_request", "invalid ui_close_surface input");
      return;
    }
    const surfaceId = args.surfaceId;
    if (!this.surfaces.some((surface) => surface.surfaceId === surfaceId)) {
      this.respondError(request.reqId, "not_found", `surface ${surfaceId} is not open`);
      return;
    }
    this.removeSurface(surfaceId, true);
    this.respond({ ok: true }, request.reqId);
  }

  private deliverEvent(surfaceId: string, event: UiWaitEventT): void {
    const waiter = this.waiters.get(surfaceId);
    if (waiter !== undefined) {
      clearTimeout(waiter.timer);
      this.waiters.delete(surfaceId);
      this.respond(event, waiter.reqId);
      return;
    }
    const existing = this.queued.get(surfaceId) ?? [];
    const next = [...existing, event].slice(-MAX_QUEUED_EVENTS);
    this.queued.set(surfaceId, next);
  }

  private removeSurface(surfaceId: string, emitClose: boolean): void {
    const waiter = this.waiters.get(surfaceId);
    if (waiter !== undefined) {
      clearTimeout(waiter.timer);
      this.waiters.delete(surfaceId);
      if (emitClose) {
        this.respond({ surfaceId, type: "close", at: Date.now() }, waiter.reqId);
      }
    }
    runInAction(() => {
      this.surfaces = this.surfaces.filter((surface) => surface.surfaceId !== surfaceId);
    });
    this.queued.delete(surfaceId);
  }

  submitAsk(values: Record<string, unknown>): void {
    const current = this.activeAsk;
    if (current === null) return;
    runInAction(() => {
      this.asks = this.asks.slice(1);
    });
    this.respond({ values }, current.reqId);
  }

  dismissAsk(): void {
    const current = this.activeAsk;
    if (current === null) return;
    runInAction(() => {
      this.asks = this.asks.slice(1);
    });
    this.respondError(current.reqId, "closed", "the person dismissed the question");
  }

  dispatchSurfaceAction(surfaceId: string, action: string, values: Record<string, unknown>): void {
    const event: UiWaitEventT = {
      surfaceId,
      type: "action",
      action,
      values,
      at: Date.now(),
    };
    this.deliverEvent(surfaceId, event);
  }

  dismissSurface(surfaceId: string): void {
    this.removeSurface(surfaceId, true);
  }

  /** The owning run settled or was closed: fail pending questions and close all
   *  transient surfaces so a finished run never leaves dead UI on screen. */
  clearForRunEnd(): void {
    for (const ask of this.asks) {
      this.respondError(ask.reqId, "closed", "the run ended before the question was answered");
    }
    for (const [surfaceId, waiter] of this.waiters) {
      clearTimeout(waiter.timer);
      this.respond({ surfaceId, type: "close", at: Date.now() }, waiter.reqId);
    }
    this.waiters.clear();
    this.queued.clear();
    runInAction(() => {
      this.asks = [];
      this.surfaces = [];
    });
  }

  /** Test/reset helper. */
  reset(): void {
    for (const waiter of this.waiters.values()) clearTimeout(waiter.timer);
    this.waiters.clear();
    this.queued.clear();
    this.asks = [];
    this.surfaces = [];
  }
}

export const generativeUiStore = new GenerativeUiStore();
