import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createBusBroker, type BusRosterEntry } from './broker'
import { createBusHub } from './hub'
import { createConsultManager, type ConsultSegmentRequest, type ConsultSegmentResult } from './consult'
import type { EmitInput } from '../../shared/run-host/run-engine-types'

/**
 * Broker protocol law (agent-bus, E1): raw socket clients stand in for the
 * stdio bridge — the bridge forwards opaque JSON, so the broker must enforce
 * everything itself: token, hello shape, roster membership, role-scoped
 * tools, depth law, caps, and first-report-wins.
 */

const TOKEN = 'tok-0123456789abcdef'

function rosterFixture(known = new Set(['node-a', 'node-b'])): { agents: BusRosterEntry[]; known: Set<string> } {
  return {
    agents: [
      { id: 'node-a', label: 'Worker', agent: 'zcode', status: 'running', role: 'do the work' },
      { id: 'node-b', label: 'Reviewer', agent: 'grok', status: 'queued', role: 'review the work' },
    ],
    known,
  }
}

interface Harness {
  socketPath: string
  events: EmitInput[]
  hub: ReturnType<typeof createBusHub>
  consults: ReturnType<typeof createConsultManager>
  broker: ReturnType<typeof createBusBroker>
}

function makeBroker(overrides: {
  segment?: (req: ConsultSegmentRequest, ctx: { socketPath: string; hub: Harness['hub'] }) => Promise<ConsultSegmentResult>
  roster?: () => { agents: BusRosterEntry[]; known: Set<string> }
} = {}): Harness {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-broker-test-'))
  const socketPath = path.join(dir, 'bus.sock')
  const events: EmitInput[] = []
  const hub = createBusHub()
  const consults = createConsultManager({
    runId: 'run-test',
    segment: (req) =>
      (overrides.segment ?? (async (r, ctx) => {
        // Default stub: the consultee reports through a real consult-role
        // connection (exactly what the bridge does), then the "driver" side
        // of the stub reads the report back out of the hub.
        req.onSpawned(`pty-stub-${r.consultId}`)
        const conn = await connect({ role: 'consult', node: r.nodeId, ref: r.consultId }, ctx.socketPath)
        const reply = await rpc(conn, 'tools/call', { name: 'ultra_report', arguments: { summary: 'consult answer', data: { q: 1 } } })
        expect((reply.result as { isError?: boolean } | undefined)?.isError).toBeUndefined()
        const report = ctx.hub.peek(r.busKey)
        return { summary: report?.summary ?? '', data: report?.data, full: report?.summary ?? '', via: 'bus' }
      }))(req, { socketPath, hub }),
    callerWorkspace: () => dir,
    emitExternal: (event) => {
      events.push(event as EmitInput)
      return true
    },
  })
  const broker = createBusBroker({
    socketPath,
    token: TOKEN,
    roster: overrides.roster ?? rosterFixture,
    hub,
    consults,
    emitExternal: (event) => {
      events.push(event)
      return true
    },
    signal: new AbortController().signal,
  })
  return { socketPath, events, hub, consults, broker }
}

function connect(
  hello: { role: 'agent' | 'consult'; node: string; ref?: string },
  socketPath: string,
  token = TOKEN,
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(socketPath)
    let buffer = ''
    const onLine = (line: string): void => {
      let msg: unknown
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      if (msg && (msg as { kind?: string }).kind === 'welcome') {
        sock.off('data', onData)
        sock.on('data', (chunk: Buffer) => {
          buffer += chunk.toString('utf8')
          void buffer
        })
        resolve(sock)
      }
      if (msg && (msg as { kind?: string }).kind === 'bye') {
        sock.destroy()
        reject(new Error(`bye: ${String((msg as { reason?: string }).reason)}`))
      }
    }
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString('utf8')
      for (;;) {
        const idx = buffer.indexOf('\n')
        if (idx < 0) return
        const line = buffer.slice(0, idx)
        buffer = buffer.slice(idx + 1)
        if (line.trim() === '') continue
        onLine(line)
      }
    }
    sock.on('error', reject)
    sock.on('data', onData)
    sock.on('connect', () => {
      sock.write(JSON.stringify({ kind: 'hello', v: 1, token, node: hello.node, role: hello.role, ...(hello.ref !== undefined ? { ref: hello.ref } : {}) }) + '\n')
    })
  })
}

/** Line-based JSON-RPC exchange helper: the buffer trap in `connect` is
 *  replaced by a per-call wait so replies land in test order. */
