import fs from "node:fs";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { bundledWorkflowsRoot } from "../assets";
import { expectValue } from "../protocol/errors";
import type { EngineContext, EngineModule, MethodHandler } from "../protocol/types";
import type { UiHost } from "../ui-host/tool-server";
import {
  WorkflowArtifactRequest,
  WorkflowInstallRequest,
  WorkflowRunIdRequest,
  WorkflowStartRequest,
  WorkflowUninstallRequest,
  type WorkflowGateRequestT,
  type WorkflowStartRequestT,
  type WorkflowTransportT,
} from "@shared/contracts/workflow-ipc";
import {
  WorkflowExportRpc,
  WorkflowGateRpc,
  WorkflowInstallArchiveRpc,
  WorkflowInstallLocalRpc,
  WorkflowStartRpc,
} from "@shared/contracts/engine";
import { WorkflowService } from "./service";

export interface WorkflowModuleDeps {
  dataDir: string;
  workflowsRoot?: string | null;
  env?: Record<string, string | undefined>;
  ui?: { host(): UiHost | null };
}

const EmptyParams = Type.Object({}, { additionalProperties: false });
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;

function reasonOf(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message.trim() : "";
  return (message === "" ? fallback : message).slice(0, 400);
}

function failure(reason: string): { ok: false; reason: string } {
  return {
    ok: false,
    reason: reason.slice(0, 400) || "workflow request failed",
  };
}

/** Resolve the default transport from engine env. Fake is always used in tests. */
export function resolveWorkflowTransport(env: Record<string, string | undefined>): WorkflowTransportT {
  if (env.ULTRA_WORKFLOW_FAKE === "1") return "fake";
  if (env.ULTRA_WORKFLOW_FAKE === "0") return "live";
  return env.ULTRA_TEST === "1" ? "fake" : "live";
}

