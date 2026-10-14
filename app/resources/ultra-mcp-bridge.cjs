#!/usr/bin/env node
/**
 * ultra-mcp-bridge.cjs — the agent-bus stdio bridge (docs/platform/agent-bus.md).
 *
 * Spawned BY an agent harness CLI as its "ultra-ralph" MCP server (stdio
 * transport, newline-delimited JSON-RPC 2.0 on stdin/stdout). Forwards tool
 * calls to the run-host broker over the per-run Unix socket. Deliberately
 * dependency-free and CJS: it runs under whatever `node` the registration
 * points at (Electron-as-node via ELECTRON_RUN_AS_NODE, system node, bun).
 *
 * Laws:
 * - No-op without ULTRA_BUS_* env: initialize succeeds, tools/list is empty,
 *   tools/call is an isError result. A personal zcode/grok session that boots
 *   this server outside Ultra Ralph must never see it crash or hang.
 * - Lazy connect: the socket is opened on the FIRST tools/list or tools/call,
 *   never at boot — MCP server startup must stay ~instant (TUIs already boot
 *   in frames; grok's MCP init outliving the first frame is a documented
 *   hazard, pty-engine.md §7).
 * - Every tools/call has a deadline. A hung broker yields isError, never a
 *   wedged agent turn.
 * - Crash-safety: garbage on stdin is ignored; an internal error is an isError
 *   result; only a truly broken process exits.
 */

'use strict'

const net = require('node:net')
const readline = require('node:readline')

const SERVER_INFO = { name: 'ultra-ralph', version: '1.0.0' }
const HANDSHAKE_TIMEOUT_MS = 5_000
/** Broker-side deadlines are authoritative; this watchdog only bounds the pipe. */
const CALL_TIMEOUT_MS = 35 * 60_000
const MAX_LINE_BYTES = 2 * 1024 * 1024

const TOOL_DEFINITIONS = [
  {
    name: 'ultra_report',
    description:
      'Report your final answer to Ultra Ralph. Call this ONCE when the task is complete: ' +
      '"summary" is the human-readable result downstream agents will read (markdown, focused). ' +
      '"data" is optional machine-readable JSON (typed payloads, scores) consumed by the graph. ' +
      'Validation errors come back as tool errors — fix the arguments and call again.',
    inputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string', minLength: 1, maxLength: 8000, description: 'Final answer (markdown).' },
        data: { description: 'Optional structured JSON payload for downstream consumers.' },
      },
      required: ['summary'],
      additionalProperties: false,
    },
  },
  {
    name: 'ultra_agents',
    description:
      'List the other agents on this Ultra Ralph graph: id, label, harness, status and role. ' +
      'Use it to discover who you can consult.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'ultra_consult',
    description:
      'Ask another agent on this graph a question. Runs that agent in its own terminal, waits ' +
      'for its report, and returns it (full result also written to a file in your workspace). ' +
      'Synchronous: the tool result IS the other agent\'s answer.',
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', pattern: '^node-[a-z0-9-]+$', description: 'Target agent id (see ultra_agents).' },
        question: { type: 'string', minLength: 1, maxLength: 8000 },
        context: { type: 'string', maxLength: 20000, description: 'Optional extra context pasted after the question.' },
      },
      required: ['agent', 'question'],
      additionalProperties: false,
    },
  },
]

const env = process.env
const SOCKET_PATH = env.ULTRA_BUS_SOCKET || ''
const TOKEN = env.ULTRA_BUS_TOKEN || ''
const NODE_ID = env.ULTRA_BUS_NODE || ''
const ROLE = env.ULTRA_BUS_ROLE === 'consult' ? 'consult' : 'agent'
const REF = env.ULTRA_BUS_REF || ''
const TOOL_ALLOW = env.ULTRA_BUS_TOOLS
  ? new Set(env.ULTRA_BUS_TOOLS.split(',').map((s) => s.trim()).filter(Boolean))
  : null

function busConfigured() {
  return SOCKET_PATH !== '' && TOKEN !== '' && NODE_ID !== ''
}

function advertisedTools() {
  // No-op law: outside an Ultra Ralph run (no env) the server exposes nothing.
  if (!busConfigured()) return []
  return TOOL_DEFINITIONS.filter((t) => (TOOL_ALLOW === null ? true : TOOL_ALLOW.has(t.name)))
}

