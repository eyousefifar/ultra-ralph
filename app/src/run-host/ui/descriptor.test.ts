import { describe, expect, it } from 'vitest'
import { uiMcpServer } from './descriptor'

describe('uiMcpServer', () => {
  it('describes a per-run bridge without leaking the app environment', () => {
    expect(
      uiMcpServer({
        bridgePath: '/app/out/main/ui-bridge.cjs',
        socketPath: '/tmp/ultra-ui.sock',
        token: 'run-token',
        execPath: '/app/node_modules/electron/dist/electron',
      }),
    ).toEqual({
      name: 'ultra-ui',
      command: '/app/node_modules/electron/dist/electron',
      args: ['/app/out/main/ui-bridge.cjs'],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        ULTRA_UI_SOCKET: '/tmp/ultra-ui.sock',
        ULTRA_UI_TOKEN: 'run-token',
      },
    })
  })
})
