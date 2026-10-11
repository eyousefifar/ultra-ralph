import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { createBusBroker } from './broker'
import { createBusHub } from './hub'
import { createConsultManager } from './consult'
import type { EmitInput } from '../../shared/run-host/run-engine-types'

/**
 * The bridge is the artifact every harness actually executes — it gets a REAL
 * process test, not a mock: stdio JSON-RPC framing, the no-op law without
 * ULTRA_BUS_* env, lazy connect, and the end-to-end forward into the broker.
 */

const BRIDGE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'resources', 'ultra-mcp-bridge.cjs')
const TOKEN = 'tok-0123456789abcdef'

interface BrokerHarness {
  socketPath: string
  hub: ReturnType<typeof createBusHub>
  events: EmitInput[]
  broker: ReturnType<typeof createBusBroker>
}

async function startBroker(): Promise<BrokerHarness> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-bridge-broker-'))
  const socketPath = path.join(dir, 'bus.sock')
  const hub = createBusHub()
  const events: EmitInput[] = []
  const consults = createConsultManager({
    runId: 'run-test',
    segment: async () => ({ summary: '', full: '', via: 'bus' }),
    callerWorkspace: () => dir,
    emitExternal: () => false,
  })
  const broker = createBusBroker({
    socketPath,
    token: TOKEN,
    roster: () => ({ agents: [], known: new Set(['node-a']) }),
    hub,
    consults,
    emitExternal: (event) => {
      events.push(event)
      return true
    },
    signal: new AbortController().signal,
  })
  await broker.start()
  return { socketPath, hub, events, broker }
}

class BridgeProc {
  private proc: ChildProcess
  private buffer = ''
  private waiters: Array<(msg: Record<string, unknown>) => void> = []
  private nextId = 1

  constructor(env: Record<string, string>) {
    this.proc = spawn(process.execPath, [BRIDGE], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.proc.stdout!.setEncoding('utf8')
    this.proc.stdout!.on('data', (chunk: string) => {
      this.buffer += chunk
      for (;;) {
        const idx = this.buffer.indexOf('\n')
        if (idx < 0) return
        const line = this.buffer.slice(0, idx)
        this.buffer = this.buffer.slice(idx + 1)
        if (line.trim() === '') continue
        const waiter = this.waiters.shift()
        if (waiter !== undefined) waiter(JSON.parse(line))
      }
    })
    this.proc.stderr!.on('data', () => {})
  }

  request(method: string, params?: unknown): Promise<Record<string, unknown>> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`bridge: ${method} timed out`)), 10_000)
      this.waiters.push((msg) => {
        clearTimeout(timer)
        resolve(msg)
      })
      this.proc.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) }) + '\n')
    })
  }

  close(): void {
    this.proc.stdin!.end()
    this.proc.kill()
  }
}

const procs: BridgeProc[] = []
const brokers: BrokerHarness[] = []

afterEach(async () => {
  for (const proc of procs.splice(0)) proc.close()
  for (const harness of brokers.splice(0)) await harness.broker.stop()
})

async function makeBridge(env: Record<string, string>): Promise<BridgeProc> {
  const proc = new BridgeProc(env)
  procs.push(proc)
  return proc
}

describe('ultra-mcp-bridge — no-op law', () => {
  it('without ULTRA_BUS_* env: initialize ok, zero tools, calls are tool errors', async () => {
    const bridge = await makeBridge({})
    const init = await bridge.request('initialize', { protocolVersion: '2024-11-05' })
    expect((init.result as { serverInfo: { name: string } }).serverInfo.name).toBe('ultra-ralph')
    const list = await bridge.request('tools/list')
    expect((list.result as { tools: unknown[] }).tools).toEqual([])
    const call = await bridge.request('tools/call', { name: 'ultra_report', arguments: { summary: 'x' } })
    expect((call.result as { isError?: boolean }).isError).toBe(true)
  })
})

describe('ultra-mcp-bridge — broker loop', () => {
  it('advertises tools, forwards ultra_report, relays the broker verdict', async () => {
    const harness = await startBroker()
    brokers.push(harness)
    harness.hub.register('node:node-a')
    const bridge = await makeBridge({
      ULTRA_BUS_SOCKET: harness.socketPath,
      ULTRA_BUS_TOKEN: TOKEN,
      ULTRA_BUS_NODE: 'node-a',
      ULTRA_BUS_ROLE: 'agent',
    })
    const list = await bridge.request('tools/list')
    const tools = (list.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name)
    expect(tools).toEqual(['ultra_report', 'ultra_agents', 'ultra_consult'])
    const call = await bridge.request('tools/call', { name: 'ultra_report', arguments: { summary: 'via bridge', data: { n: 7 } } })
    expect((call.result as { isError?: boolean }).isError).toBeUndefined()
    await expect(harness.hub.wait('node:node-a')).resolves.toEqual({ summary: 'via bridge', data: { n: 7 } })
    expect(harness.events.some((e) => e.type === 'node-report')).toBe(true)
  })

  it('ULTRA_BUS_TOOLS restricts the advertised set (consult depth law on the client side)', async () => {
    const harness = await startBroker()
    brokers.push(harness)
    const bridge = await makeBridge({
      ULTRA_BUS_SOCKET: harness.socketPath,
      ULTRA_BUS_TOKEN: TOKEN,
      ULTRA_BUS_NODE: 'node-a',
      ULTRA_BUS_ROLE: 'consult',
      ULTRA_BUS_TOOLS: 'ultra_report',
    })
    const list = await bridge.request('tools/list')
    expect((list.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name)).toEqual(['ultra_report'])
  })

  it('an unreachable broker yields a tool error, never a hang', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-bridge-dead-'))
    const bridge = await makeBridge({
      ULTRA_BUS_SOCKET: path.join(dir, 'missing.sock'),
      ULTRA_BUS_TOKEN: TOKEN,
      ULTRA_BUS_NODE: 'node-a',
      ULTRA_BUS_ROLE: 'agent',
    })
    await bridge.request('initialize', { protocolVersion: '2024-11-05' })
    const call = await bridge.request('tools/call', { name: 'ultra_agents', arguments: {} })
    expect((call.result as { isError?: boolean }).isError).toBe(true)
    expect((call.result as { content: Array<{ text: string }> }).content[0]!.text).toContain('connect')
  })

  it('garbage on stdin does not kill the bridge', async () => {
    const harness = await startBroker()
    brokers.push(harness)
    const bridge = await makeBridge({
      ULTRA_BUS_SOCKET: harness.socketPath,
      ULTRA_BUS_TOKEN: TOKEN,
      ULTRA_BUS_NODE: 'node-a',
      ULTRA_BUS_ROLE: 'agent',
    })
    // Simulate a harness writing noise to the MCP channel.
    bridge['proc'].stdin!.write('this is not json\n\x00\n{}\n')
    const list = await bridge.request('tools/list')
    expect((list.result as { tools: unknown[] }).tools.length).toBe(3)
  })
})
