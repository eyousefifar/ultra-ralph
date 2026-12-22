import type { PreloadApi, PtyChannel, RunChannel } from "@shared/preload-api";
import { errorText } from "./errors";
import type { BridgeRuntime } from "./runtime";

export function buildRunPtyApi(runtime: BridgeRuntime): Pick<PreloadApi, "run" | "pty"> {
  const run: RunChannel = {
    onEvent(listener) {
      return runtime.run.subscribe(listener);
    },
    start(request) {
      const projectRoot = runtime.context.projectRoot;
      if (projectRoot === null) {
        runtime.runError("no project is open");
        return;
      }
      runtime.runInFlight = true;
      // Explicit field list: the renderer must never override the shell-owned
      // project root or smuggle extra fields across the engine contract.
      const params: Record<string, unknown> = {
        projectRoot,
        graphPath: request.graphPath,
        approved: request.approved,
        transport: request.transport,
      };
      if (request.fixture !== undefined) params.fixture = request.fixture;
      void (async () => {
        // The old IPC queue ordered prefs flush + graph write before start.
        await Promise.all([runtime.waitForPersistence(), runtime.waitForGraphWrite(), runtime.waitForFileWrites()]);
        await runtime.client.rpc("run", "run.start", params);
      })().catch((error) => {
        runtime.runInFlight = false;
        runtime.runError(errorText(error, "run start failed"));
      });
    },
    ack(runId, upTo) {
      void runtime.client.rpc("run", "run.ack", { runId, upTo }).catch(() => {});
    },
    cancel(runId) {
      void runtime.client.rpc("run", "run.cancel", { runId }).catch(() => {});
    },
  };

  const pty: PtyChannel = {
    onSession(listener) {
      return runtime.ptySession.subscribe(listener);
    },
    onData(listener) {
      return runtime.ptyData.subscribe(listener);
    },
    attach(sessionId) {
      runtime.client.ptyAttach(sessionId);
    },
    detach(sessionId, token) {
      runtime.client.ptyDetach(sessionId, token);
    },
    write(sessionId, bytes) {
      runtime.client.ptyWrite(sessionId, bytes);
    },
    resize(sessionId, cols, rows) {
      runtime.client.ptyResize(sessionId, cols, rows);
    },
    ack(sessionId, bytes) {
      runtime.client.ptyAck(sessionId, bytes);
    },
    kill(sessionId) {
      runtime.client.ptyKill(sessionId);
    },
  };

  return { run, pty };
}
