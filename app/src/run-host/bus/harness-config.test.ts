import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  busEnvFor,
  ensureGrokBusConfig,
  ensureZcodeBusConfig,
  grokBusTomlSnippet,
  resolveBridgePath,
  zcodeServerEntry,
  BUS_SERVER_NAME,
} from './harness-config'

describe('bus env', () => {
  it('carries socket/token/node plus optional role, ref, tools', () => {
    expect(busEnvFor({ socketPath: '/tmp/s.sock', token: 't'.repeat(32), nodeId: 'node-a' })).toEqual({
      ULTRA_BUS_SOCKET: '/tmp/s.sock',
      ULTRA_BUS_TOKEN: 't'.repeat(32),
      ULTRA_BUS_NODE: 'node-a',
    })
    const full = busEnvFor({
      socketPath: '/tmp/s.sock',
      token: 't'.repeat(32),
      nodeId: 'node-b',
      role: 'consult',
      tools: ['ultra_report'],
      ref: 'consult-1',
    })
    expect(full).toMatchObject({
      ULTRA_BUS_ROLE: 'consult',
      ULTRA_BUS_TOOLS: 'ultra_report',
      ULTRA_BUS_REF: 'consult-1',
    })
  })
})

describe('zcode project registration', () => {
  let ws = ''
  beforeEach(() => {
    ws = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-zcode-ws-'))
  })
  afterEach(() => {
    try {
      fs.rmSync(ws, { recursive: true, force: true })
    } catch {
      /* best effort */
    }
  })

  const file = (): string => path.join(ws, '.zcode', 'config.json')
  const read = (): Record<string, unknown> => JSON.parse(fs.readFileSync(file(), 'utf8')) as Record<string, unknown>

  it('installs the static entry into the workspace config, preserving other keys', () => {
    fs.mkdirSync(path.join(ws, '.zcode'), { recursive: true })
    fs.writeFileSync(file(), JSON.stringify({ permission: { mode: 'build' }, mcp: { servers: { other: { type: 'stdio', command: 'foo' } } } }))
    const result = ensureZcodeBusConfig({ workspace: ws, bridgePath: '/bridge.cjs', execPath: '/Applications/App.app/Contents/MacOS/App' })
    expect(result).toMatchObject({ ok: true, changed: true })
    const config = read()
    expect(config.permission).toEqual({ mode: 'build' })
    const servers = (config.mcp as { servers: Record<string, unknown> }).servers
    expect(servers[BUS_SERVER_NAME]).toEqual(zcodeServerEntry('/bridge.cjs', '/Applications/App.app/Contents/MacOS/App'))
    expect(servers.other).toEqual({ type: 'stdio', command: 'foo' })
  })

  it('creates the config fresh when the workspace has none', () => {
    const result = ensureZcodeBusConfig({ workspace: ws, bridgePath: '/bridge.cjs', execPath: '/exec' })
    expect(result).toMatchObject({ ok: true, changed: true })
    expect((read().mcp as { servers: Record<string, unknown> }).servers[BUS_SERVER_NAME]).toBeDefined()
  })

  it('is idempotent', () => {
    expect(ensureZcodeBusConfig({ workspace: ws, bridgePath: '/bridge.cjs', execPath: '/exec' }).changed).toBe(true)
    expect(ensureZcodeBusConfig({ workspace: ws, bridgePath: '/bridge.cjs', execPath: '/exec' })).toMatchObject({ ok: true, changed: false })
  })

  it('refuses to touch a malformed pre-existing config', () => {
    fs.mkdirSync(path.join(ws, '.zcode'), { recursive: true })
    fs.writeFileSync(file(), '{ not json')
    const result = ensureZcodeBusConfig({ workspace: ws, bridgePath: '/bridge.cjs', execPath: '/exec' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('malformed')
    expect(fs.readFileSync(file(), 'utf8')).toBe('{ not json')
  })

  it('server entry shape is within the verified zcode schema', () => {
    const entry = zcodeServerEntry('/bridge.cjs', '/exec') as Record<string, unknown>
    // strict schema: {type,command,args,cwd?,env?,enabled?,timeoutMs?,protocolVersion?}
    expect(Object.keys(entry).sort()).toEqual(['args', 'command', 'enabled', 'env', 'timeoutMs', 'type'])
  })
})

describe('grok registration', () => {
  let ws = ''
  beforeEach(() => {
    ws = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-grok-ws-'))
  })
  afterEach(() => {
    try {
      fs.rmSync(ws, { recursive: true, force: true })
    } catch {
      /* best effort */
    }
  })

  it('writes a project-scoped config with explicit timeouts', () => {
    const result = ensureGrokBusConfig({ workspace: ws, bridgePath: '/bridge.cjs', execPath: '/exec' })
    expect(result).toMatchObject({ ok: true, changed: true })
    const toml = fs.readFileSync(path.join(ws, '.grok', 'config.toml'), 'utf8')
    expect(toml).toContain('[mcp_servers.ultra-ralph]')
    expect(toml).toContain('command = "/exec"')
    expect(toml).toContain('args = ["/bridge.cjs"]')
    expect(toml).toContain('tool_timeout_sec = 1800')
  })

  it('is idempotent and appends alongside an existing project config', () => {
    fs.mkdirSync(path.join(ws, '.grok'))
    fs.writeFileSync(path.join(ws, '.grok', 'config.toml'), '[mcp_servers.own]\ncommand = "x"\n')
    expect(ensureGrokBusConfig({ workspace: ws, bridgePath: '/b', execPath: '/e' }).changed).toBe(true)
    expect(ensureGrokBusConfig({ workspace: ws, bridgePath: '/b', execPath: '/e' }).changed).toBe(false)
    const toml = fs.readFileSync(path.join(ws, '.grok', 'config.toml'), 'utf8')
    expect(toml).toContain('[mcp_servers.own]')
    expect(toml.indexOf('[mcp_servers.own]')).toBeLessThan(toml.indexOf('[mcp_servers.ultra-ralph]'))
  })

  it('snippet escapes windows-style paths', () => {
    expect(grokBusTomlSnippet('C:\\b.cjs', 'C:\\e.exe')).toContain('"C:\\\\b.cjs"')
  })
})

describe('bridge path resolution', () => {
  it('env override wins', () => {
    expect(resolveBridgePath({ ULTRA_BUS_BRIDGE: '/x/bridge.cjs' })).toBe('/x/bridge.cjs')
  })

  it('throws when unresolvable and no resourcesPath exists', () => {
    const original = (process as unknown as { resourcesPath?: string }).resourcesPath
    try {
      delete (process as unknown as { resourcesPath?: string }).resourcesPath
      expect(() => resolveBridgePath({})).toThrow('ULTRA_BUS_BRIDGE')
    } finally {
      if (original !== undefined) {
        (process as unknown as { resourcesPath?: string }).resourcesPath = original
      }
    }
  })
})
