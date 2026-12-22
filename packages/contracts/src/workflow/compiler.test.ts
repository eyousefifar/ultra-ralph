import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { type CompileResult, compilePackage } from "./compiler";
import { workflowRefusal } from "../contracts/workflow";
import { lockIssues, parseWorkflowLock, serializeWorkflowLock } from "./lockfile";

const FIXTURE = path.resolve(process.cwd(), "fixtures/workflows/hello");

type Json = Record<string, unknown>;

function baseFiles(): Record<string, string> {
  return {
    "workflow.json": fs.readFileSync(path.join(FIXTURE, "workflow.json"), "utf8"),
    "steps/greet.md": fs.readFileSync(path.join(FIXTURE, "steps/greet.md"), "utf8"),
    "schemas/greeting.json": fs.readFileSync(path.join(FIXTURE, "schemas/greeting.json"), "utf8"),
  };
}

function manifestOf(files: Record<string, string>): Json {
  return JSON.parse(files["workflow.json"] as string) as Json;
}

function save(files: Record<string, string>, manifest: Json): Record<string, string> {
  files["workflow.json"] = JSON.stringify(manifest);
  return files;
}

function stepsOf(manifest: Json): Json[] {
  return manifest.steps as Json[];
}

function issuesOf(result: CompileResult): string {
  if (result.ok) throw new Error("expected the package to be refused");
  return result.issues.map((issue) => `${issue.file} ${issue.field}: ${issue.message}`).join("\n");
}

function gateCycleFiles(maxVisits?: number): Record<string, string> {
  const files = baseFiles();
  const manifest = manifestOf(files);
  manifest.entry = "design";
  manifest.inputs = [];
  manifest.outputs = [];
  const gate: Json = {
    id: "approve",
    type: "gate",
    title: "Approve the design",
    needs: ["design"],
    actions: [
      { id: "approve", label: "Approve", kind: "primary" },
      { id: "revise", label: "Revise", kind: "secondary", route: "design" },
    ],
  };
  if (maxVisits !== undefined) gate.maxVisits = maxVisits;
  manifest.steps = [
    {
      id: "design",
      type: "agent",
      title: "Design",
      needs: [],
      inputs: [],
      agent: { role: "designer" },
      prompt: "steps/greet.md",
      access: "write",
    },
    gate,
  ];
  return save(files, manifest);
}

