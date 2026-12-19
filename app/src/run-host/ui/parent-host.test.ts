import { describe, expect, it } from 'vitest'
import { ParentPortUiHost, type ParentPortLike } from './parent-host'

class FakePort implements ParentPortLike {
  sent: unknown[] = []
  private listener: (event: { data: unknown }) => void = () => undefined

  postMessage(message: unknown): void {
    this.sent.push(message)
  }

  on(_event: 'message', listener: (event: { data: unknown }) => void): void {
    this.listener = listener
  }

  reply(data: unknown): void {
    this.listener({ data })
  }
}

describe('ParentPortUiHost', () => {
  it('correlates a request with the main-process response', async () => {
    const port = new FakePort()
    const host = new ParentPortUiHost(port)
    const opened = host.open({ html: '<p>hi</p>', title: 'Hi' })
    const request = port.sent[0] as { reqId: number; op: string }
    expect(request).toMatchObject({ kind: 'ui-host-request', op: 'open' })
    port.reply({ kind: 'ui-host-response', reqId: request.reqId, result: { id: 'ui-1' } })
    await expect(opened).resolves.toEqual({ id: 'ui-1' })
  })

  it('turns a host error into a typed UiToolFailure', async () => {
    const port = new FakePort()
    const host = new ParentPortUiHost(port)
    const waited = host.wait({ id: 'ui-1', timeoutMs: 100 })
    const request = port.sent[0] as { reqId: number }
    port.reply({
      kind: 'ui-host-response',
      reqId: request.reqId,
      error: { code: 'timeout', message: 'nobody clicked' },
    })
    await expect(waited).rejects.toMatchObject({ code: 'timeout', message: 'nobody clicked' })
  })

  it('rejects pending calls on dispose', async () => {
    const port = new FakePort()
    const host = new ParentPortUiHost(port)
    const closed = host.close({ id: 'ui-1' })
    host.dispose()
    await expect(closed).rejects.toMatchObject({ code: 'closed' })
  })
})
