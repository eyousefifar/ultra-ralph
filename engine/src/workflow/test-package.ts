import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compilePackage } from "@shared/workflow/compiler";
import type { WorkflowLockT } from "@shared/workflow/lockfile";
import { sha256File } from "@shared/workflow/hash";
import type { WorkflowRunEventT } from "@shared/contracts/workflow-run";
import type { FakeFixtures } from "./executor";

const manifest = {
  schema: "ultra.workflow/1",
  id: "test/runtime",
  version: "0.1.0",
  name: "Runtime test",
  description: "Three step workflow used by the workflow runtime unit tests.",
  domain: "code",
  entry: "a",
  inputs: [],
  outputs: [
    {
      name: "c",
      mediaType: "application/json",
      path: "c.json",
      schema: "schemas/c.json",
    },
  ],
  steps: [
    {
      id: "a",
      type: "agent",
      title: "Produce A",
      needs: [],
      inputs: [],
      outputs: [
        {
          name: "a",
          mediaType: "application/json",
          path: "a.json",
          schema: "schemas/a.json",
        },
      ],
      agent: { role: "producer" },
      prompt: "steps/a.md",
      access: "write",
    },
    {
      id: "b",
      type: "agent",
      title: "Produce B",
      needs: ["a"],
      inputs: ["a"],
      outputs: [{ name: "b", mediaType: "text/markdown", path: "b.md" }],
      agent: { role: "writer" },
      prompt: "steps/b.md",
      access: "write",
      checks: ["checks/b.md.json"],
      retry: { max: 1, on: "check", feedback: true },
    },
    {
      id: "c",
      type: "tool",
      title: "Check tool output",
      needs: ["b"],
      inputs: ["b"],
      outputs: [
        {
          name: "c",
          mediaType: "application/json",
          path: "c.json",
          schema: "schemas/c.json",
        },
      ],
      tool: "make-c",
      checks: ["checks/c.json"],
    },
  ],
  capabilities: {},
  tools: [{ id: "make-c", path: "tools/make-c.mjs", runtime: "node" }],
  license: "free",
} as const;

const schemaA = {
  type: "object",
  required: ["value"],
  properties: { value: { type: "number" } },
  additionalProperties: false,
};

const schemaC = {
  type: "object",
  required: ["summary"],
  properties: { summary: { type: "string" } },
  additionalProperties: false,
};

export function runtimePackage(): Record<string, string> {
  return {
    "workflow.json": `${JSON.stringify(manifest, null, 2)}\n`,
    "steps/a.md": "# A\n\nWrite a.json with a numeric value.\n",
    "steps/b.md": "# B\n\nRead a.json and write b.md containing READY.\n",
    "schemas/a.json": `${JSON.stringify(schemaA, null, 2)}\n`,
    "schemas/c.json": `${JSON.stringify(schemaC, null, 2)}\n`,
    "checks/b.md.json": `${JSON.stringify({ id: "b-ready", type: "regex", artifact: "b", pattern: "READY", blocking: true }, null, 2)}\n`,
    "checks/c.json": `${JSON.stringify({ id: "c-shape", type: "json-schema", artifact: "c", schema: "schemas/c.json", blocking: true }, null, 2)}\n`,
    "tools/make-c.mjs": 'console.log("fake package tool")\n',
  };
}

export function compileOrThrow(files: Record<string, string>): WorkflowLockT {
  const result = compilePackage(files);
  if (!result.ok)
    throw new Error(result.issues.map((issue) => `${issue.file} ${issue.field}: ${issue.message}`).join("\n"));
  return result.lock;
}

export function goodFixtures(): FakeFixtures {
  return {
    a: { 1: { a: '{"value":1}\n' } },
    b: {
      1: { b: "# B\n\nREADY\n\nvalue=1\n" },
      2: { b: "# B\n\nREADY\n\nvalue=1\n" },
    },
    c: { 1: { c: '{"summary":"done"}\n' } },
  };
}

export function retryFixtures(): FakeFixtures {
  return {
    a: { 1: { a: '{"value":1}\n' } },
    b: {
      1: { b: "# B\n\nnot ready yet\n" },
      2: { b: "# B\n\nREADY\n\nvalue=1\n" },
    },
    c: { 1: { c: '{"summary":"done"}\n' } },
  };
}

export function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function writePackage(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const full = path.join(root, ...rel.split("/"));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text, "utf8");
  }
}

export function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string, prefix: string): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.isFile()) out[rel] = sha256File(full);
    }
  };
  walk(root, "");
  return out;
}

export function readEvents(runDir: string): WorkflowRunEventT[] {
  const text = fs.readFileSync(path.join(runDir, "events.jsonl"), "utf8");
  return text
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as WorkflowRunEventT);
}
