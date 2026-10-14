import { Value } from '@sinclair/typebox/value'
import net from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import {
  BusHello,
  mcpText,
  BUS_TOOL_AGENTS,
  BUS_TOOL_CONSULT,
  BUS_TOOL_REPORT,
  type BusHelloT,
  type BusRoleT,
  type McpToolResult,
  type UltraAgentsResultT,
} from '../../shared/contracts/bus'
import type { EmitInput } from '../../shared/run-host/run-engine-types'
import { ConsultError, parseConsultArgs, type ConsultManager } from './consult'
import type { BusHub } from './hub'

/**
 * The agent-bus broker (docs/platform/agent-bus.md, E1): a per-run Unix-socket
 * server inside the run-host. Harness CLIs reach it through the stdio bridge,
 * which authenticates with the per-run token and pins itself to a node id and
 * role in the hello. Every request payload is validated here — the bridge
 * forwards JSON opaquely and is never trusted.
 *
 * Connection law: exactly one hello first; wrong token → bye + destroy. An
 * `agent` connection must name a known roster node; a `consult` connection
 * must carry the consultId ref of an ACTIVE consult targeting that node (two
 * consults may target the same node — the ref disambiguates the report).
 *
 * Tool law: role decides the toolset (consult connections get ultra_report
 * only — the depth law is enforced SERVER-side even if a harness tampers with
 * its env). Five consecutive internal handler errors open the circuit breaker:
 * the connection keeps answering, but only with fast isError results — a
 * failing bus must degrade to the file protocol, never wedge a harness turn.
 */

const MAX_LINE_BYTES = 2 * 1024 * 1024
const CIRCUIT_TRIP_ERRORS = 5

export interface BusRosterEntry {
  id: string
  label: string
  agent: string
  status: string
  role: string
}

export interface BusBrokerOptions {
  socketPath: string
  token: string
  /** Fresh roster per ultra_agents call (statuses change mid-run). */
  roster(): { agents: BusRosterEntry[]; known: Set<string> }
  hub: BusHub
  consults: ConsultManager
  /** The engine's external admission path — the engine owns every seq. */
  emitExternal(event: EmitInput): boolean
  /** Aborts with the run: pending consult tool calls wake, server closes. */
  signal: AbortSignal
}

interface ConnState {
  sock: net.Socket
  node: string
  role: BusRoleT
  /** consult connections only: the consultId whose report this connection delivers. */
  ref: string | null
  buffer: string
  handlerErrors: number
  circuited: boolean
  welcomed: boolean
}

export interface BusBroker {
  start(): Promise<void>
  stop(): Promise<void>
  /** Node ids of currently-connected agent harnesses (diagnostics/tests). */
  connectedNodes(): string[]
}

