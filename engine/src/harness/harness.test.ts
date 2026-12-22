import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { parseDroidResult, runDroid } from "./droid";
import { grokTurnPrompt, runGrok } from "./grok";
import { runGrokPlan } from "./grok-plan";
import { createLiveDriver } from "./live-driver";
import { resolveAgentRoute } from "./resolve";
import { publicDetail } from "./spawn";
import { runCodex } from "./codex";
import { runStreamJson, claudeArgs, geminiArgs } from "./stream-json";
import { runHarnessTurn } from "./turn";

function writeCli(name: string, body: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-cli-"));
  const command = path.join(dir, name);
  fs.writeFileSync(command, `#!${process.execPath}\n${body}`);
  fs.chmodSync(command, 0o755);
  return command;
}

const droidBody = `
const fs = require('node:fs')
const write = process.argv.includes('--skip-permissions-unsafe')
if (process.env.ULTRA_EXPECT === 'read' && write) process.exit(2)
if (process.env.ULTRA_EXPECT === 'write' && !write) process.exit(3)
const file = process.argv[process.argv.indexOf('-f') + 1]
const line = JSON.stringify({ type: 'result', subtype: 'success', result: fs.readFileSync(file, 'utf8').trim() })
process.stdout.write(line + '\\n', () => process.exit(0))
`;

describe("harness routes", () => {
  it("keeps an env CLI on the paste path ahead of PATH", () => {
    const route = resolveAgentRoute({ ULTRA_LIVE_CLI_ZCODE: "/bin/sh" }, "zcode", () => "/usr/bin/droid");
    expect(route).toEqual({ kind: "pty", command: "/bin/sh", args: [] });
  });

  it("uses the installed binary when no env route is set", () => {
    const route = resolveAgentRoute({}, "grok", (bin) => (bin === "grok" ? "/bin/grok" : null));
    expect(route).toEqual({
      kind: "harness",
      agent: "grok",
      command: "/bin/grok",
    });
  });

  it("routes omp to the installed binary as a harness turn", () => {
    const route = resolveAgentRoute({}, "omp", (bin) => (bin === "omp" ? "/usr/local/bin/omp" : null));
    expect(route).toEqual({
      kind: "harness",
      agent: "omp",
      command: "/usr/local/bin/omp",
    });
  });

  it("is missing when the lookup finds nothing", () => {
    expect(resolveAgentRoute({}, "zcode", () => null)).toEqual({
      kind: "missing",
    });
    expect(resolveAgentRoute({ PATH: "" }, "nope")).toEqual({
      kind: "missing",
    });
  });
});

describe("droid result", () => {
  it("reads the last result line and redacts long tokens", () => {
    expect(parseDroidResult('noise\n{"type":"result","subtype":"success","result":"pong"}')).toBe("pong");
    expect(publicDetail(`x ${"a".repeat(30)}`)).toContain("…");
    expect(() => parseDroidResult("not-json")).toThrow(/did not return JSON/);
  });

  it("omits the write flag for a read-only turn", async () => {
    const command = writeCli("droid", droidBody);
    const text = await runDroid({
      command,
      cwd: os.tmpdir(),
      prompt: "pong",
      model: "",
      access: "read",
      env: { ...process.env, ULTRA_EXPECT: "read" },
      timeoutMs: 10_000,
    });
    expect(text).toBe("pong");
  });

  it("passes the write flag for a canvas turn", async () => {
    const command = writeCli("droid", droidBody);
    const text = await runDroid({
      command,
      cwd: os.tmpdir(),
      prompt: "edit",
      model: "glm-5.3-flash",
      access: "write",
      env: { ...process.env, ULTRA_EXPECT: "write" },
      timeoutMs: 10_000,
    });
    expect(text).toBe("edit");
  });
});

describe("grok chat plan", () => {
  it("tells a write turn to land files before it answers", () => {
    expect(grokTurnPrompt("read", "Report.")).toBe("Report.");
    expect(grokTurnPrompt("write", "Write index.html.")).toContain("write those files");
  });

  it("returns the structured plan from a one-shot fixture", async () => {
    const command = writeCli(
      "grok",
      `
process.stdout.write(JSON.stringify({ structuredOutput: { reply: 'Laid down Idea.', agents: [] } }), () => process.exit(0))
`,
    );
    await expect(runGrokPlan({ command, prompt: "build it", timeoutMs: 10_000 })).resolves.toContain("Laid down Idea.");
  });
});

