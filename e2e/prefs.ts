import fs from "node:fs";
import path from "node:path";

export interface ShellFlags {
  test: boolean;
  mock: boolean;
  mockScript: string | null;
  live: boolean;
}

export type Json = Record<string, unknown>;

const MAX_RECENT = 8;
const MAX_RUN_SUMMARIES = 20;
const MAX_PATH = 4096;
const MAX_GRAPH_LIST = 200;

function isRecord(value: unknown): value is Json {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasOnlyKeys(map: Json, allowed: readonly string[]): boolean {
  return Object.keys(map).every((key) => allowed.includes(key));
}

function str(value: unknown, min: number, max: number): boolean {
  return typeof value === "string" && value.length >= min && value.length <= max;
}

function isNodeId(value: unknown): boolean {
  return typeof value === "string" && /^node-[a-z0-9-]+$/.test(value) && value.length > "node-".length;
}

function isRunId(value: unknown): boolean {
  return typeof value === "string" && /^run-[a-z0-9]+$/.test(value) && value.length > "run-".length;
}

function nonNegInt(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function validOpen(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (!hasOnlyKeys(value, ["projectPath", "graphFile"])) return false;
  return str(value.projectPath, 1, MAX_PATH) && str(value.graphFile, 1, 255);
}

function validProvider(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const allowed = ["where", "endpoint", "model", "remoteEndpoint", "remoteModel", "cliEndpoint", "cliModel"];
  if (!hasOnlyKeys(value, allowed)) return false;
  if (value.where !== "local" && value.where !== "remote" && value.where !== "cli") return false;
  if (!str(value.endpoint, 0, 2048) || !str(value.model, 0, 256)) return false;
  if (!str(value.remoteEndpoint, 0, 2048) || !str(value.remoteModel, 0, 256)) return false;
  if (value.cliEndpoint !== undefined && !str(value.cliEndpoint, 0, 64)) return false;
  if (value.cliModel !== undefined && !str(value.cliModel, 0, 256)) return false;
  return true;
}

function validMemory(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (!hasOnlyKeys(value, ["embed", "llm"])) return false;
  return validProvider(value.embed) && validProvider(value.llm);
}

function validRunSummary(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (!hasOnlyKeys(value, ["id", "graphPath", "transport", "phase", "startedAt", "finishedAt", "agents"])) return false;
  if (!isRunId(value.id) || !str(value.graphPath, 1, MAX_PATH)) return false;
  if (value.transport !== "mock" && value.transport !== "live") return false;
  if (value.phase !== "finished" && value.phase !== "checker-failed" && value.phase !== "cancelled") return false;
  if (!nonNegInt(value.startedAt) || !nonNegInt(value.finishedAt)) return false;
  if (!Array.isArray(value.agents) || value.agents.length > 40) return false;
  for (const agent of value.agents) {
    if (!isRecord(agent)) return false;
    if (!hasOnlyKeys(agent, ["id", "status", "sentence"])) return false;
    if (!isNodeId(agent.id)) return false;
    if (!["queued", "running", "ok", "failed", "skipped", "killed"].includes(String(agent.status))) return false;
    if (!str(agent.sentence, 0, 120)) return false;
  }
  return true;
}

function validRuns(value: unknown): boolean {
  if (!isRecord(value)) return false;
  for (const [key, list] of Object.entries(value)) {
    if (!str(key, 1, MAX_PATH)) return false;
    if (!Array.isArray(list) || list.length > MAX_RUN_SUMMARIES) return false;
    if (!list.every(validRunSummary)) return false;
  }
  return true;
}

/** Strict v2 envelope check mirroring `src-tauri/src/prefs.rs::validate_v2`. */
export function validateV2(value: unknown): string | null {
  if (!isRecord(value)) return "state: expected object";
  if (!hasOnlyKeys(value, ["version", "recentProjects", "open", "memory", "runs"])) {
    return "state: unknown field";
  }
  if (value.version !== 2) return `state.version: expected 2, got ${String(value.version)}`;
  const recent = value.recentProjects;
  if (!Array.isArray(recent)) return "state.recentProjects: expected array";
  if (recent.length > MAX_RECENT) return "state.recentProjects: more than 8 entries";
  for (const entry of recent) {
    if (!str(entry, 1, MAX_PATH)) return "state.recentProjects: invalid entry";
  }
  if (value.open !== undefined && !validOpen(value.open)) return "state.open: invalid";
  if (value.memory !== undefined && !validMemory(value.memory)) return "state.memory: invalid";
  if (value.runs !== undefined && !validRuns(value.runs)) return "state.runs: invalid";
  return null;
}

export function validateV1(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const allowed = [
    "version",
    "skills",
    "prompts",
    "graph",
    "attachments",
    "budgets",
    "runs",
    "projectPath",
    "recentProjects",
    "open",
    "memory",
    "retained",
  ];
  if (!hasOnlyKeys(value, allowed)) return false;
  if (value.version !== 1) return false;
  if (value.projectPath !== undefined && !str(value.projectPath, 1, MAX_PATH)) return false;
  if (value.recentProjects !== undefined) {
    if (!Array.isArray(value.recentProjects) || value.recentProjects.length > MAX_RECENT) return false;
    if (!value.recentProjects.every((entry) => str(entry, 1, MAX_PATH))) return false;
  }
  if (value.open !== undefined && !validOpen(value.open)) return false;
  if (value.memory !== undefined && !validMemory(value.memory)) return false;
  return true;
}

function validRunsSlice(value: unknown): Record<string, unknown[]> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, unknown[]> = {};
  for (const [key, list] of Object.entries(value)) {
    if (!str(key, 1, MAX_PATH) || !Array.isArray(list)) continue;
    const rows = list.filter(validRunSummary).slice(-MAX_RUN_SUMMARIES);
    if (rows.length > 0) out[key] = rows;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Drop invalid slices and old v1 fields; mirrors `normalizePrefs`. */
export function normalizePrefs(input: unknown): Json {
  if (validateV2(input) === null) return input as Json;
  const raw = isRecord(input) ? input : {};
  const recent = Array.isArray(raw.recentProjects)
    ? raw.recentProjects.filter((entry) => str(entry, 1, MAX_PATH)).slice(0, MAX_RECENT)
    : [];
  const next: Json = { version: 2, recentProjects: recent };
  if (validOpen(raw.open)) next.open = raw.open;
  if (validMemory(raw.memory)) next.memory = raw.memory;
  const runs = validRunsSlice(raw.runs);
  if (runs !== undefined) next.runs = runs;
  return next;
}

export function plainDirectory(dir: string): boolean {
  try {
    const stat = fs.lstatSync(dir);
    return !stat.isSymbolicLink() && stat.isDirectory();
  } catch {
    return false;
  }
}

function isSafeGraphName(name: string): boolean {
  if (name.length < 1 || name.length > 255) return false;
  if (name.includes("/") || name.includes("\\") || name.includes("\0")) return false;
  if (name === "." || name === ".." || path.basename(name) !== name) return false;
  return name.toLowerCase().endsWith(".graph");
}

function regularFileInside(root: string, full: string): boolean {
  const name = path.basename(full);
  if (!isSafeGraphName(name) || path.dirname(full) !== root) return false;
  try {
    const rootStat = fs.lstatSync(root);
    const fileStat = fs.lstatSync(full);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return false;
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) return false;
    const rootReal = fs.realpathSync(root);
    const fileReal = fs.realpathSync(full);
    const prefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
    return fileReal.startsWith(prefix);
  } catch {
    return false;
  }
}

export function listTopLevelGraphs(root: string): string[] {
  if (!plainDirectory(root)) return [];
  let entries: string[];
  try {
    entries = fs.readdirSync(root);
  } catch {
    return [];
  }
  return entries
    .filter(
      (name) => name !== "node_modules" && isSafeGraphName(name) && regularFileInside(root, path.join(root, name)),
    )
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()) || a.localeCompare(b))
    .slice(0, MAX_GRAPH_LIST);
}