export function createBusBroker(options: BusBrokerOptions): BusBroker {
  const connections = new Set<ConnState>()
  /** consultIds with a spawned segment expected to connect (role consult). */
  const expectedConsultRefs = new Map<string, string>() // consultId → target nodeId
  let consultSeq = 0
  let server: net.Server | null = null
  let stopped = false

  function expectedTools(role: BusRoleT): string[] {
    return role === 'consult' ? [BUS_TOOL_REPORT] : [BUS_TOOL_REPORT, BUS_TOOL_AGENTS, BUS_TOOL_CONSULT]
  }

  function destroyConn(conn: ConnState, reason: string): void {
    connections.delete(conn)
    try {
      conn.sock.write(JSON.stringify({ kind: 'bye', reason }) + '\n')
    } catch {
      /* already gone */
    }
    conn.sock.destroy()
  }

  async function handleToolCall(conn: ConnState, name: unknown, args: unknown): Promise<McpToolResult> {
    if (typeof name !== 'string') return mcpText('tools/call: missing tool name', true)
    if (conn.circuited) return mcpText('agent bus circuit open — repeated bus failures; use the file protocol', true)
    if (!expectedTools(conn.role).includes(name)) {
      return mcpText(
        conn.role === 'consult'
          ? 'tool refused: consult sessions may only ultra_report (no delegation from a consult — depth limit)'
          : `unknown tool "${name}"`,
        true,
      )
    }
    try {
      if (name === BUS_TOOL_REPORT) {
        const parsed = options.hub.parse(args)
        if (parsed === null) return mcpText('invalid ultra_report arguments: "summary" (string, 1..8000) is required; "data" must be JSON if present', true)
        const key = conn.role === 'consult' ? `consult:${conn.ref}` : `node:${conn.node}`
        if (conn.role === 'consult' && conn.ref === null) return mcpText('no consult ref on this connection', true)
        const accepted = options.hub.deliver(key, { summary: parsed.summary, ...(parsed.data !== undefined ? { data: parsed.data } : {}) })
        if (!accepted) return mcpText('this segment already reported — first report wins', true)
        if (conn.role === 'agent') {
          options.emitExternal({
            type: 'node-report',
            nodeId: conn.node,
            summary: parsed.summary,
            ...(parsed.data !== undefined ? { data: parsed.data } : {}),
            source: 'bus',
          })
        }
        return mcpText('report accepted.')
      }
      if (name === BUS_TOOL_AGENTS) {
        const reply: UltraAgentsResultT = { agents: options.roster().agents }
        return mcpText(JSON.stringify(reply))
      }
      if (name === BUS_TOOL_CONSULT) {
        const parsed = parseConsultArgs(args)
        if (parsed === null) return mcpText('invalid ultra_consult arguments: "agent" (node id), "question" (string) required; optional "context"', true)
        const roster = options.roster()
        if (!roster.known.has(parsed.agent)) return mcpText(`unknown agent "${parsed.agent}" — see ultra_agents`, true)
        if (parsed.agent === conn.node) return mcpText('an agent cannot consult itself', true)
        const consultId = `consult-${++consultSeq}`
        expectedConsultRefs.set(consultId, parsed.agent)
        try {
          const outcome = await options.consults.consult(conn.node, parsed, options.signal, consultId)
          return mcpText(JSON.stringify({
            agent: parsed.agent,
            summary: outcome.summary,
            ...(outcome.data !== undefined ? { data: outcome.data } : {}),
            resultFile: outcome.resultFile,
          }))
        } finally {
          expectedConsultRefs.delete(consultId)
        }
      }
      return mcpText(`unknown tool "${name}"`, true)
    } catch (err) {
      conn.handlerErrors += 1
      if (conn.handlerErrors >= CIRCUIT_TRIP_ERRORS) conn.circuited = true
      const message = err instanceof ConsultError ? err.message : `bus internal error: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`
      return mcpText(message, true)
    }
  }

  function onLine(conn: ConnState, line: string): void {
    if (line.length > MAX_LINE_BYTES) return
    if (!conn.welcomed) return // hello handled at connect; nothing else accepted before welcome
    let msg: unknown
    try {
      msg = JSON.parse(line)
    } catch {
      reply(conn, null, { code: -32700, message: 'parse error' })
      return
    }
    if (typeof msg !== 'object' || msg === null) return
    const { id, method, params } = msg as { id?: unknown; method?: unknown; params?: { name?: unknown; arguments?: unknown } }
    if (typeof method !== 'string' || id === undefined) return
    if (method === 'tools/list') {
      reply(conn, id, { tools: expectedTools(conn.role).map((toolName) => ({ name: toolName })) })
      return
    }
    if (method === 'tools/call') {
      void handleToolCall(conn, params?.name, params?.arguments).then((result) => reply(conn, id, result))
      return
    }
    reply(conn, id, { code: -32601, message: `method not found: ${method}` })
  }

  function reply(conn: ConnState, id: unknown, resultOrError: McpToolResult | { tools: Array<{ name: string }> } | { code: number; message: string }): void {
    if (conn.sock.destroyed) return
    try {
      if ('code' in resultOrError) {
        conn.sock.write(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: resultOrError }) + '\n')
        return
      }
      conn.sock.write(JSON.stringify({ jsonrpc: '2.0', id, result: resultOrError }) + '\n')
    } catch {
      /* a socket that died between the check and the write is gone — nothing to answer */
    }
  }

  function handleConnection(sock: net.Socket): void {
    const conn: ConnState = {
      sock,
      node: '',
      role: 'agent',
      ref: null,
      buffer: '',
      handlerErrors: 0,
      circuited: false,
      welcomed: false,
    }
    const helloDeadline = setTimeout(() => destroyConn(conn, 'hello timeout'), 5_000)
    sock.on('data', (chunk: Buffer) => {
      conn.buffer += chunk.toString('utf8')
      for (;;) {
        const idx = conn.buffer.indexOf('\n')
        if (idx < 0) {
          if (conn.buffer.length > MAX_LINE_BYTES) destroyConn(conn, 'oversized hello')
          return
        }
        const line = conn.buffer.slice(0, idx)
        conn.buffer = conn.buffer.slice(idx + 1)
        if (!conn.welcomed) {
          clearTimeout(helloDeadline)
          const hello = parseHello(line)
          if (hello === null || hello.token !== options.token) {
            destroyConn(conn, hello === null ? 'malformed hello' : 'bad token')
            return
          }
          const roster = options.roster()
          if (hello.role === 'agent') {
            if (!roster.known.has(hello.node)) {
              destroyConn(conn, `unknown node "${hello.node}"`)
              return
            }
          } else {
            const target = hello.ref !== undefined ? expectedConsultRefs.get(hello.ref) : undefined
            if (target === undefined || target !== hello.node) {
              destroyConn(conn, 'no active consult matches this connection')
              return
            }
            conn.ref = hello.ref ?? null
          }
          conn.node = hello.node
          conn.role = hello.role
          conn.welcomed = true
          connections.add(conn)
          try {
            sock.write(JSON.stringify({ kind: 'welcome' }) + '\n')
          } catch {
            return
          }
          continue
        }
        onLine(conn, line)
      }
    })
    sock.on('error', () => connections.delete(conn))
    sock.on('close', () => connections.delete(conn))
  }

  function parseHello(line: string): BusHelloT | null {
    let msg: unknown
    try {
      msg = JSON.parse(line)
    } catch {
      return null
    }
    if (!Value.Check(BusHello, msg)) return null
    return msg
  }

  return {
    start() {
      if (stopped) return Promise.reject(new Error('bus: broker already stopped'))
      return new Promise((resolve, reject) => {
        try {
          fs.mkdirSync(path.dirname(options.socketPath), { recursive: true })
          fs.unlinkSync(options.socketPath)
        } catch {
          /* stale socket absence / existing dir are the happy paths */
        }
        const srv = net.createServer(handleConnection)
        srv.on('error', (err) => reject(err))
        srv.listen(options.socketPath, () => {
          server = srv
          resolve()
        })
      })
    },
    stop() {
      stopped = true
      return new Promise((resolve) => {
        for (const conn of [...connections]) {
          connections.delete(conn)
          conn.sock.destroy()
        }
        expectedConsultRefs.clear()
        if (server === null) {
          resolve()
          return
        }
        const srv = server
        server = null
        srv.close(() => {
          try {
            fs.unlinkSync(options.socketPath)
          } catch {
            /* best effort */
          }
          resolve()
        })
      })
    },
    connectedNodes() {
      return [...connections].filter((c) => c.role === 'agent').map((c) => c.node)
    },
  }
}