function rpc(sock: net.Socket, method: string, params: unknown): Promise<{ result?: unknown; error?: { message: string } }> {
  return new Promise((resolve) => {
    const id = Math.floor(Math.random() * 1e9)
    let buffer = ''
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString('utf8')
      for (;;) {
        const idx = buffer.indexOf('\n')
        if (idx < 0) return
        const line = buffer.slice(0, idx)
        buffer = buffer.slice(idx + 1)
        let msg: unknown
        try {
          msg = JSON.parse(line)
        } catch {
          continue
        }
        const candidate = msg as { id?: unknown }
        if (candidate.id === id) {
          sock.off('data', onData)
          resolve(msg as { result?: unknown; error?: { message: string } })
          return
        }
      }
    }
    sock.on('data', onData)
    sock.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
}

const harnesses: Harness[] = []
async function makeStarted(overrides?: Parameters<typeof makeBroker>[0]): Promise<Harness> {
  const harness = makeBroker(overrides)
  harnesses.push(harness)
  await harness.broker.start()
  return harness
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    await harness.broker.stop()
  }
})

describe('bus broker — handshake law', () => {
  it('refuses a bad token with bye', async () => {
    const harness = await makeStarted()
    await expect(connect({ role: 'agent', node: 'node-a' }, harness.socketPath, 'tok-wrong-wrong-wrong')).rejects.toThrow('bad token')
  })

  it('refuses a malformed hello', async () => {
    const harness = await makeStarted()
    await expect(
      new Promise<net.Socket>((_resolve, reject) => {
        const sock = net.connect(harness.socketPath)
        sock.on('connect', () => sock.write('not json\n'))
        sock.on('data', (chunk) => {
          if (String(chunk).includes('bye')) {
            sock.destroy()
            reject(new Error('bye received'))
          }
        })
        sock.on('error', reject)
      }),
    ).rejects.toThrow('bye')
  })

  it('refuses an agent connection naming an unknown node', async () => {
    const harness = await makeStarted()
    await expect(connect({ role: 'agent', node: 'node-zzz' }, harness.socketPath)).rejects.toThrow('unknown node')
  })

  it('welcomes a valid agent connection', async () => {
    const harness = await makeStarted()
    const conn = await connect({ role: 'agent', node: 'node-a' }, harness.socketPath)
    const reply = await rpc(conn, 'tools/list', {})
    expect((reply.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name)).toEqual(['ultra_report', 'ultra_agents', 'ultra_consult'])
    expect(harness.broker.connectedNodes()).toEqual(['node-a'])
  })

  it('refuses a consult connection whose ref matches no active consult', async () => {
    const harness = await makeStarted()
    await expect(connect({ role: 'consult', node: 'node-b', ref: 'consult-9' }, harness.socketPath)).rejects.toThrow('no active consult')
  })
})

describe('bus broker — ultra_report', () => {
  it('delivers to the node key and emits node-report', async () => {
    const harness = await makeStarted()
    harness.hub.register('node:node-a')
    const conn = await connect({ role: 'agent', node: 'node-a' }, harness.socketPath)
    const reply = await rpc(conn, 'tools/call', { name: 'ultra_report', arguments: { summary: 'done', data: { ok: true } } })
    expect(reply.result).toEqual({ content: [{ type: 'text', text: 'report accepted.' }] })
    await expect(harness.hub.wait('node:node-a')).resolves.toEqual({ summary: 'done', data: { ok: true } })
    const report = harness.events.find((e) => e.type === 'node-report') as { nodeId: string; summary: string; source: string } | undefined
    expect(report).toMatchObject({ nodeId: 'node-a', summary: 'done', source: 'bus' })
  })

  it('refuses a duplicate report', async () => {
    const harness = await makeStarted()
    harness.hub.register('node:node-a')
    const conn = await connect({ role: 'agent', node: 'node-a' }, harness.socketPath)
    await rpc(conn, 'tools/call', { name: 'ultra_report', arguments: { summary: 'first' } })
    const second = await rpc(conn, 'tools/call', { name: 'ultra_report', arguments: { summary: 'second' } })
    expect((second.result as { isError?: boolean }).isError).toBe(true)
  })

  it('refuses malformed arguments', async () => {
    const harness = await makeStarted()
    const conn = await connect({ role: 'agent', node: 'node-a' }, harness.socketPath)
    const reply = await rpc(conn, 'tools/call', { name: 'ultra_report', arguments: { wrong: true } })
    expect((reply.result as { isError?: boolean }).isError).toBe(true)
  })
})

