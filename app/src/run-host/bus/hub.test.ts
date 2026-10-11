import { describe, expect, it } from 'vitest'
import { createBusHub } from './hub'

describe('bus hub', () => {
  it('delivers to a waiting waiter (first report wins)', async () => {
    const hub = createBusHub()
    hub.register('node:node-a')
    const pending = hub.wait('node:node-a')
    expect(hub.deliver('node:node-a', { summary: 's1' })).toBe(true)
    await expect(pending).resolves.toEqual({ summary: 's1' })
    // duplicate refused — one node, one verdict
    expect(hub.deliver('node:node-a', { summary: 's2' })).toBe(false)
    expect(hub.peek('node:node-a')?.summary).toBe('s1')
  })

  it('resolves late waiters from the stored report', async () => {
    const hub = createBusHub()
    hub.register('node:node-b')
    hub.deliver('node:node-b', { summary: 'early', data: { n: 1 } })
    await expect(hub.wait('node:node-b')).resolves.toEqual({ summary: 'early', data: { n: 1 } })
  })

  it('dispose resolves every pending waiter with null', async () => {
    const hub = createBusHub()
    hub.register('node:node-c')
    hub.register('node:node-d')
    const a = hub.wait('node:node-c')
    const b = hub.wait('node:node-d')
    hub.dispose()
    await expect(a).resolves.toBeNull()
    await expect(b).resolves.toBeNull()
  })

  it('parse enforces the report contract', () => {
    const hub = createBusHub()
    expect(hub.parse({ summary: 'ok' })).not.toBeNull()
    expect(hub.parse({ summary: 'ok', data: { any: ['json', 1] } })).not.toBeNull()
    expect(hub.parse({})).toBeNull()
    expect(hub.parse({ summary: '' })).toBeNull()
    expect(hub.parse('not an object')).toBeNull()
    expect(hub.parse(null)).toBeNull()
  })
})
