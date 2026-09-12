import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createCliDriver } from './cli-driver'
import { createRunEngine } from '../shared/run-host/run-engine'
import type { RunEventT } from '../shared/contracts/run'
import type { GraphDefT } from '../shared/contracts/graph'

const graph: GraphDefT = {
  id: 'g',
  nodes: [
    {
      id: 'node-a',
      agent: 'zcode',
      label: 'A',
      prompt: 'do the thing',
      inputs: [],
      output: { id: 'a-out', kind: 'json' },
    },
  ],
}

/** Writes a fake CLI script (Node) that speaks the NDJSON contract. Its body can
 *  `send(event)` lines and read `TASK.prompt` (injected by the driver on stdin). */
function writeCli(body: string): { command: string; args: string[] } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-cli-'))
  const file = path.join(dir, 'fake-cli.cjs')
  fs.writeFileSync(
    file,
    `let input = '';
process.stdin.on('data', (d) => { input += d });
process.stdin.on('end', () => {
  const TASK = JSON.parse(input);
  const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  ${body}
});
`,
  )
  return { command: process.execPath, args: [file] }
}

function makeEngine(cli: { command: string; args: string[] }, options: Record<string, unknown> = {}, prompts: () => string = () => 'do the thing') {
  const driver = createCliDriver({ ...cli, prompts, timeoutMs: 1_000 })
  const delivered: RunEventT[] = []
  const engine = createRunEngine(graph, driver, { runId: 'run-live', ...options })
  engine.onEvent((e: RunEventT) => delivered.push(e))
  return { engine, delivered }
}

describe('cli driver — engine host (inv.row17)', () => {
  it('spawns the CLI with the JSON contract and delivers its events', async () => {
    const cli = writeCli(`
      send({ type: "log", level: "info", line: "working on it" });
      send({ type: "usage", tokens: 100, costUsd: 0.01 });
      send({ type: "status", status: "ok" });
    `)
    const { engine, delivered } = makeEngine(cli)
    await engine.start()
    expect(delivered.some((e) => e.type === 'node-log' && 'line' in e && e.line === 'working on it')).toBe(true)
    expect(delivered.some((e) => e.type === 'node-usage' && 'tokens' in e && e.tokens === 100)).toBe(true)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'ok' })
  })

  it('the prompt reaches the CLI stdin as a JSON task line', async () => {
    const cli = writeCli(`
      const task = TASK;
      send({ type: "log", level: "info", line: "prompt: " + task.prompt });
      send({ type: "status", status: "ok" });
    `)
    const { engine, delivered } = makeEngine(cli)
    await engine.start()
    expect(
      delivered.some((e) => e.type === 'node-log' && 'line' in e && e.line === 'prompt: do the thing'),
    ).toBe(true)
  })

  it('a timeout kills the CLI and the run settles failed', async () => {
    const cli = writeCli(`setTimeout(() => process.exit(0), 60_000);`)
    const { engine, delivered } = makeEngine(cli, { timeoutMs: 150 })
    await expect(engine.start()).rejects.toThrow(/timed out/)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
    const statusFailures = delivered.filter(
      (e) => e.type === 'node-status' && 'status' in e && e.status === 'failed',
    )
    expect(statusFailures.length).toBeGreaterThan(0)
  })

  it('a CLI crash (non-zero exit) fails the run as a provider failure', async () => {
    const cli = writeCli(`process.exit(3);`)
    const { engine, delivered } = makeEngine(cli)
    let thrown: unknown
    try {
      await engine.start()
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(Error)
    expect((thrown as Error).message).toMatch(/provider failed/i)
    expect((thrown as Error).message).toMatch(/code 3/)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
  })

  it('a missing executable fails the node with the command in the reason and leaves no child', async () => {
    const missing = path.join(os.tmpdir(), `ultra-missing-${process.pid}-${Date.now()}`, 'no-such-cli')
    expect(fs.existsSync(missing)).toBe(false)
    const driver = createCliDriver({
      command: missing,
      args: [],
      prompts: () => 'do the thing',
      timeoutMs: 1_000,
    })
    const delivered: RunEventT[] = []
    const engine = createRunEngine(graph, driver, { runId: 'run-missing' })
    engine.onEvent((e: RunEventT) => delivered.push(e))
    let thrown: unknown
    try {
      await engine.start()
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(Error)
    expect((thrown as Error).message).toMatch(/executable not found/i)
    expect((thrown as Error).message).toContain(missing)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
  })

  it('cancel kills the CLI and settles the run cancelled', async () => {
    const cli = writeCli(`setTimeout(() => process.exit(0), 60_000);`)
    const { engine, delivered } = makeEngine(cli, { cancelGraceMs: 500 })
    const done = engine.start()
    setTimeout(() => engine.cancel(), 30)
    await done
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'cancelled' })
  })

  it('malformed NDJSON from the CLI fails the node (contract boundary)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-cli-'))
    const file = path.join(dir, 'bad.cjs')
    fs.writeFileSync(file, `process.stdout.write('not json\\n'); process.exit(0);`)
    const { engine, delivered } = makeEngine({ command: process.execPath, args: [file] })
    await expect(engine.start()).rejects.toThrow(/malformed NDJSON/)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
  })
})

