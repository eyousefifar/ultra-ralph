import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FakeUiHost } from './fake-host'
import { RemoteUiHost } from './remote-host'
import { startUiSession } from './session'

describe('ui session', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-ui-session-'))
  let close: (() => Promise<void>) | null = null

  afterEach(async () => {
    await close?.()
    close = null
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('starts a private broker and returns a usable MCP descriptor', async () => {
    const session = await startUiSession({
      host: new FakeUiHost(),
      bridgePath: '/app/out/main/ui-bridge.cjs',
      dir,
    })
    close = session.close

    expect(session.server).toMatchObject({
      name: 'ultra-ui',
      args: ['/app/out/main/ui-bridge.cjs'],
    })
    const socketPath = session.server.env?.ULTRA_UI_SOCKET
    const token = session.server.env?.ULTRA_UI_TOKEN
    expect(socketPath).toBeTruthy()
    expect(token).toMatch(/^[a-f0-9]{48}$/)

    const host = new RemoteUiHost(socketPath!, token!)
    const opened = await host.open({ html: '<p>hi</p>', title: 'Hi' })
    const waited = await host.wait({ id: opened.id, timeoutMs: 1000 })
    expect(waited.type).toBe('click')
    await host.close({ id: opened.id })
    host.dispose()
  })
})
