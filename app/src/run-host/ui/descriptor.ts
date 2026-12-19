import type { McpServerConfig } from '../../shared/harness/mcp'

export interface UiMcpDescriptorInput {
  /** Bundled `ui-bridge.cjs` path. */
  bridgePath: string
  /** Per-run Unix socket owned by the run-host broker. */
  socketPath: string
  /** Per-run bearer token; never a global secret. */
  token: string
  /** Defaults to the current Electron/Node executable. */
  execPath?: string
}

/**
 * The per-run MCP descriptor handed to a harness. It contains only the bridge
 * command and the run-scoped socket/token. It is not a global registration and
 * it carries no app secrets.
 */
export function uiMcpServer(input: UiMcpDescriptorInput): McpServerConfig {
  return {
    name: 'ultra-ui',
    command: input.execPath ?? process.execPath,
    args: [input.bridgePath],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      ULTRA_UI_SOCKET: input.socketPath,
      ULTRA_UI_TOKEN: input.token,
    },
  }
}
