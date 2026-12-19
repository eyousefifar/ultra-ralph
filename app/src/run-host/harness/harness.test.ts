import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseDroidResult, runDroid } from './droid'
import { grokTurnPrompt, runGrok } from './grok'
import { runGrokPlan } from './grok-plan'
import { createLiveDriver } from './live-driver'
import { resolveAgentRoute } from './resolve'
import { publicDetail } from './spawn'
import { runCodex } from './codex'
import { runStreamJson, claudeArgs } from './stream-json'

function writeCli(name: string, body: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-cli-'))
  const command = path.join(dir, name)
  fs.writeFileSync(command, `#!${process.execPath}\n${body}`)
  fs.chmodSync(command, 0o755)
  return command
}

const droidBody = `
const fs = require('node:fs')
const write = process.argv.includes('--skip-permissions-unsafe')
if (process.env.ULTRA_EXPECT === 'read' && write) process.exit(2)
if (process.env.ULTRA_EXPECT === 'write' && !write) process.exit(3)
const file = process.argv[process.argv.indexOf('-f') + 1]
const line = JSON.stringify({ type: 'result', subtype: 'success', result: fs.readFileSync(file, 'utf8').trim() })
process.stdout.write(line + '\\n', () => process.exit(0))
`

describe('harness routes', () => {
  it('keeps an env CLI on the paste path ahead of PATH', () => {
    const route = resolveAgentRoute({ ULTRA_LIVE_CLI_ZCODE: '/bin/sh' }, 'zcode', () => '/usr/bin/droid')
    expect(route).toEqual({ kind: 'pty', command: '/bin/sh', args: [] })
  })

  it('uses the installed binary when no env route is set', () => {
    const route = resolveAgentRoute({}, 'grok', (bin) => (bin === 'grok' ? '/bin/grok' : null))
    expect(route).toEqual({ kind: 'harness', agent: 'grok', command: '/bin/grok' })
  })

  it('is missing when the lookup finds nothing', () => {
    expect(resolveAgentRoute({}, 'zcode', () => null)).toEqual({ kind: 'missing' })
    expect(resolveAgentRoute({ PATH: '' }, 'nope')).toEqual({ kind: 'missing' })
  })
})

describe('droid result', () => {
  it('reads the last result line and redacts long tokens', () => {
    expect(parseDroidResult('noise\n{"type":"result","subtype":"success","result":"pong"}')).toBe('pong')
    expect(publicDetail(`x ${'a'.repeat(30)}`)).toContain('…')
    expect(() => parseDroidResult('not-json')).toThrow(/did not return JSON/)
  })

  it('omits the write flag for a read-only turn', async () => {
    const command = writeCli('droid', droidBody)
    const text = await runDroid({
      command,
      cwd: os.tmpdir(),
      prompt: 'pong',
      model: '',
      access: 'read',
      env: { ...process.env, ULTRA_EXPECT: 'read' },
      timeoutMs: 10_000,
    })
    expect(text).toBe('pong')
  })

  it('passes the write flag for a canvas turn', async () => {
    const command = writeCli('droid', droidBody)
    const text = await runDroid({
      command,
      cwd: os.tmpdir(),
      prompt: 'edit',
      model: 'glm-5.3-flash',
      access: 'write',
      env: { ...process.env, ULTRA_EXPECT: 'write' },
      timeoutMs: 10_000,
    })
    expect(text).toBe('edit')
  })
})

describe('grok chat plan', () => {
  it('tells a write turn to land files before it answers', () => {
    expect(grokTurnPrompt('read', 'Report.')).toBe('Report.')
    expect(grokTurnPrompt('write', 'Write index.html.')).toContain('write those files')
  })

  it('returns the structured plan from a one-shot fixture', async () => {
    const command = writeCli(
      'grok',
      `
process.stdout.write(JSON.stringify({ structuredOutput: { reply: 'Laid down Idea.', agents: [] } }), () => process.exit(0))
`,
    )
    await expect(runGrokPlan({ command, prompt: 'build it', timeoutMs: 10_000 })).resolves.toContain('Laid down Idea.')
  })
})

