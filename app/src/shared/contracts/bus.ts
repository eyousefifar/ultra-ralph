import { Type, type Static } from '@sinclair/typebox'
import { NodeId } from './graph'

/**
 * Agent-bus contracts (docs/platform/agent-bus.md): the MCP tool surface the
 * run-host broker serves to every bus-enabled harness, and the framing spoken
 * between the stdio bridge and the broker over the per-run Unix socket.
 *
 * Trust model: the socket lives in the user-scoped temp dir and every
 * connection must present the per-run token BEFORE any request is answered;
 * the handshake also pins the caller to a node id and a role, which decides
 * which tools it may see. All request payloads are validated broker-side —
 * the bridge forwards JSON opaquely and validates nothing.
 */

export const BUS_TOOL_REPORT = 'ultra_report'
export const BUS_TOOL_AGENTS = 'ultra_agents'
export const BUS_TOOL_CONSULT = 'ultra_consult'

/** Connection roles: `agent` = a scheduled node's harness (full toolset);
 *  `consult` = an ephemeral consult spawned by ultra_consult (report only —
 *  the depth law is enforced on BOTH sides: the broker refuses consult from a
 *  consult connection even if a harness lies about its env). */
export const BusRole = Type.Union([Type.Literal('agent'), Type.Literal('consult')])

/** First line every bridge connection sends; anything else is a disconnect.
 *  `ref` pins a consult connection to its consultId — two consults may target
 *  the same node concurrently, and the hello must say WHICH one it serves. */
export const BusHello = Type.Object({
  kind: Type.Literal('hello'),
  v: Type.Literal(1),
  token: Type.String({ minLength: 16, maxLength: 128 }),
  node: NodeId,
  role: BusRole,
  ref: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
}, { additionalProperties: false })

/** ultra_report args — the structured result channel. `data` is any JSON value
 *  the harness wants machine-consumed downstream (gate verdicts, typed
 *  payloads); `summary` is the human payload that enters downstream prompts. */
export const UltraReportArgs = Type.Object({
  summary: Type.String({ minLength: 1, maxLength: 8_000 }),
  data: Type.Optional(Type.Unknown()),
}, { additionalProperties: false })

export const BusAgentInfo = Type.Object({
  id: NodeId,
  label: Type.String({ minLength: 1, maxLength: 80 }),
  agent: Type.String({ minLength: 1, maxLength: 32 }),
  status: Type.String({ minLength: 1, maxLength: 16 }),
  /** First ~200 chars of the node's compiled prompt — role visibility. */
  role: Type.String({ maxLength: 240 }),
}, { additionalProperties: false })

export const UltraAgentsResult = Type.Object({
  agents: Type.Array(BusAgentInfo, { maxItems: 40 }),
}, { additionalProperties: false })

export const UltraConsultArgs = Type.Object({
  agent: NodeId,
  question: Type.String({ minLength: 1, maxLength: 8_000 }),
  /** Extra context pasted after the question (bounded per consult). */
  context: Type.Optional(Type.String({ minLength: 1, maxLength: 20_000 })),
}, { additionalProperties: false })

export const UltraConsultResult = Type.Object({
  agent: NodeId,
  /** The consultee's report summary (or its file-payload fallback). */
  summary: Type.String({ maxLength: 8_000 }),
  /** The consultee's structured data, when it reported one. */
  data: Type.Optional(Type.Unknown()),
  /** Full payload file written into the CALLER's workspace (size guard). */
  resultFile: Type.String({ minLength: 1, maxLength: 4096 }),
}, { additionalProperties: false })

export type BusRoleT = Static<typeof BusRole>
export type BusHelloT = Static<typeof BusHello>
export type UltraReportArgsT = Static<typeof UltraReportArgs>
export type BusAgentInfoT = Static<typeof BusAgentInfo>
export type UltraAgentsResultT = Static<typeof UltraAgentsResult>
export type UltraConsultArgsT = Static<typeof UltraConsultArgs>
export type UltraConsultResultT = Static<typeof UltraConsultResult>

/** MCP tool-result envelope (JSON-RPC `result` of tools/call). The bridge
 *  relays this verbatim; `isError` is how validation failures round-trip. */
export interface McpToolResult {
  content: Array<{ type: 'text'; text: string }>
  isError?: boolean
}

export function mcpText(text: string, isError = false): McpToolResult {
  return { content: [{ type: 'text', text: text.slice(0, 16_000) }], ...(isError ? { isError: true } : {}) }
}

/** PTY env keys the driver injects so the bridge finds its broker. Absent env
 *  = the bridge serves an empty toolset (personal-session no-op law). */
export const BUS_ENV_SOCKET = 'ULTRA_BUS_SOCKET'
export const BUS_ENV_TOKEN = 'ULTRA_BUS_TOKEN'
export const BUS_ENV_NODE = 'ULTRA_BUS_NODE'
export const BUS_ENV_ROLE = 'ULTRA_BUS_ROLE'
export const BUS_ENV_TOOLS = 'ULTRA_BUS_TOOLS'
