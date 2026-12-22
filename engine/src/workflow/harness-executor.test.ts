import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import type { AgentStepT, WorkflowStepT } from "@shared/contracts/workflow";
import type { ArtifactRecordT } from "@shared/contracts/workflow-run";
import { sha256Bytes } from "@shared/workflow/hash";
import { compileOrThrow, runtimePackage, tempDir, writePackage } from "./test-package";
import { HarnessStepExecutor } from "./harness-executor";

function writeCli(name: string, body: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-harness-cli-"));
  const command = path.join(dir, name);
  fs.writeFileSync(command, `#!${process.execPath}\n${body}`);
  fs.chmodSync(command, 0o755);
  return command;
}

const grokBody = `
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n')
  if (msg.method === 'initialize') reply({ protocolVersion: 1, authMethods: [{ id: 'cached_token' }] })
  else if (msg.method === 'authenticate') reply({})
  else if (msg.method === 'session/new') reply({ sessionId: 's1', models: { currentModelId: 'grok-4.7' } })
  else if (msg.method === 'session/prompt') {
    const prompt = msg.params.prompt[0].text
    fs.writeFileSync(path.join(process.cwd(), 'prompt.txt'), prompt)
    fs.writeFileSync(path.join(process.cwd(), 'b.md'), '# B\\n\\nREADY\\n\\nvalue=1\\n')
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'fake grok ok' } } },
    }) + '\\n')
    reply({ stopReason: 'end_turn' })
  } else if (msg.id !== undefined) reply({})
})
`;

function prepareGrokPackage(): { packageRoot: string; step: AgentStepT } {
  const files = runtimePackage();
  const manifest = JSON.parse(files["workflow.json"] as string) as {
    steps: Array<{ id: string; agent?: { harness?: string } }>;
  };
  const b = manifest.steps.find((step) => step.id === "b");
  if (b?.agent === undefined) throw new Error("runtimePackage is missing the b agent step");
  b.agent.harness = "grok";
  files["workflow.json"] = JSON.stringify(manifest);
  const packageRoot = tempDir("ultra-harness-pkg-");
  writePackage(packageRoot, files);
  const lock = compileOrThrow(files);
  const entry = lock.ir.steps.find((candidate) => candidate.step.id === "b");
  if (entry === undefined || entry.step.type !== "agent") throw new Error("compiled package is missing the b step");
  return { packageRoot, step: entry.step };
}

function inputArtifact(): { record: ArtifactRecordT; bytes: Uint8Array } {
  const bytes = Buffer.from('{"value":1}\n', "utf8");
  return {
    record: {
      name: "a",
      mediaType: "application/json",
      path: "artifacts/a/a",
      sha256: sha256Bytes(bytes),
      stepId: "a",
      attempt: 1,
      bytes: bytes.byteLength,
    },
    bytes,
  };
}

describe("HarnessStepExecutor", () => {
  it("runs a grok ACP turn and writes the declared output", async () => {
    const { packageRoot, step } = prepareGrokPackage();
    const workDir = tempDir("ultra-harness-work-");
    const command = writeCli("grok", grokBody);
    const executor = new HarnessStepExecutor({
      packageRoot,
      command,
      timeoutMs: 15_000,
    });
    const input = inputArtifact();

    const result = await executor.execute({
      runId: "run-harness",
      step,
      attempt: 1,
      workDir,
      inputs: [input],
    });

    expect(result).toEqual({
      response: "fake grok ok",
      stdout: "fake grok ok",
      exitCode: 0,
    });
    expect(fs.readFileSync(path.join(workDir, "b.md"), "utf8")).toContain("READY");
    const prompt = fs.readFileSync(path.join(workDir, "prompt.txt"), "utf8");
    expect(prompt).toContain('{"value":1}');
    expect(prompt).toContain("## Procedure");
    expect(prompt).toContain("## Acceptance");
  });

  it("fails missing_harness when no headless route exists", async () => {
    const { packageRoot, step } = prepareGrokPackage();
    const bogus = {
      ...step,
      agent: { ...step.agent, harness: "bogus" },
    } as unknown as WorkflowStepT;
    const executor = new HarnessStepExecutor({ packageRoot });
    await expect(
      executor.execute({
        runId: "run-missing",
        step: bogus,
        attempt: 1,
        workDir: tempDir("ultra-harness-missing-"),
        inputs: [],
      }),
    ).rejects.toMatchObject({ code: "missing_harness", retryable: false });
  });
});
