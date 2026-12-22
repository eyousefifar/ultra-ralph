import path from "node:path";
import type { McpServerConfig } from "@shared/harness/mcp";

/** Dev entry: `bun engine/src/main.ts --ui-bridge`. */
const DEV_ENTRY = path.resolve(import.meta.dir, "../main.ts");

export interface UiMcpDescriptorInput {
  /** Per-run Unix socket owned by the engine UI broker. */
  socketPath: string;
  /** Per-run bearer token; never a global secret. */
  token: string;
  /** Override the bridge command. Defaults to process.execPath. */
  command?: string;
  /** Deprecated alias for `command`. */
  execPath?: string;
  /** Override bridge args. Defaults per mode: dev entry or standalone binary. */
  args?: string[];
  /** Override the dev entry path for tests or embedded layouts. */
  entryPath?: string;
}

function isStandaloneExecutable(): boolean {
  const bun = Bun as unknown as { isStandaloneExecutable?: boolean };
  return bun.isStandaloneExecutable === true;
}

/** Args for the engine's stdio bridge mode in dev or compiled builds. */
export function uiBridgeArgs(standalone: boolean, entryPath: string = DEV_ENTRY): string[] {
  return standalone ? ["--ui-bridge"] : [entryPath, "--ui-bridge"];
}

/**
 * The per-run MCP descriptor handed to a harness. It contains only the bridge
 * command and the run-scoped socket/token. It is not a global registration and
 * carries no app secrets.
 */
export function uiMcpServer(input: UiMcpDescriptorInput): McpServerConfig {
  return {
    name: "ultra-ui",
    command: input.command ?? input.execPath ?? process.execPath,
    args: input.args ?? uiBridgeArgs(isStandaloneExecutable(), input.entryPath),
    env: {
      ULTRA_UI_SOCKET: input.socketPath,
      ULTRA_UI_TOKEN: input.token,
    },
  };
}
