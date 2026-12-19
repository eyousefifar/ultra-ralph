import type { Readable, Writable } from 'node:stream'
import { Value } from '@sinclair/typebox/value'
import {
  UiCloseInput,
  UiOpenInput,
  UiScreenshotInput,
  UiUpdateInput,
  UiWaitInput,
  type UiCloseInputT,
  type UiErrorCodeT,
  type UiOpenInputT,
  type UiOpenResultT,
  type UiScreenshotInputT,
  type UiScreenshotResultT,
  type UiUpdateInputT,
  type UiWaitInputT,
  type UiWaitResultT,
} from '../../shared/contracts/ui'

export class UiToolFailure extends Error {
  constructor(
    readonly code: UiErrorCodeT,
    message: string,
  ) {
    super(message)
    this.name = 'UiToolFailure'
  }
}

/** The host side of the `ui` tool. Run-host owns the tool server; main owns
 *  the actual windows. A fake host is used for deterministic tests. */
export interface UiHost {
  open(input: UiOpenInputT): Promise<UiOpenResultT>
  update(input: UiUpdateInputT): Promise<{ ok: true }>
  wait(input: UiWaitInputT): Promise<UiWaitResultT>
  screenshot(input: UiScreenshotInputT): Promise<UiScreenshotResultT>
  close(input: UiCloseInputT): Promise<{ ok: true }>
}

type ToolName = 'ui_open' | 'ui_update' | 'ui_wait' | 'ui_screenshot' | 'ui_close'

interface ToolDefinition {
  name: ToolName
  description: string
  inputSchema: unknown
}

interface RpcRequest {
  jsonrpc?: string
  id?: string | number
  method?: string
  params?: unknown
}

interface RpcResponse {
  jsonrpc: '2.0'
  id: string | number | null
  result?: unknown
  error?: { code: number; message: string }
}

const TOOLS: ToolDefinition[] = [
  {
    name: 'ui_open',
    description:
      'Open a sandboxed HTML window for the person. Use it when a visual interaction is clearer than text. Returns a window id.',
    inputSchema: UiOpenInput,
  },
  {
    name: 'ui_update',
    description: 'Replace or resize an open UI window. Only acts on a window id returned by ui_open.',
    inputSchema: UiUpdateInput,
  },
  {
    name: 'ui_wait',
    description:
      'Wait for the next user event in a UI window: click, input, submit, file, close, or timeout. Returns the event.',
    inputSchema: UiWaitInput,
  },
  {
    name: 'ui_screenshot',
    description: 'Capture the current window as a PNG artifact and return its handle and hash.',
    inputSchema: UiScreenshotInput,
  },
  {
    name: 'ui_close',
    description: 'Close a UI window. The host also closes every window when the turn ends.',
    inputSchema: UiCloseInput,
  },
]

function toolError(message: string, code: UiErrorCodeT = 'bad_request'): UiToolFailure {
  return new UiToolFailure(code, message)
}

function check<T>(schema: Parameters<typeof Value.Check>[0], value: unknown): T {
  if (!Value.Check(schema, value)) {
    const first = [...Value.Errors(schema, value)][0]
    throw toolError(first ? `${first.path || '(root)'}: ${first.message}` : 'invalid arguments')
  }
  return value as T
}

export class UiToolServer {
  constructor(private readonly host: UiHost) {}

  listTools(): ToolDefinition[] {
    return TOOLS.map((tool) => ({ ...tool }))
  }

  async call(name: string, args: unknown): Promise<unknown> {
    if (name === 'ui_open') return this.host.open(check<UiOpenInputT>(UiOpenInput, args))
    if (name === 'ui_update') return this.host.update(check<UiUpdateInputT>(UiUpdateInput, args))
    if (name === 'ui_wait') return this.host.wait(check<UiWaitInputT>(UiWaitInput, args))
    if (name === 'ui_screenshot') {
      return this.host.screenshot(check<UiScreenshotInputT>(UiScreenshotInput, args))
    }
    if (name === 'ui_close') return this.host.close(check<UiCloseInputT>(UiCloseInput, args))
    throw toolError(`unknown tool ${name}`, 'not_found')
  }

  async handle(request: RpcRequest): Promise<RpcResponse | null> {
    const id = request.id ?? null
    if (typeof request.method !== 'string') {
      return { jsonrpc: '2.0', id, error: { code: -32600, message: 'missing method' } }
    }
    try {
      if (request.method === 'initialize') {
        return { jsonrpc: '2.0', id, result: this.initializeResult() }
      }
      if (request.method === 'notifications/initialized') return null
      if (request.method === 'tools/list') {
        return { jsonrpc: '2.0', id, result: { tools: this.listTools() } }
      }
      if (request.method === 'tools/call') {
        const params = request.params as { name?: unknown; arguments?: unknown } | undefined
        if (!params || typeof params.name !== 'string') {
          return { jsonrpc: '2.0', id, error: { code: -32602, message: 'tools/call needs name' } }
        }
        try {
          const value = await this.call(params.name, params.arguments ?? {})
          return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(value) }], isError: false } }
        } catch (err) {
          const failure = err instanceof UiToolFailure ? err : toolError(String(err), 'host_error')
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify({ code: failure.code, message: failure.message }) }],
              isError: true,
            },
          }
        }
      }
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `unknown method ${request.method}` } }
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: err instanceof Error ? err.message : 'internal error' },
      }
    }
  }

  private initializeResult(): unknown {
    return {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'ultra-ui', version: '0.1.0' },
    }
  }
}

/** Newline-delimited JSON-RPC over a stdio pair. MCP uses this framing.
 *  The bridge script calls this with the real host; tests call it with a fake. */
export function serveStdio(host: UiHost, input: Readable, output: Writable): Promise<void> {
  const server = new UiToolServer(host)
  input.setEncoding('utf8')
  let buf = ''
  let chain = Promise.resolve()
  let closed = false

  const write = (response: RpcResponse | null): void => {
    if (response) output.write(`${JSON.stringify(response)}\n`)
  }

  return new Promise((resolve, reject) => {
    input.on('data', (chunk: string) => {
      buf += chunk
      let nl = buf.indexOf('\n')
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        nl = buf.indexOf('\n')
        if (line === '') continue
        chain = chain
          .then(async () => {
            let request: RpcRequest
            try {
              request = JSON.parse(line) as RpcRequest
            } catch {
              write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })
              return
            }
            write(await server.handle(request))
          })
          .catch((err: unknown) => {
            write({
              jsonrpc: '2.0',
              id: null,
              error: { code: -32603, message: err instanceof Error ? err.message : 'internal error' },
            })
          })
      }
    })
    input.on('end', () => {
      closed = true
      chain.then(resolve, reject)
    })
    input.on('error', (err) => {
      if (!closed) reject(err)
    })
  })
}
