import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import type { DriverEventT } from '../../shared/contracts/run'
import { createPtyDriver } from '../pty-driver'
import { createPtyRegistry } from '../pty-registry'
import { seedIsolatedWorkspace } from '../project-workspace'
import { createLiveBus } from './live'

/**
 * REAL-AGENT verification (docs/platform/agent-bus.md E2/E3/E4) — SKIPPED
 * unless ULTRA_LIVE_ZCODE=1 / ULTRA_LIVE_GROK=1 (deliberate: boots the real
 * harness CLI, minutes per run). The harness under test comes from
 * ULTRA_LIVE_BUS_AGENT (zcode|grok, default zcode), the binary from
 * ULTRA_LIVE_CLI_ZCODE / ULTRA_LIVE_CLI_GROK.
 *
 *   ULTRA_LIVE_ZCODE=1 ULTRA_LIVE_CLI_ZCODE=~/.local/bin/zcode \
 *     PATH="/opt/homebrew/bin:$PATH" npx vitest run src/run-host/bus/live-verify.test.ts
 *
 * Proves the full vertical: real harness → MCP stdio bridge → broker → hub →
 * driver settle (report path), and node→node consult through the same stack.
 * Scheduled harnesses may raise Permission dialogs; the watcher answers digit
 * keys (the interactive product answers them from the Execution tab).
 */


const BRIDGE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'resources', 'ultra-mcp-bridge.cjs')
const NODE_TIMEOUT_MS = 8 * 60_000

/** Answer zcode permission/question dialogs with the first option (digit keys)
 *  on EVERY session — consults are unattended by design. Verification shim
 *  only; the product answers these interactively in the Execution tab. */
function makeDialogWatcher(registryOf: () => ReturnType<typeof createPtyRegistry>): {
  onState: (info: { sessionId: string; state: string }) => void
  onBytes: (sessionId: string, text: string) => void
} {
  const tails = new Map<string, string>()
  const lastAnswer = new Map<string, number>()
  return {
    onState(info) {
      if (info.state === 'starting') registryOf().attach(info.sessionId)
    },
    onBytes(sessionId, chunk) {
      // Match on ANSI-stripped text — TUIs interleave escape codes mid-word.
      const strip = (t: string): string =>
        t.replace(/\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x1b]*(?:\x1b\\|\x07)?|\x1b[()][0-9A-B]/g, '')
      // Wide window: single-shot dialogs (grok's folder trust) paint ONCE in an
      // early burst — a small rolling tail would scroll them out between flushes.
      const tail = strip((tails.get(sessionId) ?? '') + chunk).slice(-4_000)
      tails.set(sessionId, tail)
      if (Date.now() - (lastAnswer.get(sessionId) ?? 0) < 4_000) return
      // Trust dialogs take y+Enter; permission/question dialogs take option '1'.
      if (/Do you trust/i.test(tail)) {
        lastAnswer.set(sessionId, Date.now())
        registryOf().write(sessionId, Buffer.from('y', 'utf8'))
        setTimeout(() => registryOf().write(sessionId, Buffer.from('\r', 'utf8')), 150)
        console.log(`[watch ${sessionId}] answered a trust dialog`)
        return
      }
      if (/ermission|uestion to approve|Allow /i.test(tail)) {
        lastAnswer.set(sessionId, Date.now())
        registryOf().write(sessionId, Buffer.from('1', 'utf8'))
        setTimeout(() => registryOf().write(sessionId, Buffer.from('\r', 'utf8')), 150)
        console.log(`[watch ${sessionId}] answered a dialog`)
      }
    },
  }
}

function makeEvents() {
  const events: DriverEventT[] = []
  return { events, emit: (e: DriverEventT) => events.push(e) }
}

const HARNESS = process.env.ULTRA_LIVE_BUS_AGENT === 'grok' ? 'grok' : 'zcode'
const HARNESS_CLI = process.env[`ULTRA_LIVE_CLI_${HARNESS.toUpperCase()}`] ?? HARNESS
const RUN = HARNESS === 'grok' ? process.env.ULTRA_LIVE_GROK === '1' : process.env.ULTRA_LIVE_ZCODE === '1'
const d = describe.skipIf(!RUN)

