import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { call, makeContext, waitFor } from "../fs/test-utils";
import { createChatModule } from "./index";

const roots: string[] = [];

function tmp(prefix = "ultra-chat-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function startMessage(agent = "claude", text = "Make a plan") {
  return {
    kind: "start" as const,
    agent,
    text,
    snapshot: {
      graph: "notes",
      agents: [],
      edges: [],
      order: [],
      memory: "",
      run: "",
    },
    pins: [],
  };
}

function script(text: string): string {
  const file = path.join(tmp("ultra-chat-script-"), "turn.sh");
  fs.writeFileSync(file, text, "utf8");
  return file;
}

function scratchHome(): string {
  return tmp("ultra-chat-home-");
}

afterEach(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
  roots.length = 0;
});

describe("chat turn RPC", () => {
  it("runs the override route with stdin and streams the result notice", async () => {
    const project = tmp("ultra-chat-project-");
    const turnScript = script(
      '#!/bin/sh\nprompt=$(cat)\ncase "$prompt" in *hello*) printf \'%s\' \'{"reply":"ok"}\';; *) exit 4;; esac\n',
    );
    const mod = createChatModule({
      env: {
        ULTRA_LIVE_CLI_CLAUDE: "/bin/sh",
        ULTRA_LIVE_CLI_ARGS_CLAUDE: turnScript,
      },
    });
    const ctx = makeContext();
    expect(
      await call(mod, "chat.turn", { projectRoot: project, message: startMessage("claude", "hello") }, ctx),
    ).toEqual({ ok: true });
    await waitFor(() => ctx.notices.length >= 2);
    expect(ctx.notices).toEqual([
      {
        method: "chat.turn",
        params: { kind: "result", text: '{"reply":"ok"}' },
      },
      { method: "chat.turn", params: { kind: "ended" } },
    ]);
  });

  it("reports a non-zero override exit as an error notice", async () => {
    const project = tmp("ultra-chat-project-");
    const failing = script("#!/bin/sh\ncat >/dev/null\nexit 7\n");
    const mod = createChatModule({
      env: {
        ULTRA_LIVE_CLI_CLAUDE: "/bin/sh",
        ULTRA_LIVE_CLI_ARGS_CLAUDE: failing,
      },
    });
    const ctx = makeContext();
    expect(
      await call(mod, "chat.turn", { projectRoot: project, message: startMessage("claude", "hello") }, ctx),
    ).toEqual({ ok: true });
    await waitFor(() => ctx.notices.length >= 2);
    expect(ctx.notices[0]).toMatchObject({
      method: "chat.turn",
      params: {
        kind: "error",
        text: expect.stringContaining("exited with code 7"),
      },
    });
    expect(ctx.notices[1]).toEqual({
      method: "chat.turn",
      params: { kind: "ended" },
    });
  });

  it("emits local errors for invalid messages and missing project roots", async () => {
    const mod = createChatModule({ env: {} });
    const project = tmp("ultra-chat-project-");
    const ctx = makeContext();
    expect(await call(mod, "chat.turn", { projectRoot: project, message: { kind: "bogus" } }, ctx)).toEqual({
      ok: false,
    });
    expect(ctx.notices).toEqual([
      {
        method: "chat.turn",
        params: { kind: "error", text: "invalid chat turn" },
      },
      { method: "chat.turn", params: { kind: "ended" } },
    ]);
    const ctx2 = makeContext();
    expect(
      await call(mod, "chat.turn", { projectRoot: path.join(project, "missing"), message: startMessage() }, ctx2),
    ).toEqual({ ok: false });
    expect(ctx2.notices).toEqual([
      {
        method: "chat.turn",
        params: {
          kind: "error",
          text: "No project is open. Nothing was written.",
        },
      },
      { method: "chat.turn", params: { kind: "ended" } },
    ]);
  });

  it("rejects experimental agents and reports missing routes without live calls", async () => {
    const mod = createChatModule({ env: {} });
    const project = tmp("ultra-chat-project-");
    const ctx = makeContext();
    expect(await call(mod, "chat.turn", { projectRoot: project, message: startMessage("codex") }, ctx)).toEqual({
      ok: true,
    });
    await waitFor(() => ctx.notices.length >= 2);
    expect(ctx.notices[0]).toMatchObject({
      method: "chat.turn",
      params: { kind: "error", text: expect.stringContaining("experimental") },
    });
    expect(ctx.notices[1]).toEqual({
      method: "chat.turn",
      params: { kind: "ended" },
    });

    const ctx2 = makeContext();
    expect(await call(mod, "chat.turn", { projectRoot: project, message: startMessage("claude") }, ctx2)).toEqual({
      ok: true,
    });
    await waitFor(() => ctx2.notices.length >= 2);
    expect(ctx2.notices[0]).toMatchObject({
      method: "chat.turn",
      params: {
        kind: "error",
        text: expect.stringContaining("is not installed"),
      },
    });
    expect(ctx2.notices[1]).toEqual({
      method: "chat.turn",
      params: { kind: "ended" },
    });
  });

  it("passes the selected model to an omp harness turn", async () => {
    const project = tmp("ultra-chat-project-");
    const binDir = tmp("ultra-chat-omp-");
    const fake = path.join(binDir, "omp");
    fs.writeFileSync(
      fake,
      `#!${process.execPath}
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
let model = ''
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n')
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [{ id: 'agent' }] } })
  else if (msg.method === 'authenticate') send({ jsonrpc: '2.0', id: msg.id, result: {} })
  else if (msg.method === 'session/new') send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's1', configOptions: [{ id: 'model', category: 'model', currentValue: 'x/default' }], modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'plan' }] } } })
  else if (msg.method === 'session/set_mode') send({ jsonrpc: '2.0', id: msg.id, result: {} })
  else if (msg.method === 'session/set_config_option') {
    if (msg.params.configId === 'model') model = msg.params.value
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
  }
  else if (msg.method === 'session/prompt') {
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify({ model }) } } } })
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
  }
})
`,
      { mode: 0o755 },
    );
    const mod = createChatModule({ env: { PATH: binDir, HOME: scratchHome(), ULTRA_TEST: "1" } });
    const ctx = makeContext();
    const message = { ...startMessage("omp", "hello"), model: "zai/glm-5.4" };
    expect(await call(mod, "chat.turn", { projectRoot: project, message }, ctx)).toEqual({ ok: true });
    await waitFor(() => ctx.notices.length >= 2);
    expect(ctx.notices).toEqual([
      {
        method: "chat.turn",
        params: { kind: "result", text: JSON.stringify({ model: "zai/glm-5.4" }) },
      },
      { method: "chat.turn", params: { kind: "ended" } },
    ]);
  });

  it("aborts the active turn on stop and on module stop", async () => {
    const project = tmp("ultra-chat-project-");
    const slow = script("#!/bin/sh\nexec sleep 5\n");
    const mod = createChatModule({
      env: {
        ULTRA_LIVE_CLI_CLAUDE: "/bin/sh",
        ULTRA_LIVE_CLI_ARGS_CLAUDE: slow,
      },
    });
    const ctx = makeContext();
    await call(mod, "chat.turn", { projectRoot: project, message: startMessage() }, ctx);
    await call(mod, "chat.turn", { projectRoot: project, message: { kind: "stop" } }, ctx);
    await waitFor(() => ctx.notices.length >= 2);
    expect(ctx.notices[0]).toEqual({
      method: "chat.turn",
      params: { kind: "error", text: "stopped" },
    });
    expect(ctx.notices[1]).toEqual({
      method: "chat.turn",
      params: { kind: "ended" },
    });

    const ctx2 = makeContext();
    await call(mod, "chat.turn", { projectRoot: project, message: startMessage() }, ctx2);
    await mod.stop?.(ctx2);
    await waitFor(() => ctx2.notices.length >= 2);
    expect(ctx2.notices[0]).toEqual({
      method: "chat.turn",
      params: { kind: "error", text: "stopped" },
    });
    expect(ctx2.notices[1]).toEqual({
      method: "chat.turn",
      params: { kind: "ended" },
    });
  });
});
