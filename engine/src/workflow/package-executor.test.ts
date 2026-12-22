import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import type { ToolStepT, WorkflowManifestT } from "@shared/contracts/workflow";
import { tempDir } from "./test-package";
import { PackageStepExecutor } from "./package-executor";
import type { StepExecutionRequest } from "./executor";

function manifest(tools: WorkflowManifestT["tools"], exec: string[] = []): WorkflowManifestT {
  return {
    schema: "ultra.workflow/1",
    id: "test/tool",
    version: "1.0.0",
    name: "Tool test",
    description: "test",
    domain: "code",
    entry: "one",
    inputs: [],
    outputs: [],
    steps: [],
    capabilities: { exec },
    tools,
    license: "free",
  } as unknown as WorkflowManifestT;
}

function request(step: ToolStepT, workDir: string, _packageRoot: string): StepExecutionRequest {
  return {
    runId: "run-test",
    step,
    attempt: 1,
    workDir,
    inputs: [],
  };
}

function writeTool(root: string, name: string, body: string): void {
  const file = path.join(root, "tools", name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, "utf8");
}

describe("PackageStepExecutor", () => {
  it("runs a declared node package tool with argv and writes outputs", async () => {
    const root = tempDir("ultra-tool-pkg-");
    writeTool(
      root,
      "hello.mjs",
      "import fs from 'node:fs'; fs.writeFileSync('out.txt', process.argv[2] ?? 'none')\nconsole.log('tool ok')\n",
    );
    const toolManifest = manifest([{ id: "hello", path: "tools/hello.mjs", runtime: "node" }]);
    const executor = new PackageStepExecutor({
      packageRoot: root,
      manifest: toolManifest,
    });
    const workDir = tempDir("ultra-tool-work-");
    const step: ToolStepT = {
      id: "one",
      type: "tool",
      title: "Run hello",
      tool: "hello",
      args: ["arg1"],
    };
    const result = await executor.execute(request(step, workDir, root));
    expect(result.stdout).toContain("tool ok");
    expect(fs.readFileSync(path.join(workDir, "out.txt"), "utf8")).toBe("arg1");
  });

  it("refuses undeclared tools and undeclared host executables", async () => {
    const root = tempDir("ultra-tool-pkg-");
    const executor = new PackageStepExecutor({
      packageRoot: root,
      manifest: manifest([]),
    });
    const workDir = tempDir("ultra-tool-work-");
    await expect(
      executor.execute(request({ id: "one", type: "tool", title: "X", tool: "missing" }, workDir, root)),
    ).rejects.toMatchObject({ code: "contract_error" });
    await expect(
      executor.execute(request({ id: "one", type: "tool", title: "X", run: "echo" }, workDir, root)),
    ).rejects.toMatchObject({ code: "permission_denied" });
  });

  it("fails tool steps with a non-zero exit as tool_failed", async () => {
    const root = tempDir("ultra-tool-pkg-");
    writeTool(root, "bad.mjs", "process.stderr.write('bad\\n'); process.exit(3)\n");
    const toolManifest = manifest([{ id: "bad", path: "tools/bad.mjs", runtime: "node" }]);
    const executor = new PackageStepExecutor({
      packageRoot: root,
      manifest: toolManifest,
    });
    const workDir = tempDir("ultra-tool-work-");
    await expect(
      executor.execute(request({ id: "one", type: "tool", title: "X", tool: "bad" }, workDir, root)),
    ).rejects.toMatchObject({ code: "tool_failed" });
  });

  it("passes declared input artifact paths through ULTRA_INPUTS_JSON", async () => {
    const root = tempDir("ultra-tool-pkg-");
    writeTool(
      root,
      "echo-input.mjs",
      "import fs from 'node:fs'; const m = JSON.parse(process.env.ULTRA_INPUTS_JSON ?? '{}'); const text = fs.readFileSync(m.topic, 'utf8'); fs.writeFileSync('out.txt', text)\n",
    );
    const toolManifest = manifest([{ id: "echo", path: "tools/echo-input.mjs", runtime: "node" }]);
    const executor = new PackageStepExecutor({
      packageRoot: root,
      manifest: toolManifest,
    });
    const runDir = tempDir("ultra-tool-run-");
    const workDir = path.join(runDir, "work", "one", "attempt-1");
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(path.join(runDir, "inputs"), { recursive: true });
    fs.writeFileSync(path.join(runDir, "inputs", "topic"), "hello input", "utf8");
    const bytes = fs.readFileSync(path.join(runDir, "inputs", "topic"));
    const result = await executor.execute({
      runId: "run-test",
      step: {
        id: "one",
        type: "tool",
        title: "Echo",
        tool: "echo",
        inputs: ["topic"],
      },
      attempt: 1,
      workDir,
      inputs: [
        {
          record: {
            name: "topic",
            mediaType: "text/plain",
            path: "inputs/topic",
            sha256: `sha256:${"0".repeat(64)}`,
            stepId: "input",
            attempt: 0,
            bytes: bytes.byteLength,
          },
          bytes: new Uint8Array(bytes),
        },
      ],
    });
    expect(result.exitCode).toBe(0);
    expect(fs.readFileSync(path.join(workDir, "out.txt"), "utf8")).toBe("hello input");
  });
});
