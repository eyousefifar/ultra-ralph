import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import type { ToolStepT, WorkflowManifestT } from "@shared/contracts/workflow";
import type { QemuSandbox, VmExecRequest, VmExecResult } from "./vm/qemu-sandbox";
import { VmStepExecutor, runVmSetup } from "./vm-executor";
import { tempDir } from "./test-package";

function manifest(
  tools: WorkflowManifestT["tools"] = [{ id: "greet", path: "tools/greet.sh", runtime: "shell" }],
): WorkflowManifestT {
  return {
    schema: "ultra.workflow/1",
    id: "test/vm",
    version: "1.0.0",
    name: "VM test",
    description: "test",
    domain: "code",
    entry: "one",
    inputs: [],
    outputs: [],
    steps: [],
    capabilities: { exec: ["sh"] },
    tools,
    license: "free",
  } as unknown as WorkflowManifestT;
}

function fakeSandbox(execResult: VmExecResult, capture?: { requests: VmExecRequest[] }): QemuSandbox {
  return {
    async start() {
      return { kind: "kvm" as const, bootMs: 1 };
    },
    async exec(request: VmExecRequest) {
      capture?.requests.push(request);
      return execResult;
    },
    async close() {},
  } as unknown as QemuSandbox;
}

function frame(stdout: string, stderr: string, files: Record<string, string> = {}, exit = 0): string {
  const lines = ["ULTRA_META", `ULTRA_EXIT ${exit}`];
  if (stdout !== "") lines.push(`ULTRA_STDOUT ${Buffer.from(stdout).toString("base64")}`);
  if (stderr !== "") lines.push(`ULTRA_STDERR ${Buffer.from(stderr).toString("base64")}`);
  for (const [rel, content] of Object.entries(files)) {
    lines.push(`ULTRA_FILE ${Buffer.from(rel).toString("base64")} ${Buffer.from(content).toString("base64")}`);
  }
  return `${lines.join("\n")}\n`;
}

function setupPackage(): { root: string; workDir: string } {
  const root = tempDir("ultra-vm-pkg-");
  fs.mkdirSync(path.join(root, "tools"), { recursive: true });
  fs.writeFileSync(path.join(root, "tools", "greet.sh"), "printf 'hi '; printf '%s' \"$1\"\n");
  return { root, workDir: tempDir("ultra-vm-work-") };
}

const step: ToolStepT = {
  id: "one",
  type: "tool",
  title: "Greet",
  tool: "greet",
  args: ["Ada"],
  outputs: [{ name: "greeting", mediaType: "application/json", path: "greeting.json" }],
};