describe('cli driver — P8 review r1 regressions', () => {
  it('an exit-0 CLI with NO terminal ok status fails the node (no false success)', async () => {
    const cli = writeCli(`process.exit(0);`) // silent success lie
    const { engine, delivered } = makeEngine(cli)
    await expect(engine.start()).rejects.toThrow(/without an ok status/)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
  })

  it('stderr is drained and reported when the CLI fails', async () => {
    const cli = writeCli(`process.stderr.write('boom diagnostics'); process.exit(2);`)
    const { engine } = makeEngine(cli)
    await expect(engine.start()).rejects.toThrow(/boom diagnostics/)
  })
})

describe('cli driver — P8 review r2 regressions', () => {
  it('an event with undeclared properties violates the closed contract', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-cli-'))
    const file = path.join(dir, 'rogue.cjs')
    fs.writeFileSync(
      file,
      `process.stdout.write(JSON.stringify({ type: 'status', status: 'running', rogue: true }) + '\\n');
       process.stdout.write(JSON.stringify({ type: 'status', status: 'ok' }) + '\\n');`,
    )
    const { engine, delivered } = makeEngine({ command: process.execPath, args: [file] })
    await expect(engine.start()).rejects.toThrow(/violates the contract/)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
  })

  it('CRLF-framed NDJSON events are accepted', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-cli-'))
    const file = path.join(dir, 'crlf.cjs')
    fs.writeFileSync(
      file,
      `process.stdout.write(JSON.stringify({ type: 'log', level: 'info', line: 'crlf line' }) + '\\r\\n');
       process.stdout.write(JSON.stringify({ type: 'status', status: 'ok' }) + '\\r\\n');`,
    )
    const { engine, delivered } = makeEngine({ command: process.execPath, args: [file] })
    await expect(engine.start()).resolves.toBeUndefined()
    expect(delivered.some((e) => e.type === 'node-log' && 'line' in e && e.line === 'crlf line')).toBe(true)
  })

  it('a stream chunk splitting a multibyte character does not corrupt the line', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-cli-'))
    const file = path.join(dir, 'utf8-split.cjs')
    fs.writeFileSync(
      file,
      `const line = Buffer.from(JSON.stringify({ type: 'log', level: 'info', line: 'SALAM'.replace('SALAM', String.fromCharCode(0x633, 0x644, 0x627, 0x645) + ' ok') }), 'utf8');
       // split INSIDE the two-byte leading char: byte 38 is its first byte
       process.stdout.write(line.subarray(0, 38));
       setTimeout(() => {
         process.stdout.write(line.subarray(38));
         process.stdout.write(Buffer.of(10)); // terminate the log line
         process.stdout.write(Buffer.from(JSON.stringify({ type: 'status', status: 'ok' })));
         process.stdout.write(Buffer.of(10));
       }, 15);`,
    )
    const { engine, delivered } = makeEngine({ command: process.execPath, args: [file] })
    await expect(engine.start()).resolves.toBeUndefined()
    const salam = String.fromCharCode(0x633, 0x644, 0x627, 0x645)
    expect(delivered.some((e) => e.type === 'node-log' && 'line' in e && e.line === salam + ' ok')).toBe(true)
  })

  it('a single-chunk burst of short lines is not mistaken for an unbounded line', async () => {
    const cli = writeCli(`
      for (let i = 0; i < 2000; i++) {
        process.stdout.write(JSON.stringify({ type: 'log', level: 'info', line: 'line-' + i }) + '\\n');
      }
      send({ type: 'status', status: 'ok' });
    `)
    const { engine } = makeEngine(cli)
    await expect(engine.start()).resolves.toBeUndefined()
  })

  it('a crashing leader still has its same-group grandchildren reaped', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-cli-'))
    const pidFile = path.join(dir, 'grand.pid')
    const grand = path.join(dir, 'grand.cjs')
    fs.writeFileSync(
      grand,
      `process.on('SIGTERM', () => {}); // TERM-ignoring grandchild
       require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
       setInterval(() => {}, 10_000);`,
    )
    // leader spawns the grandchild then crashes — the failure path, not
    // cancellation, must sweep the group (P8 review r3)
    const cli = writeCli(`
      require('node:child_process').spawn(process.execPath, [${JSON.stringify(grand)}], { stdio: 'ignore' });
      setTimeout(() => process.exit(3), 30);
    `)
    const { engine } = makeEngine(cli)
    await expect(engine.start()).rejects.toThrow(/code 3/)
    await expect
      .poll(
        () => {
          try {
            const pid = Number(fs.readFileSync(pidFile, 'utf8'))
            if (!pid) return true
            process.kill(pid, 0)
            return false
          } catch {
            return true
          }
        },
        { timeout: 5_000 },
      )
      .toBe(true)
  })

  it('an ok from a CLI that destroyed its stdin unread fails the node (R9-03)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-cli-'))
    const file = path.join(dir, 'noread.cjs')
    fs.writeFileSync(
      file,
      `process.stdin.destroy(); // never reads its task
       setTimeout(() => {
         process.stdout.write(JSON.stringify({ type: 'status', status: 'ok' }) + String.fromCharCode(10));
         process.exit(0);
       }, 30);`,
    )
    // a task larger than the 64kB kernel pipe buffer: the write cannot park in
    // the buffer, so the destroyed read end surfaces as EPIPE
    const { engine, delivered } = makeEngine({ command: process.execPath, args: [file] }, {}, () => 'x'.repeat(200_000))
    await expect(engine.start()).rejects.toThrow(/task delivery failed/)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
  })

  it('a status after the terminal ok is a contract violation, not success (R9-04)', async () => {
    const cli = writeCli(`
      send({ type: 'status', status: 'ok' });
      send({ type: 'status', status: 'running' });
      process.exit(0);
    `)
    const { engine, delivered } = makeEngine(cli)
    await expect(engine.start()).rejects.toThrow(/after terminal "ok"/)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
  })

  it('malformed UTF-8 bytes in CLI output fail the node instead of being rewritten (R9-05)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-cli-'))
    const file = path.join(dir, 'badutf8.cjs')
    fs.writeFileSync(
      file,
      `const NL = Buffer.from([10]);
       const bad = Buffer.from([0x7b, 0x22, 0x74, 0x22, 0x3a, 0x22, 0x6c, 0x22, 0x2c, 0x22, 0x6c, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]);
       process.stdout.write(bad); // {"t":"l","l":"<0xff>"} — 0xff alone is invalid UTF-8
       process.stdout.write(NL);
       setTimeout(() => {
         process.stdout.write(JSON.stringify({ type: 'status', status: 'ok' }) + NL);
         process.exit(0);
       }, 20);`,
    )
    const { engine, delivered } = makeEngine({ command: process.execPath, args: [file] })
    await expect(engine.start()).rejects.toThrow(/malformed UTF-8/)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
  })

  it('an unterminated stdout tail after a valid line fails the node (R4-04)', async () => {
    const cli = writeCli(`
      process.stdout.write(JSON.stringify({ type: 'status', status: 'ok' }) + String.fromCharCode(10));
      process.stdout.write('{"truncated": tru'); // no newline — a torn tail
      process.exit(0);
    `)
    const { engine, delivered } = makeEngine(cli)
    await expect(engine.start()).rejects.toThrow(/unterminated NDJSON tail/)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
  })

  it('an ok verdict still sweeps same-group descendants the leader left behind (R4-05)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-cli-'))
    const pidFile = path.join(dir, 'grand.pid')
    const grand = path.join(dir, 'grand.cjs')
    fs.writeFileSync(
      grand,
      `process.on('SIGTERM', () => {});
       require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
       setInterval(() => {}, 10_000);`,
    )
    const cli = writeCli(`
      require('node:child_process').spawn(process.execPath, [${JSON.stringify(grand)}], { stdio: 'ignore' });
      send({ type: 'status', status: 'ok' });
      process.exit(0);
    `)
    const { engine } = makeEngine(cli)
    await expect(engine.start()).resolves.toBeUndefined() // the run itself is ok
    await expect
      .poll(
        () => {
          try {
            const pid = Number(fs.readFileSync(pidFile, 'utf8'))
            if (!pid) return true
            process.kill(pid, 0)
            return false
          } catch {
            return true
          }
        },
        { timeout: 5_000 },
      )
      .toBe(true) // but nothing it spawned survives it
  })

  it('cancellation reaps TERM-ignoring grandchildren in the CLI process group', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-cli-'))
    const pidFile = path.join(dir, 'grand.pid')
    const grand = path.join(dir, 'grand.cjs')
    fs.writeFileSync(
      grand,
      `process.on('SIGTERM', () => {}); // TERM-ignoring grandchild
       require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
       setInterval(() => {}, 10_000);`,
    )
    const cli = writeCli(`
      // same process group as the CLI (no detached) — what a real agent's
      // subprocesses look like
      require('node:child_process').spawn(process.execPath, [${JSON.stringify(grand)}], { stdio: 'ignore' });
      setTimeout(() => process.exit(0), 60_000);
    `)
    const { engine } = makeEngine(cli, { cancelGraceMs: 500 })
    const done = engine.start()
    setTimeout(() => engine.cancel(), 60)
    await expect(done).resolves.toBeUndefined()
    await expect
      .poll(
        () => {
          try {
            const pid = Number(fs.readFileSync(pidFile, 'utf8'))
            if (!pid) return true
            process.kill(pid, 0)
            return false
          } catch {
            return true // ESRCH — the group KILL escalation reaped it
          }
        },
        { timeout: 5_000 },
      )
      .toBe(true)
  })
})

