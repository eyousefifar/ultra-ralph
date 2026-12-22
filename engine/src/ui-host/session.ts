import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import type { McpServerConfig } from "@shared/harness/mcp";
import { startUiBroker } from "./broker";
import { uiMcpServer } from "./descriptor";
import type { UiHost } from "./tool-server";

export interface UiSession {
  /** Pass this to `runHarnessTurn({ mcpServers: [session.server] })`. */
  server: McpServerConfig;
  close(): Promise<void>;
}

export interface UiSessionOptions {
  host: UiHost;
  /** Defaults to the OS temp directory. Use the run workspace for cleanup. */
  dir?: string;
  /** Override the bridge command (defaults to the engine executable). */
  command?: string;
  /** Deprecated alias for `command`. */
  execPath?: string;
  /** Override the bridge args (defaults to the engine's `--ui-bridge` mode). */
  args?: string[];
}

/**
 * Start the per-run UI tool server and return the MCP descriptor the harness
 * needs. The broker listens on a private Unix socket; the token is random per
 * session and the descriptor carries no app secrets.
 */
export async function startUiSession(options: UiSessionOptions): Promise<UiSession> {
  const token = randomBytes(24).toString("hex");
  const socketPath = path.join(
    options.dir ?? os.tmpdir(),
    `ultra-ui-${process.pid}-${Date.now()}-${randomBytes(4).toString("hex")}.sock`,
  );
  const broker = await startUiBroker({ socketPath, token, host: options.host });
  const command = options.command ?? options.execPath;
  const server = uiMcpServer({
    socketPath,
    token,
    ...(command === undefined ? {} : { command }),
    ...(options.args === undefined ? {} : { args: options.args }),
  });
  return {
    server,
    close: () => broker.close(),
  };
}