d('live bus — real harness vertical', () => {
  const roots: string[] = []
  const transcript = fs.createWriteStream('/tmp/bus-live-transcript.log')
  const decoder = new TextDecoder()
  let registry!: ReturnType<typeof createPtyRegistry>
  const watcher = makeDialogWatcher(() => registry)
  registry = createPtyRegistry({
    onState: (info) => {
      transcript.write(`\n[[${info.sessionId} ${info.nodeId} state=${info.state}]]\n`)
      watcher.onState(info)
    },
    onAttached: () => {},
    onDataChunk: (sessionId, _seq, bytes) => {
      const text = decoder.decode(bytes)
      transcript.write(text)
      watcher.onBytes(sessionId, text)
    },
  })
  let bus: ReturnType<typeof createLiveBus> | null = null

  afterAll(async () => {
    await bus?.stop()
    await registry.killAll()
    transcript.end()
    for (const root of roots.splice(0)) {
      try {
        fs.rmSync(root, { recursive: true, force: true })
      } catch {
        /* best effort */
      }
    }
  })

  function setup(): { ws: string; bus: NonNullable<typeof bus>; events: DriverEventT[] } {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-live-proj-'))
    roots.push(projectRoot)
    fs.writeFileSync(path.join(projectRoot, 'README.md'), '# bus verify project\n')
    // grok resolves project config by walking cwd → GIT ROOT; a non-repo
    // project would silently skip .grok/config.toml. Real projects are repos.
    execFileSync('git', ['init', '-q'], { cwd: projectRoot })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A'], { cwd: projectRoot })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: projectRoot })
    const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-live-ws-'))
    const manifestRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-live-man-'))
    roots.push(wsRoot, manifestRoot)
    const events: DriverEventT[] = []
    const statuses = new Map<string, string>()
    const b = createLiveBus({
      runId: 'run-buslive1',
      env: { ...process.env, ULTRA_BUS_BRIDGE: BRIDGE } as Record<string, string | undefined>,
      projectRoot,
      wsRoot,
      manifestRoot,
      skillsByNode: {},
      registry,
      agentOf: () => HARNESS,
      routeFor: () => ({ command: HARNESS_CLI, args: [] }),
      statusOf: (id) => statuses.get(id) ?? 'queued',
      roleOf: () => '',
      labelOf: (id) => id,
      agentNodeIds: ['node-a', 'node-b'],
      emitExternal: () => true,
      signal: new AbortController().signal,
    })
    const ws = fs.mkdtempSync(path.join(wsRoot, 'w-'))
    seedIsolatedWorkspace(projectRoot, ws)
    roots.push(ws)
    b.attachWorkspace('node-a', ws)
    b.attachWorkspace('node-b', ws)
    return { ws, bus: b, events }
  }

  it('E2: ultra_report settles the node and lands as payload', { timeout: NODE_TIMEOUT_MS }, async () => {
    const { ws, bus: b } = setup()
    bus = b
    await b.start()
    const driver = createPtyDriver({
      registry,
      runId: 'run-buslive1',
      agent: HARNESS,
      command: HARNESS_CLI,
      args: [],
      prompts: () =>
        'Do not explore the project. Immediately call the ultra_report tool (from the ultra-ralph MCP server) with summary exactly "BUS VERIFY OK" and data {"ok": true}. That is the whole task.',
      workspaces: () => ws,
      timeoutMs: NODE_TIMEOUT_MS,
      env: b.agentEnv('node-a'),
      bus: { hub: b.hub, outputKind: () => 'text' },
    })
    const { events: driverEvents, emit } = makeEvents()
    await driver.runNode(emit, new AbortController().signal, 'node-a', 1, [])
    const last = driverEvents.filter((e) => e.type === 'node-status').at(-1) as { status: string }
    expect(last.status).toBe('ok')
    const report = b.hub.peek('node:node-a')
    expect(report?.summary).toContain('BUS VERIFY OK')
  })

  it('E3: node consults node-b through the broker', { timeout: NODE_TIMEOUT_MS * 2 }, async () => {
    const { ws, bus: b } = setup()
    bus = b
    await b.start()
    b.hub.register('node:node-a')
    const { events: driverEvents } = makeEvents()
    const driver = createPtyDriver({
      registry,
      runId: 'run-buslive1',
      agent: HARNESS,
      command: HARNESS_CLI,
      args: [],
      prompts: () =>
        'Use the ultra_agents tool to see the roster. Then use ultra_consult to ask node-b exactly: "Reply with the single word PONG and nothing else". When the consult returns, call ultra_report with a summary containing the word node-b answered with. That is the whole task.',
      workspaces: () => ws,
      timeoutMs: NODE_TIMEOUT_MS * 2,
      env: b.agentEnv('node-a'),
      bus: { hub: b.hub, outputKind: () => 'text' },
    })
    await driver.runNode((e) => {
      driverEvents.push(e)
    }, new AbortController().signal, 'node-a', 1, [])
    const last = driverEvents.filter((e) => e.type === 'node-status').at(-1) as { status: string }
    expect(last.status).toBe('ok')
    const report = b.hub.peek('node:node-a')
    expect((report?.summary ?? '').toUpperCase()).toContain('PONG')
  })
})