describe('protocol fixtures', () => {
  it('collects a grok ACP chunk and stops on stopReason', async () => {
    const command = writeCli(
      'grok',
      `
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n')
  if (msg.method === 'initialize') reply({ protocolVersion: 1, authMethods: [{ id: 'cached_token' }] })
  else if (msg.method === 'authenticate') reply({})
  else if (msg.method === 'session/new') reply({ sessionId: 's1', models: { currentModelId: 'grok-4.7' } })
  else if (msg.method === 'session/prompt') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'pong' } } } }) + '\\n')
    reply({ stopReason: 'end_turn' })
  } else if (msg.id !== undefined) reply({})
})
`,
    )
    await expect(runGrok({ command, cwd: os.tmpdir(), prompt: 'hi', model: '', access: 'read', timeoutMs: 10_000 })).resolves.toBe('pong')
  })

  it('passes per-run MCP servers to the grok ACP session', async () => {
    const command = writeCli(
      'grok',
      `
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n')
  if (msg.method === 'initialize') reply({ protocolVersion: 1, authMethods: [{ id: 'cached_token' }] })
  else if (msg.method === 'authenticate') reply({})
  else if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(msg.params.mcpServers) } } } }) + '\\n')
    reply({ sessionId: 's1', models: { currentModelId: 'grok-4.7' } })
  } else if (msg.method === 'session/prompt') reply({ stopReason: 'end_turn' })
  else if (msg.id !== undefined) reply({})
})
`,
    )
    const text = await runGrok({
      command,
      cwd: os.tmpdir(),
      prompt: 'hi',
      model: '',
      access: 'write',
      timeoutMs: 10_000,
      mcpServers: [{ name: 'ultra-ui', command: '/usr/bin/node', args: ['ui-bridge.cjs'] }],
    })
    expect(JSON.parse(text)).toEqual([
      { name: 'ultra-ui', command: '/usr/bin/node', args: ['ui-bridge.cjs'] },
    ])
  })

  it('prefers claude assistant chunks over the repeated result line', async () => {
    const command = writeCli(
      'claude',
      `
process.stdout.write(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'hello' }] } }) + '\\n')
process.stdout.write(JSON.stringify({ type: 'result', result: 'hello' }) + '\\n', () => process.exit(0))
`,
    )
    const text = await runStreamJson({ command, args: claudeArgs('read'), cwd: os.tmpdir(), timeoutMs: 10_000, label: 'claude', stdin: 'hi' })
    expect(text).toBe('hello')
  })

  it('reads a codex turn from the fixture subset', async () => {
    const command = writeCli(
      'codex',
      `
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n')
  if (msg.method === 'initialize') reply({})
  else if (msg.method === 'thread/start') reply({ thread: { id: 't1' } })
  else if (msg.method === 'turn/start') reply({ text: 'codex-ok' })
  else if (msg.id !== undefined) reply({})
})
`,
    )
    await expect(runCodex({ command, cwd: os.tmpdir(), prompt: 'hi', timeoutMs: 10_000 })).resolves.toBe('codex-ok')
  })
})

describe('live driver', () => {
  it('fails a missing route without pasting', async () => {
    const events: Array<{ status?: string; sentence?: string }> = []
    const driver = createLiveDriver({
      registry: {} as never,
      runId: 'run-test',
      agent: 'zcode',
      command: '',
      args: [],
      prompts: () => 'hi',
      workspaces: () => os.tmpdir(),
    })
    await driver.runNode((event) => events.push(event), new AbortController().signal, 'node-a', 1)
    expect(events).toEqual([
      {
        type: 'node-status',
        nodeId: 'node-a',
        status: 'failed',
        sentence: 'The route is missing for zcode. Nothing was written.',
        body: 'The route is missing for zcode. Nothing was written.',
      },
    ])
  })
})
