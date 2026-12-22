import fs from "node:fs";
import path from "node:path";
import { Value } from "@sinclair/typebox/value";
import {
  type CapabilitiesT,
  type PlatformT,
  type RequirementsT,
  type WorkflowManifestT,
  WorkflowManifest,
  effectiveNeeds,
  isSafeRelativePath,
  manifestIssues,
} from "../contracts/workflow";
import { hashFileMap, irHash as computeIrHash } from "./hash";
import { WORKFLOW_LOCKFILE, type WorkflowIrT, type WorkflowLockT, lockIssues } from "./lockfile";

export const COMPILER_VERSION = "0.1.0";
export const MAX_PACKAGE_BYTES = 25 * 1024 * 1024;

export type CompileIssue = { file: string; field: string; message: string };
export type CompileResult = { ok: true; lock: WorkflowLockT } | { ok: false; issues: CompileIssue[] };

export type CompileOptions = {
  /** Target platform for platform gates. Defaults to the host. */
  platform?: PlatformT;
  maxPackageBytes?: number;
};

/** Tests may pass the package as `{ 'workflow.json': text, ... }`. */
export type InMemoryPackage = Readonly<Record<string, string | Uint8Array>>;
export type CompileSource = string | InMemoryPackage;

type FileMap = Map<string, Uint8Array>;
type Loaded = { ok: true; files: FileMap } | { ok: false; issues: CompileIssue[] };