function plainDirectoryReason(dir: string): string | null {
  try {
    const stat = fs.lstatSync(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return "selected path is not a directory";
    const real = fs.realpathSync(dir);
    const realStat = fs.lstatSync(real);
    if (!realStat.isDirectory()) return "selected path is not a directory";
    return null;
  } catch {
    return "selected directory cannot be read";
  }
}

export function createWorkflowModule(deps: WorkflowModuleDeps): EngineModule {
  const env = deps.env ?? process.env;
  const bundledRoot = bundledWorkflowsRoot(deps.workflowsRoot ?? null);
  let ctxRef: EngineContext | null = null;
  let service: WorkflowService | null = null;

  const ensureService = (ctx?: EngineContext): WorkflowService => {
    if (ctx !== undefined) ctxRef = ctx;
    if (service !== null) return service;
    service = new WorkflowService({
      dataDir: deps.dataDir,
      bundledRoot,
      defaultTransport: () => resolveWorkflowTransport(env),
      broadcast: (notice) => {
        ctxRef?.notify("workflow.event", notice);
      },
      ...(deps.ui === undefined ? {} : { ui: deps.ui }),
      env,
    });
    return service;
  };

  const methods: Record<string, MethodHandler> = {
    "workflow.catalog": (params, ctx) => {
      expectValue(EmptyParams, params ?? {}, "workflow.catalog");
      return ensureService(ctx).catalog();
    },
  };

  methods["workflow.install"] = async (params, ctx) => {
    if (!Value.Check(WorkflowInstallRequest, params)) return failure("invalid install request");
    try {
      const result = await ensureService(ctx).installCatalog(params.id, params.version);
      return result.ok ? { ok: true, item: result.item } : failure(result.reason);
    } catch (error) {
      return failure(reasonOf(error, "workflow could not be installed"));
    }
  };

  methods["workflow.installLocal"] = async (params, ctx) => {
    if (!Value.Check(WorkflowInstallLocalRpc, params)) return failure("invalid local install request");
    const dirReason = plainDirectoryReason(params.dir);
    if (dirReason !== null) return failure(dirReason);
    try {
      const result = await ensureService(ctx).installLocalDirectory(params.dir);
      return result.ok ? { ok: true, item: result.item } : failure(result.reason);
    } catch (error) {
      return failure(reasonOf(error, "workflow could not be installed"));
    }
  };

  methods["workflow.installArchive"] = async (params, ctx) => {
    if (!Value.Check(WorkflowInstallArchiveRpc, params)) return failure("invalid archive install request");
    let bytes: Uint8Array;
    try {
      const stat = fs.lstatSync(params.path);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size <= 0 || stat.size > MAX_ARCHIVE_BYTES) {
        return failure("release file is missing, empty, or too large");
      }
      bytes = new Uint8Array(fs.readFileSync(params.path));
    } catch {
      return failure("release file could not be read");
    }
    try {
      const result = await ensureService(ctx).installSignedArchive(bytes);
      return result.ok ? { ok: true, item: result.item } : failure(result.reason);
    } catch (error) {
      return failure(reasonOf(error, "workflow could not be installed"));
    }
  };

  methods["workflow.uninstall"] = (params, ctx) => {
    if (!Value.Check(WorkflowUninstallRequest, params)) return failure("invalid uninstall request");
    try {
      const result = ensureService(ctx).uninstall(params.id, params.version);
      return result.ok ? { ok: true } : failure(result.reason);
    } catch (error) {
      return failure(reasonOf(error, "workflow could not be uninstalled"));
    }
  };

  methods["workflow.start"] = (params, ctx) => {
    if (!Value.Check(WorkflowStartRpc, params)) return failure("invalid run request");
    if (!Value.Check(WorkflowStartRequest, params)) return failure("invalid run request");
    try {
      const request = params as unknown as WorkflowStartRequestT;
      return ensureService(ctx).start(request);
    } catch (error) {
      return failure(reasonOf(error, "run could not start"));
    }
  };

  methods["workflow.gate"] = (params, ctx) => {
    if (!Value.Check(WorkflowGateRpc, params)) return failure("invalid gate submission");
    try {
      const result = ensureService(ctx).gate(params as unknown as WorkflowGateRequestT);
      return result.ok ? { ok: true } : failure(result.reason);
    } catch (error) {
      return failure(reasonOf(error, "gate could not be submitted"));
    }
  };

  methods["workflow.cancel"] = (params, ctx) => {
    if (!Value.Check(WorkflowRunIdRequest, params)) return failure("invalid cancel request");
    try {
      const result = ensureService(ctx).cancel(params.runId);
      return result.ok ? { ok: true } : failure(result.reason);
    } catch (error) {
      return failure(reasonOf(error, "run could not be cancelled"));
    }
  };

  methods["workflow.get"] = (params, ctx) => {
    if (!Value.Check(WorkflowRunIdRequest, params)) return failure("invalid run request");
    try {
      return ensureService(ctx).get(params.runId);
    } catch (error) {
      return failure(reasonOf(error, "run could not be read"));
    }
  };

  methods["workflow.readArtifact"] = (params, ctx) => {
    if (!Value.Check(WorkflowArtifactRequest, params)) return failure("invalid artifact request");
    try {
      return ensureService(ctx).readArtifact(params.runId, params.name);
    } catch (error) {
      return failure(reasonOf(error, "artifact could not be read"));
    }
  };

  methods["workflow.exportArtifact"] = (params, ctx) => {
    if (!Value.Check(WorkflowExportRpc, params)) return failure("invalid export request");
    if (params.destination === "" || params.destination.includes("\0")) {
      return failure("artifact destination is invalid");
    }
    try {
      const result = ensureService(ctx).exportArtifact(params.runId, params.name, params.destination);
      return result.ok ? { ok: true } : failure(result.reason);
    } catch (error) {
      return failure(reasonOf(error, "artifact could not be exported"));
    }
  };

  return {
    methods,
    start(ctx) {
      ensureService(ctx);
    },
    async stop() {
      if (service !== null) await service.stop();
    },
    health() {
      return { activeWorkflowRuns: service?.activeRunCount() ?? 0 };
    },
  };
}

/** Re-exported for tests and the workflow CLI. */
export { WorkflowService } from "./service";
export { WorkflowLibrary } from "./library";
export { WorkflowHost } from "./host";
export { WorkflowRuntime } from "./runtime";
