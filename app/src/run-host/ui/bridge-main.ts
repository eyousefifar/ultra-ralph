import { FakeUiHost } from './fake-host'
import { RemoteUiHost } from './remote-host'
import { serveStdio } from './tool-server'

/**
 * Harness-spawned MCP bridge. In production it connects to the per-run Unix
 * socket broker; in tests `ULTRA_UI_FAKE=1` gives a deterministic host. It
 * answers MCP on stdio and never opens a window itself.
 */
const socketPath = process.env.ULTRA_UI_SOCKET
const token = process.env.ULTRA_UI_TOKEN
const host =
  process.env.ULTRA_UI_FAKE === '1'
    ? new FakeUiHost()
    : socketPath && token
      ? new RemoteUiHost(socketPath, token)
      : null

if (!host) {
  process.stderr.write('ultra-ui bridge: ULTRA_UI_SOCKET and ULTRA_UI_TOKEN are required\n')
  process.exit(1)
}

void serveStdio(host, process.stdin, process.stdout).finally(() => {
  if (host instanceof RemoteUiHost) host.dispose()
})