function writeMessage(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

function errorResult(text) {
  return { content: [{ type: 'text', text: String(text).slice(0, 16000) }], isError: true }
}

/** One UDS connection with a hello handshake; reconnects lazily after a close. */
class BrokerConnection {
  constructor() {
    this.sock = null
    this.connecting = null
    this.buffer = ''
    this.pending = new Map() // correlation id → {resolve, reject, timer}
    this.nextId = 1
  }

  connect() {
    if (this.sock !== null) return Promise.resolve()
    if (this.connecting !== null) return this.connecting
    this.connecting = new Promise((resolve, reject) => {
      const sock = net.connect(SOCKET_PATH)
      const fail = (err) => {
        this.connecting = null
        this.sock = null
        sock.destroy()
        reject(err)
      }
      sock.setTimeout(HANDSHAKE_TIMEOUT_MS, () => fail(new Error('bus: handshake timed out')))
      sock.once('error', fail)
      const onData = (chunk) => {
        this.buffer += chunk.toString('utf8')
        let idx
        while ((idx = this.buffer.indexOf('\n')) >= 0) {
          const line = this.buffer.slice(0, idx)
          this.buffer = this.buffer.slice(idx + 1)
          if (line.trim() === '') continue
          let msg
          try {
            msg = JSON.parse(line)
          } catch {
            continue
          }
          if (msg && msg.kind === 'welcome') {
            sock.setTimeout(0)
            sock.off('error', fail)
            sock.on('error', () => this.teardown())
            sock.on('close', () => this.teardown())
            sock.on('data', onData)
            this.sock = sock
            this.connecting = null
            resolve()
            return
          }
          if (msg && msg.kind === 'bye') {
            fail(new Error(`bus: refused — ${String(msg.reason || 'rejected')}`))
            return
          }
          this.dispatch(msg)
        }
      }
      sock.on('data', onData)
      sock.write(JSON.stringify({ kind: 'hello', v: 1, token: TOKEN, node: NODE_ID, role: ROLE, ...(REF !== '' ? { ref: REF } : {}) }) + '\n')
    })
    return this.connecting
  }

  dispatch(msg) {
    const entry = this.pending.get(msg.id)
    if (!entry) return
    this.pending.delete(msg.id)
    clearTimeout(entry.timer)
    if (Object.prototype.hasOwnProperty.call(msg, 'error')) {
      entry.reject(new Error(`bus: ${String((msg.error && msg.error.message) || 'request failed')}`))
      return
    }
    entry.resolve(msg.result)
  }

  teardown() {
    if (this.sock === null) return
    this.sock.destroy()
    this.sock = null
    this.buffer = ''
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(new Error('bus: connection closed'))
    }
    this.pending.clear()
  }

  request(method, params) {
    return this.connect().then(
      () =>
        new Promise((resolve, reject) => {
          const id = this.nextId++
          const timer = setTimeout(() => {
            this.pending.delete(id)
            reject(new Error(`bus: ${method} timed out`))
          }, CALL_TIMEOUT_MS)
          this.pending.set(id, { resolve, reject, timer })
          this.sock.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
        }),
    )
  }
}

const broker = new BrokerConnection()

async function handleToolCall(name, args) {
  if (!busConfigured()) {
    return errorResult('bus not configured for this session — no ULTRA_BUS_* environment')
  }
  if (TOOL_ALLOW !== null && !TOOL_ALLOW.has(name)) {
    return errorResult(`tool "${name}" is not available to this session (role: ${ROLE})`)
  }
  try {
    const result = await broker.request('tools/call', { name, arguments: args ?? {} })
    if (result && typeof result === 'object' && Array.isArray(result.content)) return result
    return errorResult('bus: malformed broker response')
  } catch (err) {
    return errorResult(err instanceof Error ? err.message : String(err))
  }
}

async function handleRequest(msg) {
  const { id, method, params } = msg
  try {
    if (method === 'initialize') {
      return {
        protocolVersion: (params && params.protocolVersion) || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      }
    }
    if (method === 'ping') return {}
    if (method === 'tools/list') {
      return { tools: advertisedTools() }
    }
    if (method === 'tools/call') {
      const name = params && params.name
      if (typeof name !== 'string') return errorResult('tools/call: missing tool name')
      return await handleToolCall(name, params.arguments)
    }
    writeMessage({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } })
  } catch (err) {
    writeMessage({ jsonrpc: '2.0', id, error: { code: -32603, message: String(err instanceof Error ? err.message : err).slice(0, 300) } })
  }
}

let stdinClosed = false
const rl = readline.createInterface({ input: process.stdin, terminal: false })
rl.on('line', (line) => {
  if (line.length > MAX_LINE_BYTES) return
  const trimmed = line.trim()
  if (trimmed === '') return
  let msg
  try {
    msg = JSON.parse(trimmed)
  } catch {
    return // garbage on stdin is ignored — never crash the host TUI
  }
  if (!msg || typeof msg !== 'object') return
  if (typeof msg.method === 'string' && msg.id === undefined) return // notification: nothing to answer
  if (msg.id === undefined) return
  void Promise.resolve(handleRequest(msg)).then((result) => {
    if (result !== undefined) writeMessage({ jsonrpc: '2.0', id: msg.id, result })
  })
})
rl.on('close', () => {
  stdinClosed = true
  broker.teardown()
  // Drain microtasks so an in-flight reply still flushes before exit.
  setTimeout(() => process.exit(0), 50)
})
process.on('exit', () => {
  if (!stdinClosed) broker.teardown()
})
