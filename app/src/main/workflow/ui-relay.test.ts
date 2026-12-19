import { describe, expect, it } from 'vitest'
import { FakeUiHost } from '../../run-host/ui/fake-host'
import { createUiHostRelay } from './ui-relay'

function harness() {
  const host = new FakeUiHost()
  const sent: unknown[] = []
  const relay = createUiHostRelay(host, (message) => sent.push(message))
  return { host, sent, relay }
}

describe('ui host relay', () => {
  it('forwards an open request and returns the window id', async () => {
    const { sent, relay } = harness()
    const handled = await relay({
      kind: 'ui-host-request',
      reqId: 1,
      op: 'open',
      args: { html: '<p>hi</p>', title: 'Hi' },
    })
    expect(handled).toBe(true)
    expect(sent).toEqual([
      { kind: 'ui-host-response', reqId: 1, result: { id: 'ui-1' } },
    ])
  })

  it('rejects invalid arguments at the main boundary', async () => {
    const { sent, relay } = harness()
    await relay({ kind: 'ui-host-request', reqId: 2, op: 'open', args: { html: '', title: '' } })
    const response = sent[0] as { error?: { code?: string } }
    expect(response.error?.code).toBe('bad_request')
  })

  it('ignores a non-request message', async () => {
    const { sent, relay } = harness()
    expect(await relay({ kind: 'nope' })).toBe(false)
    expect(sent).toEqual([])
  })

  it('maps a host failure to a typed response', async () => {
    const { sent, relay } = harness()
    await relay({ kind: 'ui-host-request', reqId: 3, op: 'close', args: { id: 'ui-9' } })
    const response = sent[0] as { error?: { code?: string } }
    expect(response.error?.code).toBe('not_found')
  })
})