describe("VmStepExecutor", () => {
  it("parses the guest result frame and writes declared outputs", async () => {
    const { root, workDir } = setupPackage();
    const capture = { requests: [] as VmExecRequest[] };
    const sandbox = fakeSandbox(
      {
        ok: true,
        exitCode: 0,
        stdout: frame("hi Ada\n", "warn\n", {
          "greeting.json": '{"greeting":"hi"}\n',
        }),
        stderr: "",
      },
      capture,
    );
    const executor = new VmStepExecutor({
      packageRoot: root,
      manifest: manifest(),
      sandbox,
    });
    const result = await executor.execute({
      runId: "r",
      step,
      attempt: 1,
      workDir,
      inputs: [],
    });
    expect(result).toEqual({
      stdout: "hi Ada\n",
      stderr: "warn\n",
      exitCode: 0,
    });
    expect(fs.readFileSync(path.join(workDir, "greeting.json"), "utf8")).toBe('{"greeting":"hi"}\n');
    const request = capture.requests[0] as VmExecRequest;
    expect(request.files?.["tools/greet.sh"]).toBeDefined();
    expect(request.command).toContain("sh");
    expect(request.command).toContain("base64");
  });

  it("fails nonzero guest exit as tool_failed and preserves nothing", async () => {
    const { root, workDir } = setupPackage();
    const sandbox = fakeSandbox({
      ok: true,
      exitCode: 0,
      stdout: frame("", "boom\n", {}, 7),
      stderr: "",
    });
    const executor = new VmStepExecutor({
      packageRoot: root,
      manifest: manifest(),
      sandbox,
    });
    await expect(executor.execute({ runId: "r", step, attempt: 1, workDir, inputs: [] })).rejects.toMatchObject({
      code: "tool_failed",
    });
    expect(fs.existsSync(path.join(workDir, "greeting.json"))).toBe(false);
  });

  it("refuses node/python tools and unavailable VMs with typed errors", async () => {
    const { root, workDir } = setupPackage();
    const nodeManifest = manifest([{ id: "greet", path: "tools/greet.sh", runtime: "node" }]);
    const okSandbox = fakeSandbox({
      ok: true,
      exitCode: 0,
      stdout: frame("", ""),
      stderr: "",
    });
    const nodeExecutor = new VmStepExecutor({
      packageRoot: root,
      manifest: nodeManifest,
      sandbox: okSandbox,
    });
    await expect(
      nodeExecutor.execute({
        runId: "r",
        step,
        attempt: 1,
        workDir,
        inputs: [],
      }),
    ).rejects.toMatchObject({ code: "vm_unavailable" });

    const down = {
      async start() {
        return { unavailable: true as const, reason: "no assets" };
      },
      async exec() {
        throw new Error("unreachable");
      },
      async close() {},
    } as unknown as QemuSandbox;
    const downExecutor = new VmStepExecutor({
      packageRoot: root,
      manifest: manifest(),
      sandbox: down,
    });
    await expect(
      downExecutor.execute({
        runId: "r",
        step,
        attempt: 1,
        workDir,
        inputs: [],
      }),
    ).rejects.toMatchObject({ code: "vm_unavailable" });
  });

  it("copies input artifacts into the guest and exposes ULTRA_INPUTS_JSON", async () => {
    const { root, workDir } = setupPackage();
    const capture = { requests: [] as VmExecRequest[] };
    const sandbox = fakeSandbox({ ok: true, exitCode: 0, stdout: frame("", ""), stderr: "" }, capture);
    const executor = new VmStepExecutor({
      packageRoot: root,
      manifest: manifest(),
      sandbox,
    });
    const bytes = new TextEncoder().encode("hello input");
    await executor.execute({
      runId: "r",
      step: { ...step, inputs: ["topic"] },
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
          bytes,
        },
      ],
    });
    const request = capture.requests[0] as VmExecRequest;
    expect(request.files?.["inputs/topic"]).toBeInstanceOf(Uint8Array);
    expect(JSON.parse(request.env?.ULTRA_INPUTS_JSON ?? "{}")).toEqual({
      topic: "inputs/topic",
    });
  });

  it("maps timeout and cancel results", async () => {
    const { root, workDir } = setupPackage();
    const timeout = new VmStepExecutor({
      packageRoot: root,
      manifest: manifest(),
      sandbox: fakeSandbox({ ok: false, code: "timeout", message: "slow" }),
    });
    await expect(timeout.execute({ runId: "r", step, attempt: 1, workDir, inputs: [] })).rejects.toMatchObject({
      code: "timeout",
    });
    const cancel = new VmStepExecutor({
      packageRoot: root,
      manifest: manifest(),
      sandbox: fakeSandbox({
        ok: false,
        code: "cancelled",
        message: "stopped",
      }),
    });
    await expect(cancel.execute({ runId: "r", step, attempt: 1, workDir, inputs: [] })).rejects.toMatchObject({
      name: "WorkflowInterruptedError",
    });
  });
});

describe("runVmSetup", () => {
  it("requires consent and skips passing checks", async () => {
    const root = tempDir("ultra-vm-setup-");
    const runDir = tempDir("ultra-vm-setup-run-");
    const setupManifest = {
      ...manifest(),
      setup: {
        steps: [
          {
            id: "prepare",
            title: "Prepare",
            run: "sh",
            args: ["-c", "echo ok"],
            check: "true",
          },
        ],
      },
    } as WorkflowManifestT;
    const sandbox = fakeSandbox({
      ok: true,
      exitCode: 0,
      stdout: frame("", ""),
      stderr: "",
    });
    const refused = await runVmSetup(setupManifest, {
      packageRoot: root,
      runDir,
      consent: false,
      sandbox,
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.code).toBe("permission_denied");

    const skipped = await runVmSetup(setupManifest, {
      packageRoot: root,
      runDir,
      consent: true,
      sandbox,
    });
    expect(skipped.ok).toBe(true);
    if (skipped.ok) expect(skipped.ran).toEqual([]);
  });
});

const integration = process.env.ULTRA_VM_IT === "1" ? it : it.skip;

describe("VM sandbox integration (real QEMU)", () => {
  integration(
    "boots a VM and runs a shell package tool end to end",
    async () => {
      const { root, workDir } = setupPackage();
      // The package tool writes its declared output file on the guest filesystem.
      fs.writeFileSync(
        path.join(root, "tools", "greet.sh"),
        'printf \'hello from vm %s\\n\' "$1"\nprintf \'{"greeting":"hi from vm"}\\n\' > greeting.json\n',
      );
      const executor = new VmStepExecutor({
        packageRoot: root,
        manifest: manifest(),
        timeoutMs: 30_000,
      });
      try {
        const result = await executor.execute({
          runId: "r",
          step,
          attempt: 1,
          workDir,
          inputs: [],
        });
        expect(result.stdout).toContain("hello from vm Ada");
        expect(fs.readFileSync(path.join(workDir, "greeting.json"), "utf8")).toContain("hi from vm");
      } finally {
        await executor.close();
      }
    },
    60_000,
  );
});