describe('cli driver — selected model on spawn and task', () => {
  const modelProbeBody = `
      send({ type: "log", level: "info", line: "argv: " + process.argv.slice(2).join(" ") });
      send({ type: "log", level: "info", line: "task-model: " + TASK.model });
      send({ type: "status", status: "ok" });
    `

  it('passes UNIQUE_MODEL_OMEGA as --model on argv and on the stdin task', async () => {
    const cli = writeCli(modelProbeBody)
    const driver = createCliDriver({
      ...cli,
      prompts: () => 'do the thing',
      models: () => 'UNIQUE_MODEL_OMEGA',
      timeoutMs: 1_000,
    })
    const delivered: RunEventT[] = []
    const engine = createRunEngine(graph, driver, { runId: 'run-live' })
    engine.onEvent((e: RunEventT) => delivered.push(e))
    await engine.start()
    expect(
      delivered.some((e) => e.type === 'node-log' && 'line' in e && e.line.includes('--model UNIQUE_MODEL_OMEGA')),
    ).toBe(true)
    expect(
      delivered.some((e) => e.type === 'node-log' && 'line' in e && e.line.includes('task-model: UNIQUE_MODEL_OMEGA')),
    ).toBe(true)
  })

  it('does not append --model or put UNIQUE_MODEL_OMEGA on the task when models is omitted', async () => {
    const cli = writeCli(modelProbeBody)
    const driver = createCliDriver({
      ...cli,
      prompts: () => 'do the thing',
      timeoutMs: 1_000,
    })
    const delivered: RunEventT[] = []
    const engine = createRunEngine(graph, driver, { runId: 'run-live' })
    engine.onEvent((e: RunEventT) => delivered.push(e))
    await engine.start()
    expect(delivered.some((e) => e.type === 'node-log' && 'line' in e && e.line.includes('--model'))).toBe(false)
    expect(delivered.some((e) => e.type === 'node-log' && 'line' in e && e.line.includes('UNIQUE_MODEL_OMEGA'))).toBe(
      false,
    )
  })

  it('does not append --model or put UNIQUE_MODEL_OMEGA on the task when models returns empty', async () => {
    const cli = writeCli(modelProbeBody)
    const driver = createCliDriver({
      ...cli,
      prompts: () => 'do the thing',
      models: () => '',
      timeoutMs: 1_000,
    })
    const delivered: RunEventT[] = []
    const engine = createRunEngine(graph, driver, { runId: 'run-live' })
    engine.onEvent((e: RunEventT) => delivered.push(e))
    await engine.start()
    expect(delivered.some((e) => e.type === 'node-log' && 'line' in e && e.line.includes('--model'))).toBe(false)
    expect(delivered.some((e) => e.type === 'node-log' && 'line' in e && e.line.includes('UNIQUE_MODEL_OMEGA'))).toBe(
      false,
    )
  })
})

