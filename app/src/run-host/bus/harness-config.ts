import fs from 'node:fs'
import path from 'node:path'
import {
  BUS_ENV_NODE,
  BUS_ENV_ROLE,
  BUS_ENV_SOCKET,
  BUS_ENV_TOKEN,
  BUS_ENV_TOOLS,
} from '../../shared/contracts/bus'

/**
 * Harness MCP registration (docs/platform/agent-bus.md, E1/E2/E4): how the bus
 * bridge is registered INTO each harness CLI, and how the per-run credentials
 * reach the bridge without ever living in a config file.
 *
 * Capability facts (VERIFIED LIVE against the installed CLIs, 2026-10-11):
 * - zcode 0.16.9: project-scoped `<workspace>/.zcode/config.json` with
 *   `{mcp:{servers:{...}}}` — VERIFIED end-to-end (the CLI connects to the
 *   bridge and completes tool calls). The global `~/.zcode/cli/setting.json`
   * `mcp.servers` schema exists in the bundle but is NOT honored by the CLI
 *   at runtime; `.mcp.json` (claude-compat) is likewise ignored. Project
 *   scope means NO global mutation at all — better than the planned
 *   disclosed-global-install design.
 * - grok: `[mcp_servers.<name>]` in `.grok/config.toml`, PROJECT-scoped
 *   (cwd → git root; verified against `~/.grok/README.md`). We write it into
 *   the node workspace — fully isolated, nothing global. Grok's default tool
 *   timeout is 60 s, fatal for consults: tool_timeout_sec is set explicitly.
 * - codex/claude/gemini: later pass (per-node CODEX_HOME / --mcp-config /
 *   .gemini/settings.json respectively).
 *
 * The bridge runs under the ELECTRON binary itself via ELECTRON_RUN_AS_NODE=1
 * (the standard headless-node trick): no dependency on the system `node`,
 * which on this machine is not even node (it is bun).
 */

export const BUS_SERVER_NAME = 'ultra-ralph'
export const BUS_TOOL_TIMEOUT_MS = 30 * 60_000

/** Bridge location: env override (main sets it when forking the run-host,
 *  tests point it wherever) → packaged resources → error. */
export function resolveBridgePath(env: Record<string, string | undefined>): string {
  const override = env.ULTRA_BUS_BRIDGE
  if (override !== undefined && override !== '') return override
  const resources = (process as unknown as { resourcesPath?: string }).resourcesPath
  if (resources !== undefined) {
    const candidate = path.join(resources, 'ultra-mcp-bridge.cjs')
    if (fs.existsSync(candidate)) return candidate
  }
  throw new Error('agent bus: bridge path unresolved — set ULTRA_BUS_BRIDGE')
}

/** The ULTRA_BUS_* environment injected into a bus-enabled PTY. `tools`
 *  restricts the advertised toolset (consult segments get report only). */
export function busEnvFor(spec: {
  socketPath: string
  token: string
  nodeId: string
  role?: 'agent' | 'consult'
  tools?: string[]
  ref?: string
}): Record<string, string> {
  return {
    [BUS_ENV_SOCKET]: spec.socketPath,
    [BUS_ENV_TOKEN]: spec.token,
    [BUS_ENV_NODE]: spec.nodeId,
    ...(spec.role !== undefined ? { [BUS_ENV_ROLE]: spec.role } : {}),
    ...(spec.ref !== undefined ? { ULTRA_BUS_REF: spec.ref } : {}),
    ...(spec.tools !== undefined ? { [BUS_ENV_TOOLS]: spec.tools.join(',') } : {}),
  }
}

export interface RegistrationResult {
  ok: boolean
  changed: boolean
  error?: string
}

/** The static zcode stdio server entry (same shape as the settings schema). */
export function zcodeServerEntry(bridgePath: string, execPath: string): Record<string, unknown> {
  return {
    type: 'stdio',
    command: execPath,
    args: [bridgePath],
    env: { ELECTRON_RUN_AS_NODE: '1' },
    enabled: true,
    timeoutMs: BUS_TOOL_TIMEOUT_MS,
  }
}