const SECRET_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "OpenAI-style key", pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/ },
  { label: "AWS access key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: "GitHub token", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  {
    label: "GitHub fine-grained token",
    pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  },
  { label: "Slack token", pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { label: "Google API key", pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  {
    label: "private key block",
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  },
  {
    label: "absolute user path",
    pattern: /(?:^|[\s"'(])\/Users\/[A-Za-z0-9._-]+\//m,
  },
  {
    label: "absolute user path",
    pattern: /(?:^|[\s"'(])\/home\/[A-Za-z0-9._-]+\//m,
  },
  { label: "absolute user path", pattern: /[A-Za-z]:\\\\Users\\\\/ },
  {
    label: "literal credential",
    pattern: /(?:api[_-]?key|secret|token)\s*[:=]\s*["'][A-Za-z0-9_\-]{20,}["']/i,
  },
];

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function currentPlatform(): PlatformT {
  if (process.platform === "darwin" || process.platform === "win32") return process.platform;
  return "linux";
}

const MAX_PACKAGE_FILES = 500;

function loadDirectory(dir: string, maxBytesLimit = MAX_PACKAGE_BYTES): Loaded {
  let root: string;
  try {
    const stat = fs.lstatSync(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return {
        ok: false,
        issues: [
          {
            file: "(package)",
            field: "(root)",
            message: "package path is not a directory",
          },
        ],
      };
    }
    root = fs.realpathSync(dir);
  } catch {
    return {
      ok: false,
      issues: [
        {
          file: "(package)",
          field: "(root)",
          message: "package directory cannot be read",
        },
      ],
    };
  }
  const files: FileMap = new Map();
  let totalBytes = 0;
  let tooLarge = false;
  const walk = (abs: string, rel: string): void => {
    if (tooLarge) return;
    const entries = fs.readdirSync(abs, { withFileTypes: true });
    entries.sort((left, right) => compare(left.name, right.name));
    for (const entry of entries) {
      if (tooLarge) return;
      if (entry.name === ".git" || entry.name === "node_modules" || entry.name === ".ultra") continue;
      const childAbs = path.join(abs, entry.name);
      const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
      const stat = fs.lstatSync(childAbs);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        walk(childAbs, childRel);
        continue;
      }
      if (!stat.isFile() || childRel === WORKFLOW_LOCKFILE) continue;
      if (files.size >= MAX_PACKAGE_FILES || totalBytes + stat.size > maxBytesLimit) {
        tooLarge = true;
        return;
      }
      const bytes = fs.readFileSync(childAbs);
      totalBytes += bytes.byteLength;
      if (totalBytes > maxBytesLimit) {
        tooLarge = true;
        return;
      }
      files.set(childRel, bytes);
    }
  };
  try {
    walk(root, "");
  } catch (error) {
    const detail = error instanceof Error ? error.message : "read failed";
    return {
      ok: false,
      issues: [
        {
          file: "(package)",
          field: "(root)",
          message: `package cannot be read: ${detail}`,
        },
      ],
    };
  }
  if (tooLarge) {
    return {
      ok: false,
      issues: [
        {
          file: "(package)",
          field: "size",
          message: `package exceeds the ${MAX_PACKAGE_FILES} file / ${maxBytesLimit} byte cap`,
        },
      ],
    };
  }
  return { ok: true, files };
}

function loadMemory(input: InMemoryPackage): Loaded {
  const files: FileMap = new Map();
  const issues: CompileIssue[] = [];
  for (const [raw, value] of Object.entries(input)) {
    const rel = raw.startsWith("./") ? raw.slice(2) : raw;
    if (rel === WORKFLOW_LOCKFILE) continue;
    if (!isSafeRelativePath(rel)) {
      issues.push({
        file: raw,
        field: "(path)",
        message: `package path ${raw} is not safe`,
      });
      continue;
    }
    if (files.has(rel)) {
      issues.push({
        file: rel,
        field: "(path)",
        message: `duplicate package path ${rel}`,
      });
      continue;
    }
    files.set(rel, typeof value === "string" ? Buffer.from(value, "utf8") : value);
  }
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, files };
}

/** Read a text package file. Binary files and NUL-containing files return null. */
function textFile(files: FileMap, rel: string): string | null {
  const bytes = files.get(rel);
  if (bytes === undefined || bytes.includes(0)) return null;
  return Buffer.from(bytes).toString("utf8");
}

function versionTriplet(version: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersions(left: [number, number, number], right: [number, number, number]): number {
  for (let i = 0; i < 3; i += 1) {
    const a = left[i] as number;
    const b = right[i] as number;
    if (a !== b) return a < b ? -1 : 1;
  }
  return 0;
}

function satisfiesToken(token: string, actual: [number, number, number]): boolean {
  if (token === "*" || token === "x" || token === "latest") return true;
  const operator = /^(>=|<=|>|<|=|\^|~)?/.exec(token)?.[1] ?? "";
  const base = versionTriplet(token.slice(operator.length));
  if (!base) return false;
  const cmp = compareVersions(actual, base);
  if (operator === ">=") return cmp >= 0;
  if (operator === "<=") return cmp <= 0;
  if (operator === ">") return cmp > 0;
  if (operator === "<") return cmp < 0;
  if (operator === "^") return cmp >= 0 && actual[0] === base[0];
  if (operator === "~") return cmp >= 0 && actual[0] === base[0] && actual[1] === base[1];
  return cmp === 0;
}

function satisfiesUltra(range: string, version: string): boolean {
  const actual = versionTriplet(version);
  if (!actual) return false;
  return range
    .split("||")
    .map((clause) => clause.trim())
    .filter((clause) => clause.length > 0)
    .some((clause) => clause.split(/\s+/).every((token) => satisfiesToken(token, actual)));
}

function normalizeCapabilities(capabilities: CapabilitiesT): WorkflowIrT["capabilities"] {
  return {
    fs: {
      read: capabilities.fs?.read ?? [],
      write: capabilities.fs?.write ?? [],
    },
    net: capabilities.net ?? [],
    exec: capabilities.exec ?? [],
    secrets: capabilities.secrets ?? [],
    ui: { windows: capabilities.ui?.windows ?? 0 },
  };
}

function normalizeRequirements(requirements: RequirementsT | undefined): WorkflowIrT["requirements"] {
  return {
    ultra: requirements?.ultra ?? "",
    harnesses: requirements?.harnesses ?? [],
    tools: requirements?.tools ?? [],
  };
}

function buildIr(manifest: WorkflowManifestT): WorkflowIrT {
  const needs = effectiveNeeds(manifest);
  const steps: WorkflowIrT["steps"] = manifest.steps.map((step) => ({
    step,
    needs: needs.get(step.id) ?? [],
    inputs: step.inputs ?? [],
  }));
  const graph: WorkflowIrT["artifactGraph"] = [];
  const byName = new Map<string, WorkflowIrT["artifactGraph"][number]>();
  for (const input of manifest.inputs) {
    const edge = {
      name: input.name,
      producer: null,
      consumers: [] as string[],
    };
    graph.push(edge);
    byName.set(input.name, edge);
  }
  for (const entry of steps) {
    for (const output of entry.step.outputs ?? []) {
      if (byName.has(output.name)) continue;
      const edge = {
        name: output.name,
        producer: entry.step.id,
        consumers: [] as string[],
      };
      graph.push(edge);
      byName.set(output.name, edge);
    }
  }
  for (const entry of steps) {
    for (const name of entry.inputs) byName.get(name)?.consumers.push(entry.step.id);
  }
  return {
    entry: manifest.entry,
    inputs: manifest.inputs,
    outputs: manifest.outputs,
    steps,
    artifactGraph: graph,
    capabilities: normalizeCapabilities(manifest.capabilities),
    requirements: normalizeRequirements(manifest.requires),
  };
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

/**
 * Compile a package directory (or an in-memory file map) into a lockfile.
 * Pure apart from reading the package: no network, no model calls, no writes.
 */
export function compilePackage(source: CompileSource, options: CompileOptions = {}): CompileResult {
  const issues: CompileIssue[] = [];
  const add = (file: string, field: string, message: string): void => {
    issues.push({ file, field, message });
  };
  const maxBytes = options.maxPackageBytes ?? MAX_PACKAGE_BYTES;
  const loaded = typeof source === "string" ? loadDirectory(source, maxBytes) : loadMemory(source);
  if (!loaded.ok) return loaded;
  const files = loaded.files;
  const platform = options.platform ?? currentPlatform();

  const manifestText = textFile(files, "workflow.json");
  if (manifestText === null) {
    return {
      ok: false,
      issues: [
        {
          file: "workflow.json",
          field: "(root)",
          message: "workflow.json is missing or binary",
        },
      ],
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(manifestText);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "invalid JSON";
    return {
      ok: false,
      issues: [
        {
          file: "workflow.json",
          field: "(root)",
          message: `workflow.json is not valid JSON: ${detail}`,
        },
      ],
    };
  }
  if (!Value.Check(WorkflowManifest, value)) {
    for (const issue of [...Value.Errors(WorkflowManifest, value)].slice(0, 30)) {
      add("workflow.json", issue.path || "(root)", issue.message);
    }
    return { ok: false, issues };
  }
  const manifest = value;
  for (const issue of manifestIssues(manifest)) add("workflow.json", issue.field, issue.message);

  let totalBytes = 0;
  for (const bytes of files.values()) totalBytes += bytes.byteLength;
  if (totalBytes > maxBytes) add("(package)", "size", `package is ${totalBytes} bytes, above the ${maxBytes} byte cap`);

  const requireFile = (ref: string, field: string, kind: string): void => {
    if (!isSafeRelativePath(ref)) add("workflow.json", field, `${kind} path ${ref} leaves the package`);
    else if (!files.has(ref)) add("workflow.json", field, `${kind} file ${ref} is missing`);
  };
  const requireArtifactFile = (decl: { schema?: string }, field: string): void => {
    if (decl.schema !== undefined) requireFile(decl.schema, `${field}.schema`, "schema");
  };

  manifest.inputs.forEach((decl, index) => requireArtifactFile(decl, `inputs[${index}]`));
  manifest.outputs.forEach((decl, index) => requireArtifactFile(decl, `outputs[${index}]`));

  manifest.steps.forEach((step, index) => {
    (step.outputs ?? []).forEach((decl, outputIndex) => {
      requireArtifactFile(decl, `steps[${index}].outputs[${outputIndex}]`);
    });
    if (step.type === "agent") {
      requireFile(step.prompt, `steps[${index}].prompt`, "prompt");
      (step.checks ?? []).forEach((check, checkIndex) => {
        requireFile(check, `steps[${index}].checks[${checkIndex}]`, "check");
      });
    } else if (step.type === "tool") {
      (step.checks ?? []).forEach((check, checkIndex) => {
        requireFile(check, `steps[${index}].checks[${checkIndex}]`, "check");
      });
    } else if (step.ui !== undefined) {
      requireFile(step.ui, `steps[${index}].ui`, "UI panel");
    }
  });

  (manifest.tools ?? []).forEach((tool, index) => requireFile(tool.path, `tools[${index}].path`, "package tool"));
  (manifest.agentTools ?? []).forEach((tool, index) => {
    if (tool.schema !== undefined) requireFile(tool.schema, `agentTools[${index}].schema`, "tool schema");
  });
  if (manifest.setup?.instructions !== undefined) {
    requireFile(manifest.setup.instructions, "setup.instructions", "setup instructions");
  }
  if (manifest.ui?.run !== undefined) requireFile(manifest.ui.run, "ui.run", "run panel");

  if (manifest.platforms !== undefined && !manifest.platforms.includes(platform)) {
    add("workflow.json", "platforms", `package does not support ${platform}`);
  }
  const usedTools = new Set<string>();
  for (const step of manifest.steps) if (step.type === "tool" && step.tool !== undefined) usedTools.add(step.tool);
  for (const tool of manifest.agentTools ?? []) {
    if (tool.kind === "package" && tool.tool !== undefined) usedTools.add(tool.tool);
  }
  (manifest.tools ?? []).forEach((tool, index) => {
    if (usedTools.has(tool.id) && tool.platforms !== undefined && !tool.platforms.includes(platform)) {
      add("workflow.json", `tools[${index}].platforms`, `package tool ${tool.id} does not support ${platform}`);
    }
  });
  if (manifest.requires?.ultra !== undefined && !satisfiesUltra(manifest.requires.ultra, COMPILER_VERSION)) {
    add(
      "workflow.json",
      "requires.ultra",
      `package needs ultra ${manifest.requires.ultra}, compiler is ${COMPILER_VERSION}`,
    );
  }

  for (const [rel, bytes] of [...files.entries()].sort(([a], [b]) => compare(a, b))) {
    if (bytes.includes(0) || bytes.byteLength > 1_000_000) continue;
    const text = Buffer.from(bytes).toString("utf8");
    for (const { label, pattern } of SECRET_PATTERNS) {
      const match = pattern.exec(text);
      if (match) add(rel, `line ${lineOf(text, match.index)}`, `${label} is not allowed in a package`);
    }
  }

  if (issues.length > 0) return { ok: false, issues };

  const ir = buildIr(manifest);
  const hashes = hashFileMap(files);
  const lock: WorkflowLockT = {
    lockfileVersion: 1,
    compiler: COMPILER_VERSION,
    workflow: { id: manifest.id, version: manifest.version },
    irHash: computeIrHash(ir),
    files: hashes,
    ir,
  };
  for (const issue of lockIssues(lock)) add(WORKFLOW_LOCKFILE, issue.field, issue.message);
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, lock };
}