describe("protocol fixtures", () => {
  it("collects a grok ACP chunk and stops on stopReason", async () => {
    const command = writeCli(
      "grok",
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
    );
    await expect(
      runGrok({
        command,
        cwd: os.tmpdir(),
        prompt: "hi",
        model: "",
        access: "read",
        timeoutMs: 10_000,
      }),
    ).resolves.toBe("pong");
  });

  it("passes per-run MCP servers to the grok ACP session", async () => {
    const command = writeCli(
      "grok",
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
    );
    const text = await runGrok({
      command,
      cwd: os.tmpdir(),
      prompt: "hi",
      model: "",
      access: "write",
      timeoutMs: 10_000,
      mcpServers: [{ name: "ultra-ui", command: "/usr/bin/node", args: ["ui-bridge.cjs"] }],
    });
    expect(JSON.parse(text)).toEqual([{ name: "ultra-ui", command: "/usr/bin/node", args: ["ui-bridge.cjs"] }]);
  });

  it("prefers claude assistant chunks over the repeated result line", async () => {
    const command = writeCli(
      "claude",
      `
process.stdout.write(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'hello' }] } }) + '\\n')
process.stdout.write(JSON.stringify({ type: 'result', result: 'hello' }) + '\\n', () => process.exit(0))
`,
    );
    const text = await runStreamJson({
      command,
      args: claudeArgs("read"),
      cwd: os.tmpdir(),
      timeoutMs: 10_000,
      label: "claude",
      stdin: "hi",
    });
    expect(text).toBe("hello");
  });

  it("reads a codex turn from the fixture subset", async () => {
    const command = writeCli(
      "codex",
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
    );
    await expect(runCodex({ command, cwd: os.tmpdir(), prompt: "hi", timeoutMs: 10_000 })).resolves.toBe("codex-ok");
  });

  it("passes the selected model to claude, gemini, and codex", async () => {
    expect(claudeArgs("read", "sonnet")).toContain("--model");
    expect(claudeArgs("read", "sonnet")).toContain("sonnet");
    expect(claudeArgs("read")).not.toContain("--model");
    expect(geminiArgs("hi", "gemini-2.5-pro")).toEqual([
      "-p",
      "--output-format",
      "stream-json",
      "-m",
      "gemini-2.5-pro",
      "hi",
    ]);
    expect(geminiArgs("hi")).not.toContain("-m");

    const command = writeCli(
      "codex",
      `
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
let model = ''
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n')
  if (msg.method === 'initialize') reply({})
  else if (msg.method === 'thread/start') { model = msg.params.model || ''; reply({ thread: { id: 't1' } }) }
  else if (msg.method === 'turn/start') reply({ text: model })
  else if (msg.id !== undefined) reply({})
})
`,
    );
    await expect(
      runCodex({ command, cwd: os.tmpdir(), prompt: "hi", model: "gpt-x", timeoutMs: 10_000 }),
    ).resolves.toBe("gpt-x");
  });
});