describe('bus broker — role law', () => {
  it('depth law: consult connections see ultra_report only, and delegation is refused', async () => {
    const harness = await makeStarted({
      segment: async (req, ctx) => {
        const conn = await connect({ role: 'consult', node: req.nodeId, ref: req.consultId }, ctx.socketPath)
        // Tools visible to a consult are report-only…
        const list = await rpc(conn, 'tools/list', {})
        expect((list.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name)).toEqual(['ultra_report'])
        // …and the server refuses delegation even if the tool is called anyway.
        const reply = await rpc(conn, 'tools/call', { name: 'ultra_consult', arguments: { agent: 'node-a', question: 'recurse?' } })
        expect((reply.result as { isError?: boolean }).isError).toBe(true)
        expect((reply.result as { content: Array<{ text: string }> }).content[0]!.text).toContain('depth limit')
        const report = ctx.hub.peek(req.busKey)
        return { summary: report?.summary ?? 'ok', full: 'ok', via: 'bus' }
      },
    })
    const caller = await connect({ role: 'agent', node: 'node-a' }, harness.socketPath)
    const reply = await rpc(caller, 'tools/call', { name: 'ultra_consult', arguments: { agent: 'node-b', question: 'q?' } })
    expect((reply.result as { isError?: boolean }).isError).toBeUndefined()
  })
})

describe('bus broker — ultra_consult', () => {
  it('unknown agent is refused', async () => {
    const harness = await makeStarted()
    const conn = await connect({ role: 'agent', node: 'node-a' }, harness.socketPath)
    const reply = await rpc(conn, 'tools/call', { name: 'ultra_consult', arguments: { agent: 'node-zzz', question: 'q?' } })
    expect((reply.result as { isError?: boolean }).isError).toBe(true)
  })

  it('self-consult is refused', async () => {
    const harness = await makeStarted()
    const conn = await connect({ role: 'agent', node: 'node-a' }, harness.socketPath)
    const reply = await rpc(conn, 'tools/call', { name: 'ultra_consult', arguments: { agent: 'node-a', question: 'q?' } })
    expect((reply.result as { isError?: boolean }).isError).toBe(true)
  })

  it('happy path: consult id allocated, report relayed, events emitted', async () => {
    const harness = await makeStarted()
    const conn = await connect({ role: 'agent', node: 'node-a' }, harness.socketPath)
    const reply = await rpc(conn, 'tools/call', { name: 'ultra_consult', arguments: { agent: 'node-b', question: 'what broke?' } })
    expect(reply.error).toBeUndefined()
    const result = reply.result as { content: Array<{ text: string }> }
    const parsed = JSON.parse(result.content[0]!.text) as { agent: string; summary: string; data?: unknown; resultFile: string }
    expect(parsed.agent).toBe('node-b')
    expect(parsed.summary).toBe('consult answer')
    expect(parsed.data).toEqual({ q: 1 })
    expect(parsed.resultFile.endsWith('consult-1.md')).toBe(true)
    const kinds = harness.events.filter((e) => e.type === 'node-consult').map((e) => (e as { status: string }).status)
    expect(kinds).toEqual(['running', 'ok'])
    const running = harness.events.find((e) => e.type === 'node-consult') as { question: string; nodeId: string }
    expect(running.question).toBe('what broke?')
  })

  it('segment failure surfaces as a tool error and a failed event', async () => {
    const harness = await makeStarted({
      segment: async () => {
        throw new Error('target CLI exploded')
      },
    })
    const conn = await connect({ role: 'agent', node: 'node-a' }, harness.socketPath)
    const reply = await rpc(conn, 'tools/call', { name: 'ultra_consult', arguments: { agent: 'node-b', question: 'q?' } })
    expect((reply.result as { isError?: boolean }).isError).toBe(true)
    const failed = harness.events.filter((e) => e.type === 'node-consult').at(-1) as { status: string; detail?: string }
    expect(failed.status).toBe('failed')
    expect(failed.detail).toContain('target CLI exploded')
  })
})

describe('bus broker — circuit breaker', () => {
  it('opens after repeated internal errors and answers fast', async () => {
    const harness = await makeStarted({
      segment: async () => {
        throw new Error('boom')
      },
    })
    const conn = await connect({ role: 'agent', node: 'node-a' }, harness.socketPath)
    for (let i = 0; i < 5; i++) {
      const reply = await rpc(conn, 'tools/call', { name: 'ultra_consult', arguments: { agent: 'node-b', question: 'q?' } })
      expect((reply.result as { isError?: boolean }).isError).toBe(true)
    }
    const tripped = await rpc(conn, 'tools/call', { name: 'ultra_consult', arguments: { agent: 'node-b', question: 'q?' } })
    expect((tripped.result as { content: Array<{ text: string }> }).content[0]!.text).toContain('circuit open')
  })
})