/** Idempotent, conservative project-scope registration: the seeded workspace's
 *  `.zcode/config.json` gains our server entry; a malformed pre-existing file
 *  is NEVER rewritten, and only our own key is touched. `permissionMode`
 *  (consult segments use 'yolo') is merged in the same write. */
export function ensureZcodeBusConfig(opts: { workspace: string; bridgePath: string; execPath: string; permissionMode?: string }): RegistrationResult {
  const dir = path.join(opts.workspace, '.zcode')
  const file = path.join(dir, 'config.json')
  const wanted = zcodeServerEntry(opts.bridgePath, opts.execPath)
  try {
    fs.mkdirSync(dir, { recursive: true })
    let config: Record<string, unknown> = {}
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object')
      config = parsed as Record<string, unknown>
    } catch (err) {
      // Fresh workspace: no file (or empty) is the happy path. A pre-existing
      // file we cannot parse is left alone — fail-soft to the file protocol.
      if (fs.existsSync(file)) {
        return { ok: false, changed: false, error: `existing .zcode/config.json malformed (${String(err instanceof Error ? err.message : err).slice(0, 120)}) — bus registration skipped` }
      }
    }
    const mcp = (typeof config.mcp === 'object' && config.mcp !== null ? config.mcp : {}) as Record<string, unknown>
    const servers = (typeof mcp.servers === 'object' && mcp.servers !== null ? mcp.servers : {}) as Record<string, unknown>
    const permission = (typeof config.permission === 'object' && config.permission !== null ? config.permission : {}) as Record<string, unknown>
    const next = {
      ...config,
      ...(opts.permissionMode !== undefined ? { permission: { ...permission, mode: opts.permissionMode } } : {}),
      mcp: { ...mcp, servers: { ...servers, [BUS_SERVER_NAME]: wanted } },
    }
    if (JSON.stringify(next) === JSON.stringify(config)) {
      return { ok: true, changed: false }
    }
    fs.writeFileSync(file, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 })
    return { ok: true, changed: true }
  } catch (err) {
    return { ok: false, changed: false, error: `zcode project config write failed: ${String(err instanceof Error ? err.message : err).slice(0, 120)}` }
  }
}

function tomlString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** The grok `[mcp_servers.ultra-ralph]` stanza for a node workspace. */
export function grokBusTomlSnippet(bridgePath: string, execPath: string): string {
  return [
    '',
    `# Registered by Ultra Ralph (agent bus) — safe to delete when the app is uninstalled.`,
    `[mcp_servers.${BUS_SERVER_NAME}]`,
    `command = ${tomlString(execPath)}`,
    `args = [${tomlString(bridgePath)}]`,
    `env = { ELECTRON_RUN_AS_NODE = "1" }`,
    `enabled = true`,
    `startup_timeout_sec = 60`,
    // grok's default tool timeout is 60s — fatal for consults (verified: ~/.grok/README.md)
    `tool_timeout_sec = ${Math.round(BUS_TOOL_TIMEOUT_MS / 1000)}`,
    '',
  ].join('\n')
}

/** Project-scoped grok config inside the node workspace. If the seeded project
 *  already carries a `.grok/config.toml`, our table is APPENDED at the end —
 *  valid TOML regardless of prior tables — unless it already defines ours. */
export function ensureGrokBusConfig(opts: { workspace: string; bridgePath: string; execPath: string }): RegistrationResult {
  const dir = path.join(opts.workspace, '.grok')
  const file = path.join(dir, 'config.toml')
  const ours = `[mcp_servers.${BUS_SERVER_NAME}]`
  try {
    fs.mkdirSync(dir, { recursive: true })
    let existing = ''
    try {
      existing = fs.readFileSync(file, 'utf8')
    } catch {
      /* fresh file */
    }
    if (existing.includes(ours)) return { ok: true, changed: false }
    fs.writeFileSync(file, existing + grokBusTomlSnippet(opts.bridgePath, opts.execPath), { mode: 0o600 })
    return { ok: true, changed: true }
  } catch (err) {
    return { ok: false, changed: false, error: `grok config write failed: ${String(err instanceof Error ? err.message : err).slice(0, 120)}` }
  }
}
