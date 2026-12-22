import fs from "node:fs";
import { Value } from "@sinclair/typebox/value";
import { RunAckRpc, RunCancelRpc, RunStartRpc, type RunStartRpcT } from "@shared/contracts/engine";
import { HostErrorNotice, type StartRunRequestT } from "@shared/contracts/protocol";
import { RunEvent } from "@shared/contracts/run";
import type { RunEngine } from "@shared/run-host/run-engine";
import { fixturePath } from "../assets";
import { isSafeGraphName } from "../fs/paths";
import { expectValue } from "../protocol/errors";
import type { EngineContext, EngineModule } from "../protocol/types";
import type { PtyModule } from "../pty";
import { beginGraphRun, type BeginGraphRun } from "./start-run";

export interface RunModuleDeps {
  pty: PtyModule;
  env?: Record<string, string | undefined>;
}

const STOP_SETTLE_MS = 3_000;

function parseRunStart(params: unknown): RunStartRpcT {
  return expectValue<RunStartRpcT>(RunStartRpc, params, "run.start");
}

function errorNotice(ctx: EngineContext, message: string): void {
  const text = message.trim().slice(0, 300) || "run failed";
  const notice = { kind: "error" as const, message: text };
  if (Value.Check(HostErrorNotice, notice)) ctx.notify("run.event", notice);
}

function postRunMessage(ctx: EngineContext, message: unknown): void {
  if (Value.Check(RunEvent, message) || Value.Check(HostErrorNotice, message)) {
    ctx.notify("run.event", message);
    return;
  }
  if (message !== null && typeof message === "object" && (message as { kind?: unknown }).kind === "error") {
    const raw = (message as { message?: unknown }).message;
    errorNotice(ctx, typeof raw === "string" ? raw : "run error");
  }
}

function waitBounded(promise: Promise<void>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    promise.then(finish, finish);
  });
}

/**
 * Engine run module (protocol v1). Owns the single active graph run in this
 * process; events are broadcast as `run.event` (RunEvent payloads plus
 * `{kind:'error',message}` notices, matching the legacy renderer channel).
 * A crashed engine never re-posts its in-flight run — state is process-local.
 */
export function createRunModule(deps: RunModuleDeps): EngineModule {
  let current: RunEngine | null = null;
  let currentRunId: string | null = null;
  let active: Promise<void> | null = null;
  let stopping = false;

  return {
    methods: {
      "run.start": async (params, ctx): Promise<{ ok: boolean }> => {
        const req = parseRunStart(params);
        if (stopping) {
          errorNotice(ctx, "engine is shutting down");
          return { ok: false };
        }
        if (req.approved !== true) {
          errorNotice(ctx, "run refused: operator review approval missing");
          return { ok: false };
        }
        if (!isSafeGraphName(req.graphPath)) {
          errorNotice(ctx, "graph file is not in the project");
          return { ok: false };
        }
        let validDir = false;
        try {
          validDir = fs.statSync(req.projectRoot).isDirectory();
        } catch {
          validDir = false;
        }
        if (!validDir) {
          errorNotice(ctx, "Select a project before starting a live run");
          return { ok: false };
        }
        let fixtureFile: string | undefined;
        if (req.transport === "mock") {
          const file = fixturePath(req.fixture ?? "graph-run.json");
          if (!fs.existsSync(file)) {
            errorNotice(ctx, "mock fixture is not available");
            return { ok: false };
          }
          fixtureFile = file;
        }
        if (active !== null || (current !== null && current.stats().status === "running")) {
          errorNotice(ctx, "a run is already active; finish or stop it first");
          return { ok: false };
        }
        let registry;
        try {
          registry = deps.pty.registry();
        } catch {
          errorNotice(ctx, "pty registry is not ready");
          return { ok: false };
        }
        const startReq: StartRunRequestT = {
          kind: "start-run",
          transport: req.transport,
          approved: true,
          projectRoot: req.projectRoot,
          graphFile: req.graphPath,
          ...(fixtureFile !== undefined ? { fixturePath: fixtureFile } : {}),
        };
        const env = deps.env ?? ctx.env;
        let resolveBegun!: (value: BeginGraphRun | null) => void;
        const begunPromise = new Promise<BeginGraphRun | null>((resolve) => {
          resolveBegun = resolve;
        });
        const task = (async () => {
          try {
            const begun = await beginGraphRun(startReq, {
              post: (message) => postRunMessage(ctx, message),
              registry,
              env,
            });
            if (begun === null) {
              resolveBegun(null);
              return;
            }
            current = begun.engine;
            currentRunId = begun.runId;
            resolveBegun(begun);
            if (stopping) begun.engine.cancel();
            await begun.done;
          } catch (error) {
            errorNotice(ctx, error instanceof Error ? error.message : String(error));
            resolveBegun(null);
          } finally {
            active = null;
          }
        })();
        active = task;
        const begun = await begunPromise;
        return { ok: begun !== null };
      },
      "run.ack": (params) => {
        const req = expectValue<{ runId: string; upTo: number }>(RunAckRpc, params, "run.ack");
        current?.ack(req.runId, req.upTo);
        return { ok: true as const };
      },
      "run.cancel": (params) => {
        const req = expectValue<{ runId: string }>(RunCancelRpc, params, "run.cancel");
        if (current !== null && currentRunId === req.runId) current.cancel();
        return { ok: true as const };
      },
    },
    async stop() {
      stopping = true;
      try {
        current?.cancel();
      } catch {
        /* an unsettled engine must not block shutdown */
      }
      if (active !== null) await waitBounded(active, STOP_SETTLE_MS);
      try {
        await deps.pty.registry().killAll();
      } catch {
        /* pty module may already be stopped */
      }
      current = null;
      currentRunId = null;
    },
    health() {
      return {
        runId: currentRunId,
        runStatus: current?.stats().status ?? "idle",
      };
    },
  };
}