describe("workflow compiler", () => {
  it("compiles the hello fixture from disk", () => {
    const result = compilePackage(FIXTURE);
    if (!result.ok) throw new Error(issuesOf(result));
    expect(result.lock.workflow).toEqual({
      id: "ultra/hello",
      version: "0.1.0",
    });
    expect(result.lock.ir.entry).toBe("greet");
    expect(result.lock.irHash).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(result.lock.files["workflow.json"]).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(result.lock.files["steps/greet.md"]).toMatch(/^sha256:[a-f0-9]{64}$/);
  });

  it("hashes identical packages identically regardless of file or key order", () => {
    const first = compilePackage(baseFiles());
    const secondFiles = baseFiles();
    const reversedFiles: Record<string, string> = {};
    for (const key of Object.keys(secondFiles).reverse()) reversedFiles[key] = secondFiles[key] as string;
    const second = compilePackage(reversedFiles);
    if (!first.ok) throw new Error(issuesOf(first));
    if (!second.ok) throw new Error(issuesOf(second));
    expect(second.lock.irHash).toBe(first.lock.irHash);
    expect(serializeWorkflowLock(second.lock)).toBe(serializeWorkflowLock(first.lock));

    // Manifest key order changes file bytes but not the normalized IR.
    const reorderedFiles = baseFiles();
    const manifest = manifestOf(reorderedFiles);
    const reordered: Json = {};
    for (const key of Object.keys(manifest).reverse()) reordered[key] = manifest[key];
    const third = compilePackage(save(reorderedFiles, reordered));
    if (!third.ok) throw new Error(issuesOf(third));
    expect(third.lock.irHash).toBe(first.lock.irHash);
  });

  it("refuses an unknown manifest field", () => {
    const files = baseFiles();
    const manifest = manifestOf(files);
    manifest.extra = true;
    expect(issuesOf(compilePackage(save(files, manifest)))).toContain("workflow.json");
  });

  it("refuses duplicate step ids", () => {
    const files = baseFiles();
    const manifest = manifestOf(files);
    const steps = stepsOf(manifest);
    steps.push({ ...(steps[0] as Json), outputs: [] });
    expect(issuesOf(compilePackage(save(files, manifest)))).toContain("duplicate step id greet");
  });

  it("refuses a missing entry step", () => {
    const files = baseFiles();
    const manifest = manifestOf(files);
    manifest.entry = "nope";
    expect(issuesOf(compilePackage(save(files, manifest)))).toContain("entry step nope is not defined");
  });

  it("exposes the manifest refusal helper", () => {
    expect(workflowRefusal(manifestOf(baseFiles()))).toBeNull();
    const files = baseFiles();
    const manifest = manifestOf(files);
    manifest.entry = "nope";
    expect(workflowRefusal(manifest)).toContain("entry");
  });

  it("refuses a cycle without a gate", () => {
    const files = baseFiles();
    const manifest = manifestOf(files);
    const steps = stepsOf(manifest);
    steps[0] = {
      ...(steps[0] as Json),
      needs: ["flow"],
      inputs: [],
      outputs: [],
    };
    steps.push({
      id: "flow",
      type: "agent",
      title: "Flow",
      needs: ["greet"],
      inputs: [],
      agent: { role: "writer" },
      prompt: "steps/greet.md",
    });
    manifest.outputs = [];
    Object.assign(manifest, { inputs: [] });
    expect(issuesOf(compilePackage(save(files, manifest)))).toContain(
      "cycle does not pass through a gate with maxVisits",
    );
  });

  it("accepts a gate cycle that declares maxVisits", () => {
    const result = compilePackage(gateCycleFiles(3));
    if (!result.ok) throw new Error(issuesOf(result));
    expect(result.lock.ir.steps.map((entry) => entry.step.id)).toEqual(["design", "approve"]);
  });

  it("refuses a gate route cycle without maxVisits", () => {
    expect(issuesOf(compilePackage(gateCycleFiles()))).toContain("cycle does not pass through a gate with maxVisits");
  });

  it("refuses an input that does not resolve upstream", () => {
    const files = baseFiles();
    const manifest = manifestOf(files);
    const steps = stepsOf(manifest);
    steps[0] = { ...(steps[0] as Json), inputs: ["missing-artifact"] };
    expect(issuesOf(compilePackage(save(files, manifest)))).toContain("artifact missing-artifact is not declared");
  });

  it("refuses an output path that escapes the workspace", () => {
    const files = baseFiles();
    const manifest = manifestOf(files);
    const steps = stepsOf(manifest);
    const outputs = steps[0]?.outputs as Json[];
    outputs[0] = { ...(outputs[0] as Json), path: "../escape.json" };
    expect(issuesOf(compilePackage(save(files, manifest)))).toContain("is not a safe relative path");
  });

  it("refuses a capability gap on an agent tool", () => {
    const files = baseFiles();
    const manifest = manifestOf(files);
    manifest.agentTools = [
      {
        id: "fetch",
        title: "Fetch",
        description: "Fetch a URL.",
        kind: "host",
        capabilities: ["net:api.example.com"],
      },
    ];
    const steps = stepsOf(manifest);
    steps[0] = { ...(steps[0] as Json), tools: ["fetch"] };
    expect(issuesOf(compilePackage(save(files, manifest)))).toContain("network host api.example.com is not declared");
  });

  it("refuses a tool step with both tool and run", () => {
    const files = baseFiles();
    const manifest = manifestOf(files);
    manifest.tools = [{ id: "renderer", path: "tools/render.mjs", runtime: "node" }];
    files["tools/render.mjs"] = 'console.log("render")\n';
    manifest.capabilities = { exec: ["node"] };
    manifest.entry = "render";
    manifest.inputs = [];
    manifest.outputs = [];
    manifest.steps = [
      {
        id: "render",
        type: "tool",
        title: "Render",
        needs: [],
        tool: "renderer",
        run: "node",
        args: ["tools/render.mjs"],
      },
    ];
    expect(issuesOf(compilePackage(save(files, manifest)))).toContain("needs exactly one of tool or run");
  });

  it("refuses an undeclared setup command", () => {
    const files = baseFiles();
    const manifest = manifestOf(files);
    manifest.capabilities = { exec: ["node"] };
    manifest.setup = {
      steps: [
        {
          id: "deps",
          title: "Install deps",
          run: "python3",
          args: ["-m", "pip", "install", "x"],
        },
      ],
    };
    expect(issuesOf(compilePackage(save(files, manifest)))).toContain(
      "setup command python3 is not in capabilities.exec",
    );
  });

  it("refuses a package tool whose path is missing", () => {
    const files = baseFiles();
    const manifest = manifestOf(files);
    manifest.tools = [{ id: "renderer", path: "tools/missing.mjs", runtime: "node" }];
    expect(issuesOf(compilePackage(save(files, manifest)))).toContain("package tool file tools/missing.mjs is missing");
  });

  it("refuses an unsupported platform", () => {
    const files = baseFiles();
    const manifest = manifestOf(files);
    manifest.platforms = ["linux"];
    expect(issuesOf(compilePackage(save(files, manifest), { platform: "darwin" }))).toContain(
      "does not support darwin",
    );
  });

  it("refuses a literal secret in a prompt", () => {
    const files = baseFiles();
    files["steps/greet.md"] = "# Greeting\n\nkey: sk-proj-abcdefghijklmnopqrstuvwxyz123456\n";
    expect(issuesOf(compilePackage(files))).toContain("OpenAI-style key is not allowed");
  });

  it("round-trips the lockfile and refuses a stale IR hash", () => {
    const result = compilePackage(baseFiles());
    if (!result.ok) throw new Error(issuesOf(result));
    const text = serializeWorkflowLock(result.lock);
    const parsed = parseWorkflowLock(text);
    expect(parsed.ok).toBe(true);
    const stale = { ...result.lock, irHash: `sha256:${"0".repeat(64)}` };
    expect(lockIssues(stale).map((issue) => issue.field)).toContain("irHash");
    expect(lockIssues({ ...result.lock, extra: true }).length).toBeGreaterThan(0);
  });
});
