import { randomBytes } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import type { McpServerConfig } from '../../shared/harness/mcp'
import { startUiBroker } from './broker'
import { uiMcpServer } from './descriptor'
import type { UiHost } from './tool-server'

export interface UiSession {
  /** Pass this to `runHarnessTurn({ mcpServers: [session.server] })`. */
  server: McpServerConfig
  close(): Promise<void>
}

export interface UiSessionOptions {
  host: UiHost
  /** Bundled `ui-bridge.cjs` path. */
  bridgePath: string
  /** Defaults to the current executable. */
  execPath?: string
  /** Defaults to the OS temp directory. Use the run workspace for cleanup. */
  dir?: string
}

/**
 * Start the per-run UI tool server and return the MCP descriptor the harness
 * needs. The broker listens on a private Unix socket; the token is random per
 * session and the descriptor carries no app secrets.
 */
export async function startUiSession(options: UiSessionOptions): Promise<UiSession> {
  const token = randomBytes(24).toString('hex')
  const socketPath = path.join(
    options.dir ?? os.tmpdir(),
    `ultra-ui-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}.sock`,
  )
  const broker = await startUiBroker({ socketPath, token, host: options.host })
  return {
    server: uiMcpServer({
      bridgePath: options.bridgePath,
      socketPath,
      token,
      ...(options.execPath ? { execPath: options.execPath } : {}),
    }),
    close: () => broker.close(),
  }
}
