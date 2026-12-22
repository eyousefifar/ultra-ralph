import type { ChatApi, PreloadApi, StudioApi, UiApi, WorkflowApi } from "@shared/preload-api";
import type {
  WorkflowArtifactResultT,
  WorkflowCatalogResponseT,
  WorkflowInstallResultT,
  WorkflowResultT,
  WorkflowStartResultT,
} from "@shared/contracts/workflow-ipc";
import { errorText } from "./errors";
import type { BridgeRuntime } from "./runtime";
import { invokeSafe } from "./tauri";

const NO_GRAPH = "no graph file is open";

function emptyChatFile(): unknown {
  return {
    version: 1,
    active: "c-new",
    threads: [{ id: "c-new", messages: [] }],
  };
}

function refusalFrom(value: unknown): string | null {
  if (typeof value === "string" && value.trim() !== "") return value;
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.refused === "string" && record.refused !== "") return record.refused;
  if (record.ok === false && typeof record.reason === "string" && record.reason !== "") return record.reason;
  return null;
}

function reasonOf(error: unknown, fallback: string): string {
  return errorText(error, fallback).slice(0, 400);
}

export function buildDocumentApi(runtime: BridgeRuntime): Pick<PreloadApi, "studio" | "chat" | "workflow" | "ui"> {
  const { client, context } = runtime;
  const runRpc = <T>(method: string, params?: unknown): Promise<T> => client.rpc<T>("run", method, params);

  const emitStudioText = (text: string): void => {
    runtime.studio.emit({ kind: "text", text: text.slice(0, 8_000) });
  };
  const emitStudioError = (text: string): void => {
    emitStudioText(text);
    runtime.studio.emit({ kind: "ended" });
  };

  const studio: StudioApi = {
    async read() {
      if (context.projectRoot === null || context.openGraph === null) return { refused: NO_GRAPH };
      try {
        return await runRpc<unknown>("studio.read", {
          projectRoot: context.projectRoot,
        });
      } catch (error) {
        return { refused: reasonOf(error, "studio read failed") };
      }
    },
    write(file) {
      const projectRoot = context.projectRoot;
      if (projectRoot === null || context.openGraph === null) {
        emitStudioText(NO_GRAPH);
        return;
      }
      runtime.enqueueFileWrite(async () => {
        try {
          const result = await runRpc<unknown>("studio.write", {
            projectRoot,
            file,
          });
          const refused = refusalFrom(result);
          if (refused !== null) emitStudioText(refused);
        } catch (error) {
          emitStudioText(reasonOf(error, "studio write failed"));
        }
      });
    },
    session(message) {
      if (context.projectRoot === null) {
        emitStudioError("No project is open. Nothing was written.");
        return;
      }
      void runRpc<unknown>("studio.session", {
        projectRoot: context.projectRoot,
        message,
      })
        .then((result) => {
          const refused = refusalFrom(result);
          if (refused !== null) emitStudioError(refused);
        })
        .catch((error) => {
          emitStudioError(reasonOf(error, "studio session failed"));
        });
    },
    onSession(listener) {
      return runtime.studio.subscribe(listener);
    },
  };

  const emitChatError = (text: string): void => {
    runtime.chat.emit({ kind: "error", text: text.slice(0, 500) });
    runtime.chat.emit({ kind: "ended" });
  };

  const chat: ChatApi = {
    async read() {
      if (context.projectRoot === null || context.openGraph === null) return emptyChatFile();
      try {
        return await runRpc<unknown>("chat.read", {
          projectRoot: context.projectRoot,
        });
      } catch {
        return emptyChatFile();
      }
    },
    write(file) {
      const projectRoot = context.projectRoot;
      if (projectRoot === null || context.openGraph === null) return;
      runtime.enqueueFileWrite(async () => {
        try {
          await runRpc<unknown>("chat.write", {
            projectRoot,
            file,
          });
        } catch {
          /* chat snapshots are best effort */
        }
      });
    },
    turn(message) {
      if (context.projectRoot === null) {
        emitChatError("No project is open. Nothing was written.");
        return;
      }
      void runRpc<unknown>("chat.turn", {
        projectRoot: context.projectRoot,
        message,
      })
        .then((result) => {
          const refused = refusalFrom(result);
          if (refused !== null) emitChatError(refused);
        })
        .catch((error) => {
          emitChatError(reasonOf(error, "chat turn failed"));
        });
    },
    onTurn(listener) {
      return runtime.chat.subscribe(listener);
    },
  };

  const workflow: WorkflowApi = {
    async catalog() {
      try {
        return await runRpc<WorkflowCatalogResponseT>("workflow.catalog", {});
      } catch {
        return { entries: [], installed: [], runs: [] };
      }
    },
    async install(req) {
      try {
        return await runRpc<WorkflowInstallResultT>("workflow.install", req);
      } catch (error) {
        return {
          ok: false as const,
          reason: reasonOf(error, "workflow could not be installed"),
        };
      }
    },
    async installLocalAt(dir) {
      try {
        const trimmed = dir.trim();
        if (trimmed === "") {
          return {
            ok: false as const,
            reason: "workflow folder is required",
          };
        }
        return await runRpc<WorkflowInstallResultT>("workflow.installLocal", {
          dir: trimmed,
        });
      } catch (error) {
        return {
          ok: false as const,
          reason: reasonOf(error, "workflow could not be installed"),
        };
      }
    },
    async installLocal() {
      try {
        const dir = await invokeSafe<unknown>("pick_directory", {
          title: "Install workflow package folder",
          remember: false,
        });
        if (typeof dir !== "string" || dir.trim() === "") return { cancelled: true as const };
        return await runRpc<WorkflowInstallResultT>("workflow.installLocal", {
          dir,
        });
      } catch (error) {
        return {
          ok: false as const,
          reason: reasonOf(error, "workflow could not be installed"),
        };
      }
    },
    async installArchive() {
      try {
        const path = await invokeSafe<unknown>("pick_file", {
          title: "Install signed workflow release",
          extensions: ["ultra"],
        });
        if (typeof path !== "string" || path.trim() === "") return { cancelled: true as const };
        return await runRpc<WorkflowInstallResultT>("workflow.installArchive", {
          path,
        });
      } catch (error) {
        return {
          ok: false as const,
          reason: reasonOf(error, "workflow could not be installed"),
        };
      }
    },
    async uninstall(req) {
      try {
        return await runRpc<{ ok: true } | { ok: false; reason: string }>("workflow.uninstall", req);
      } catch (error) {
        return {
          ok: false as const,
          reason: reasonOf(error, "workflow could not be uninstalled"),
        };
      }
    },
    async start(req) {
      try {
        return await runRpc<WorkflowStartResultT>("workflow.start", req);
      } catch (error) {
        return {
          ok: false as const,
          reason: reasonOf(error, "run could not start"),
        };
      }
    },
    async gate(req) {
      try {
        return await runRpc<{ ok: true } | { ok: false; reason: string }>("workflow.gate", req);
      } catch (error) {
        return {
          ok: false as const,
          reason: reasonOf(error, "gate could not be submitted"),
        };
      }
    },
    async cancel(runId) {
      try {
        return await runRpc<{ ok: true } | { ok: false; reason: string }>("workflow.cancel", { runId });
      } catch (error) {
        return {
          ok: false as const,
          reason: reasonOf(error, "run could not be cancelled"),
        };
      }
    },
    async get(runId) {
      try {
        return await runRpc<WorkflowResultT>("workflow.get", { runId });
      } catch (error) {
        return {
          ok: false as const,
          reason: reasonOf(error, "run could not be read"),
        };
      }
    },
    async readArtifact(req) {
      try {
        return await runRpc<WorkflowArtifactResultT>("workflow.readArtifact", req);
      } catch (error) {
        return {
          ok: false as const,
          reason: reasonOf(error, "artifact could not be read"),
        };
      }
    },
    async exportArtifact(req) {
      try {
        const destination = await invokeSafe<unknown>("pick_save_path", {
          defaultPath: req.name,
          title: "Save workflow output",
        });
        if (typeof destination !== "string" || destination.trim() === "") return { cancelled: true as const };
        return await runRpc<{ ok: true } | { cancelled: true } | { ok: false; reason: string }>(
          "workflow.exportArtifact",
          {
            runId: req.runId,
            name: req.name,
            destination,
          },
        );
      } catch (error) {
        return {
          ok: false as const,
          reason: reasonOf(error, "artifact could not be exported"),
        };
      }
    },
    onEvent(listener) {
      return runtime.workflow.subscribe(listener);
    },
  };

  const ui: UiApi = {
    onRequest(listener) {
      return runtime.ui.subscribe(listener);
    },
    respond(response) {
      void runRpc<unknown>("ui.respond", { response }).catch(() => {});
    },
  };

  return { studio, chat, workflow, ui };
}