function prependRecent(base: Json, dir: string): string[] {
  const existing = Array.isArray(base.recentProjects)
    ? base.recentProjects.filter((entry): entry is string => typeof entry === "string")
    : [];
  const out: string[] = [];
  for (const candidate of [dir, ...existing]) {
    if (!out.includes(candidate)) out.push(candidate);
    if (out.length === MAX_RECENT) break;
  }
  return out;
}

/** v1 launch rule: a v1 file with projectPath and one top-level graph opens it. */
export function withSingleGraphOpen(input: unknown): Json {
  if (validateV2(input) === null) return input as Json;
  const base = normalizePrefs(input);
  if (!validateV1(input)) return base;
  const v1 = input as Json;
  const existingOpen = base.open;
  if (isRecord(existingOpen) && typeof existingOpen.projectPath === "string") {
    return {
      ...base,
      recentProjects: prependRecent(base, existingOpen.projectPath),
    };
  }
  const projectPath = typeof v1.projectPath === "string" ? v1.projectPath : null;
  if (projectPath === null) return base;
  const recentProjects = prependRecent(base, projectPath);
  const graphs = listTopLevelGraphs(projectPath);
  if (graphs.length !== 1) return { ...base, recentProjects };
  return {
    ...base,
    recentProjects,
    open: { projectPath, graphFile: graphs[0]! },
  };
}

export function rememberSelected(current: Json, selected: string): Json {
  const base = normalizePrefs(current);
  const recentProjects = prependRecent(base, selected);
  const next: Json = { version: 2, recentProjects };
  if (isRecord(base.open) && base.open.projectPath === selected) next.open = base.open;
  if (base.memory !== undefined) next.memory = base.memory;
  if (base.runs !== undefined) next.runs = base.runs;
  return next;
}

export function flagsFromEnv(env: Record<string, string | undefined>, overrides?: Partial<ShellFlags>): ShellFlags {
  const test = env.ULTRA_TEST === "1";
  const derived: ShellFlags = {
    test,
    mock: test && env.ULTRA_MOCK === "1",
    mockScript: test ? (env.ULTRA_MOCK_SCRIPT ?? null) : null,
    live: env.ULTRA_LIVE === "1",
  };
  return { ...derived, ...(overrides ?? {}) };
}