describe('cli driver — upstream payload on the task', () => {
  const twoNodeGraph: GraphDefT = {
    id: 'g',
    nodes: [
      {
        id: 'node-a',
        agent: 'zcode',
        label: 'A',
        prompt: 'upstream',
        inputs: [],
        output: { id: 'a-out', kind: 'json' },
      },
      {
        id: 'node-b',
        agent: 'zcode',
        label: 'B',
        prompt: 'downstream',
        inputs: [],
        output: { id: 'b-out', kind: 'json' },
      },
    ],
  }

  it('puts UNIQUE_UPSTREAM_OMEGA on node-b TASK.inputs', async () => {
    const cli = writeCli(`
      if (TASK.nodeId === 'node-a') {
        send({ type: "log", level: "info", line: "UNIQUE_UPSTREAM_OMEGA" });
        send({ type: "status", status: "ok" });
      } else {
        send({ type: "log", level: "info", line: JSON.stringify(TASK.inputs || []) });
        send({ type: "status", status: "ok" });
      }
    `)
    const driver = createCliDriver({
      ...cli,
      prompts: (id) => (id === 'node-a' ? 'upstream' : 'downstream'),
      timeoutMs: 1_000,
    })
    const delivered: RunEventT[] = []
    const engine = createRunEngine(twoNodeGraph, driver, { runId: 'run-live' })
    engine.onEvent((e: RunEventT) => delivered.push(e))
    await engine.start()
    const bLogs = delivered.filter((e) => e.type === 'node-log' && 'nodeId' in e && e.nodeId === 'node-b')
    expect(bLogs.some((e) => 'line' in e && e.line.includes('UNIQUE_UPSTREAM_OMEGA'))).toBe(true)
  })
})

describe('cli driver — host cwd right', () => {
  it('an escaping cwd is refused before spawn — OUTSIDE_MARKER is never written', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-ws-'))
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-out-'))
    const marker = path.join(outside, 'OUTSIDE_MARKER')
    const cli = writeCli(`
      require('fs').writeFileSync(${JSON.stringify(marker)}, 'leaked');
      send({ type: 'status', status: 'ok' });
    `)
    const driver = createCliDriver({
      ...cli,
      prompts: () => 'do the thing',
      timeoutMs: 1_000,
      cwd: outside,
      workspaceRoot: workspace,
    })
    const delivered: RunEventT[] = []
    const engine = createRunEngine(graph, driver, { runId: 'run-live' })
    engine.onEvent((e: RunEventT) => delivered.push(e))
    await expect(engine.start()).rejects.toThrow(/cwd/i)
    expect(fs.existsSync(marker)).toBe(false)
    expect(delivered.at(-1)).toMatchObject({ type: 'run-finished', status: 'failed' })
    fs.rmSync(workspace, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  })
})
