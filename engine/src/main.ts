import { parseEngineEnv, isolateStdout } from "./env";
import { formatReadyLine } from "./protocol/handshake";
import { startProtocolServer } from "./protocol/server";
import type { EngineModule, ProtocolServerHandle } from "./protocol/types";
import { createFsModule } from "./fs";
import { createPtyModule } from "./pty";
import { createHarnessModule } from "./harness";
import { createRunModule } from "./run";
import { createStudioModule } from "./studio";
import { createChatModule } from "./chat";
import { createWorkflowModule } from "./workflow";
import { createUiModule } from "./ui-host";
import { runUiBridge } from "./ui-host/bridge-main";
import { createMemoryModule } from "./memory";

async function main(): Promise<void> {
  if (process.argv.includes("--ui-bridge")) {
    await runUiBridge();
    return;
  }
  isolateStdout();
  const config = parseEngineEnv(Bun.argv.slice(2), process.env);
  const env = process.env as Record<string, string | undefined>;

  let modules: EngineModule[];
  if (config.role === "memory") {
    modules = [createMemoryModule({ dataDir: config.dataDir, env })];
  } else {
    const pty = createPtyModule({ env });
    const ui = createUiModule({ dataDir: config.dataDir, env });
    modules = [
      pty,
      createHarnessModule({ env }),
      createFsModule(),
      createStudioModule({ env }),
      createChatModule({ env }),
      createRunModule({ pty, env }),
      ui,
      createWorkflowModule({
        dataDir: config.dataDir,
        workflowsRoot: config.workflowsRoot,
        env,
        ui,
      }),
    ];
  }

  let stopping = false;
  let handle: ProtocolServerHandle | null = null;
  const stop = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    try {
      await handle?.shutdown();
    } catch (error) {
      console.error("[engine] shutdown failed:", error);
    }
    process.exit(0);
  };

  // If the shell dies without a graceful shutdown (crash/SIGKILL), do not
  // linger as an orphan with live PTYs. Polling ppid is portable and avoids
  // relying on Tauri's teardown path.
  const initialParent = process.ppid;
  if (typeof initialParent === "number" && initialParent > 0) {
    const watchdog = setInterval(() => {
      const current = process.ppid;
      const orphaned = current !== initialParent || (process.platform !== "win32" && current <= 1);
      if (!orphaned) return;
      clearInterval(watchdog);
      if (handle !== null) void stop();
      else process.exit(0);
    }, 500);
    (watchdog as unknown as { unref?: () => void }).unref?.();
  }

  handle = await startProtocolServer({
    role: config.role,
    dataDir: config.dataDir,
    env,
    version: config.version,
    modules,
    onShutdown: () => {
      void stop();
    },
  });

  process.stdout.write(
    formatReadyLine({
      role: config.role,
      port: handle.port,
      token: handle.token,
      protocol: 1,
      pid: process.pid,
    }),
  );

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      void stop();
    });
  }
}

main().catch((error) => {
  console.error("[engine] fatal:", error);
  process.exit(1);
});
