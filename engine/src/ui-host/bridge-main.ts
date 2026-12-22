import { isolateStdout } from "../env";
import { FakeUiHost } from "./fake-host";
import { RemoteUiHost } from "./remote-host";
import { serveStdio } from "./tool-server";

/**
 * Harness-spawned MCP bridge (`ultra-engine --ui-bridge`). It connects to the
 * per-run Unix-socket broker with the run-scoped token; tests set
 * `ULTRA_UI_FAKE=1` to get a deterministic host instead. Stdout is reserved
 * for newline-delimited JSON-RPC, so console output is routed to stderr.
 */
export async function runUiBridge(): Promise<void> {
  isolateStdout();
  const socketPath = process.env.ULTRA_UI_SOCKET;
  const token = process.env.ULTRA_UI_TOKEN;
  const host =
    process.env.ULTRA_UI_FAKE === "1"
      ? new FakeUiHost()
      : socketPath && token
        ? new RemoteUiHost(socketPath, token)
        : null;

  if (host === null) {
    process.stderr.write("ultra-ui bridge: ULTRA_UI_SOCKET and ULTRA_UI_TOKEN are required\n");
    process.exitCode = 1;
    return;
  }

  try {
    await serveStdio(host, process.stdin, process.stdout);
  } finally {
    if (host instanceof RemoteUiHost) host.dispose();
  }
}

if (import.meta.main) await runUiBridge();
