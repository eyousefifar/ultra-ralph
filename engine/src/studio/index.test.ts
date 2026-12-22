import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { call, makeContext, waitFor } from "../fs/test-utils";
import { createStudioModule } from "./index";

const roots: string[] = [];

function tmp(prefix = "ultra-studio-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function startMessage(agent = "claude") {
  return {
    kind: "start" as const,
    agent,
    target: "a.md",
    instruction: "shorten the opening",
    document: "# Agent\n",
    files: [],
    memory: [],
  };
}

afterEach(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
  roots.length = 0;
});

describe("studio session RPC", () => {
  it("emits local errors when the message is invalid or the project is missing", async () => {
    const mod = createStudioModule({ env: {} });
    const ctx = makeContext();
    expect(await call(mod, "studio.session", { projectRoot: tmp(), message: { kind: "bogus" } }, ctx)).toEqual({
      ok: false,
    });
    expect(ctx.notices).toEqual([
      {
        method: "studio.session",
        params: { kind: "text", text: "invalid studio session" },
      },
      { method: "studio.session", params: { kind: "ended" } },
    ]);

    const ctx2 = makeContext();
    const file = path.join(tmp(), "file.txt");
    fs.writeFileSync(file, "x");
    expect(await call(mod, "studio.session", { projectRoot: file, message: startMessage() }, ctx2)).toEqual({
      ok: false,
    });
    expect(ctx2.notices).toEqual([
      {
        method: "studio.session",
        params: {
          kind: "text",
          text: "No project is open. Nothing was written.",
        },
      },
      { method: "studio.session", params: { kind: "ended" } },
    ]);
  });

  it("reports a missing route and ends the session", async () => {
    const mod = createStudioModule({ env: {} });
    const ctx = makeContext();
    expect(await call(mod, "studio.session", { projectRoot: tmp(), message: startMessage() }, ctx)).toEqual({
      ok: true,
    });
    await waitFor(() => ctx.notices.length >= 2);
    expect(ctx.notices[0]).toEqual({
      method: "studio.session",
      params: {
        kind: "text",
        text: "The route is missing for claude. Nothing was written.",
      },
    });
    expect(ctx.notices[1]).toEqual({
      method: "studio.session",
      params: { kind: "ended" },
    });
  });

  it("passes the selected model to an omp harness session and publishes the target", async () => {
    const project = tmp("ultra-studio-project-");
    const binDir = tmp("ultra-studio-omp-");
    const fake = path.join(binDir, "omp");
    fs.writeFileSync(
      fake,
      `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
let model = ''
let cwd = ''
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n')
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [{ id: 'agent' }] } })
  else if (msg.method === 'authenticate') send({ jsonrpc: '2.0', id: msg.id, result: {} })
  else if (msg.method === 'session/new') {
    cwd = msg.params.cwd
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's1', configOptions: [{ id: 'model', category: 'model', currentValue: 'x/default' }], modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'plan' }] } } })
  }
  else if (msg.method === 'session/set_mode') send({ jsonrpc: '2.0', id: msg.id, result: {} })
  else if (msg.method === 'session/set_config_option') {
    if (msg.params.configId === 'model') model = msg.params.value
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
  }
  else if (msg.method === 'session/prompt') {
    fs.writeFileSync(path.join(cwd, 'a.md'), model)
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify({ model }) } } } })
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
  }
})
`,
      { mode: 0o755 },
    );
    const mod = createStudioModule({ env: { PATH: binDir, HOME: tmp("ultra-studio-home-"), ULTRA_TEST: "1" } });
    const ctx = makeContext();
    const message = { ...startMessage("omp"), model: "zai/glm-5.4" };
    expect(await call(mod, "studio.session", { projectRoot: project, message }, ctx)).toEqual({ ok: true });
    await waitFor(() => ctx.notices.some((notice) => (notice.params as { kind?: string }).kind === "file-changed"));
    expect(ctx.notices[0]).toEqual({
      method: "studio.session",
      params: { kind: "text", text: JSON.stringify({ model: "zai/glm-5.4" }) },
    });
    expect(ctx.notices[1]).toEqual({
      method: "studio.session",
      params: { kind: "file-changed", path: "a.md", text: "zai/glm-5.4" },
    });
    await mod.stop?.(ctx);
  });

  it("reports a follow-up with no running session", async () => {
    const mod = createStudioModule({ env: {} });
    const ctx = makeContext();
    expect(
      await call(mod, "studio.session", { projectRoot: tmp(), message: { kind: "send", text: "more" } }, ctx),
    ).toEqual({ ok: true });
    expect(ctx.notices).toEqual([
      {
        method: "studio.session",
        params: {
          kind: "text",
          text: "The studio session is not running. Nothing was written.",
        },
      },
      { method: "studio.session", params: { kind: "ended" } },
    ]);
  });
});