describe("omp ACP driver", () => {
  const ompBody = `
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
let model = ''
let mode = 'default'
let mcpServers = []
let lastPrompt = ''
let lastPromptId = 0
let permission = null
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n')
const emit = () => {
  const text = JSON.stringify({ model, mode, permission, prompt: lastPrompt, mcpServers })
  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
  send({ jsonrpc: '2.0', id: lastPromptId, result: { stopReason: 'end_turn' } })
}
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [{ id: 'agent' }] } })
  else if (msg.method === 'authenticate') send({ jsonrpc: '2.0', id: msg.id, result: {} })
  else if (msg.method === 'session/new') {
    mcpServers = msg.params.mcpServers || []
    send({ jsonrpc: '2.0', id: msg.id, result: {
      sessionId: 's1',
      configOptions: [
        { id: 'mode', category: 'mode', currentValue: 'default', options: [{ value: 'default' }, { value: 'plan' }] },
        { id: 'model', category: 'model', currentValue: 'x/default' }
      ],
      modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'plan' }] }
    } })
  }
  else if (msg.method === 'session/set_mode') { mode = msg.params.modeId; send({ jsonrpc: '2.0', id: msg.id, result: {} }) }
  else if (msg.method === 'session/set_config_option') {
    if (msg.params.configId === 'model') model = msg.params.value
    else if (msg.params.configId === 'mode') mode = msg.params.value
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
  }
  else if (msg.method === 'session/prompt') {
    lastPrompt = msg.params.prompt[0].text
    lastPromptId = msg.id
    if (process.env.ULTRA_PERMISSION === '1') {
      send({ jsonrpc: '2.0', id: 99, method: 'session/request_permission', params: { sessionId: 's1', options: [{ optionId: 'allow_once', kind: 'allow_once' }] } })
    } else emit()
  }
  else if (msg.id === 99) {
    const outcome = msg.result && msg.result.outcome
    permission = outcome ? (outcome.optionId || outcome.outcome) : null
    emit()
  }
})
`;

  it("applies the selected model and read-only plan mode", async () => {
    const command = writeCli("omp", ompBody);
    const text = await runHarnessTurn({
      agent: "omp",
      command,
      cwd: os.tmpdir(),
      prompt: "hello",
      model: "x/read-model",
      access: "read",
      env: { ...process.env, ULTRA_PERMISSION: "1" },
      timeoutMs: 10_000,
    });
    expect(JSON.parse(text)).toEqual({
      model: "x/read-model",
      mode: "plan",
      permission: "cancelled",
      prompt: "hello",
      mcpServers: [],
    });
  });

  it("keeps write turns in default mode, allows permission, and passes MCP servers", async () => {
    const command = writeCli("omp", ompBody);
    const mcpServers = [{ name: "ultra-ui", command: "/usr/bin/node", args: ["ui-bridge.cjs"] }];
    const text = await runHarnessTurn({
      agent: "omp",
      command,
      cwd: os.tmpdir(),
      prompt: "edit",
      model: "x/write-model",
      access: "write",
      env: { ...process.env, ULTRA_PERMISSION: "1" },
      timeoutMs: 10_000,
      mcpServers,
    });
    expect(JSON.parse(text)).toEqual({
      model: "x/write-model",
      mode: "default",
      permission: "allow_once",
      prompt: "edit",
      mcpServers,
    });
  });

  it("aborts and times out a stalled omp turn", async () => {
    const stalled = writeCli(
      "omp",
      `
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  const send = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n')
  if (msg.method === 'initialize') send({ protocolVersion: 1, authMethods: [{ id: 'agent' }] })
  else if (msg.method === 'authenticate') send({})
  else if (msg.method === 'session/new') send({ sessionId: 's1', configOptions: [] })
})
`,
    );
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 80);
    await expect(
      runHarnessTurn({
        agent: "omp",
        command: stalled,
        cwd: os.tmpdir(),
        prompt: "wait",
        model: "",
        access: "read",
        signal: controller.signal,
        timeoutMs: 5_000,
      }),
    ).rejects.toThrow(/was stopped/);
    await expect(
      runHarnessTurn({
        agent: "omp",
        command: stalled,
        cwd: os.tmpdir(),
        prompt: "wait",
        model: "",
        access: "read",
        timeoutMs: 120,
      }),
    ).rejects.toThrow(/omp timed out/);
  });
});

describe("live driver", () => {
  it("fails a missing route without pasting", async () => {
    const events: Array<{
      type?: string;
      nodeId?: string;
      status?: string;
      sentence?: string;
      body?: string;
    }> = [];
    const driver = createLiveDriver({
      registry: {} as never,
      runId: "run-test",
      agent: "zcode",
      command: "",
      args: [],
      prompts: () => "hi",
      workspaces: () => os.tmpdir(),
    });
    await driver.runNode((event) => events.push(event), new AbortController().signal, "node-a", 1);
    expect(events).toEqual([
      {
        type: "node-status",
        nodeId: "node-a",
        status: "failed",
        sentence: "The route is missing for zcode. Nothing was written.",
        body: "The route is missing for zcode. Nothing was written.",
      },
    ]);
  });
});
