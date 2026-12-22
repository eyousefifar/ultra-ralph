import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveLivePtyRoute, type RouteEnv } from "./live-routing";
import type { ModelOptionT } from "@shared/contracts/models";

/**
 * Model catalogs per harness (operator request: the inspector's model field
 * is a CHOICE list fetched from the harness, never free text). Fetched by the
 * run-host — the process that already owns harness CLI resolution.
 *
 * Channels, one per agent (researched against the installed CLIs 2026-10-07):
 * - grok:  `grok models` — parse the "Available models" bullet list.
 * - codex: app-server JSON lines — `initialize` handshake, then `model/list`
 *          (paginated Model entries; hidden ones are skipped).
 * - zcode: the provider registry's on-disk descriptors —
 *          `~/.zcode/v2/runtime/provider/…/zcode-builtin*.json` carry
 *          `builtinModelIds`, `provider_config.json` adds the operator's
 *          personal/model order (minus disabled entries), and Factory's
 *          `~/.factory/settings.json` adds Droid custom models. Defaults come
 *          from `provider_config.json → defaultModelSelection` or config.json.
 * - claude / gemini: no list interface exists, so once the CLI resolves we
 *          return a curated fallback id list (not invented per-host data).
 * - omp:   `omp models --json` — JSON `{models: [...]}`; chat selectors are
 *          used as ids and the default is read from `~/.omp/agent/config.yml`.
 */

const SPAWN_TIMEOUT_MS = 12_000;
const MAX_OUTPUT_BYTES = 512 * 1024;
const MAX_MODELS = 400;

export class ModelCatalogError extends Error {}

function spawnLines(
  command: string,
  args: string[],
  input: string[] | null,
  onLine: (line: string) => void,
  isComplete: () => boolean = () => false,
  env: NodeJS.ProcessEnv = process.env,
  onStarted?: (sendLine: (line: string) => void) => void,
  timeoutMs: number = SPAWN_TIMEOUT_MS,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
      env,
    });
    let out = "";
    let stderr = "";
    let settled = false;
    const terminate = (): void => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      try {
        if (process.platform !== "win32" && child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      }
    };
    const finish = (err?: Error, killProcess = false): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killProcess) terminate();
      err ? reject(err) : resolve();
    };
    const timer = setTimeout(() => {
      // A harness that answered but lingers (an app-server waiting for more
      // RPCs) is a SUCCESS — kill it quietly and hand over what arrived.
      finish(isComplete() ? undefined : new ModelCatalogError(`harness did not answer within ${timeoutMs}ms`), true);
    }, timeoutMs);
    // 'close' fires after stdio flushed — 'exit' can beat the final chunk.
    child.on("error", (err) =>
      finish(new ModelCatalogError(`cannot run ${command}: ${String(err).slice(0, 120)}`), true),
    );
    child.on("close", (code) => {
      if (settled) return;
      if (out !== "") {
        const tail = out;
        out = "";
        try {
          onLine(tail);
        } catch (err) {
          finish(err instanceof Error ? err : new ModelCatalogError(String(err)));
          return;
        }
      }
      if (isComplete()) {
        finish();
        return;
      }
      if (code !== 0 && code !== null) {
        const detail = stderr.replace(/\s+/g, " ").trim().slice(0, 160);
        finish(new ModelCatalogError(`${path.basename(command)} exited ${code}${detail === "" ? "" : `: ${detail}`}`));
        return;
      }
      finish();
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
      if (out.length > MAX_OUTPUT_BYTES) {
        finish(new ModelCatalogError("model catalog output exceeded 512 kB"), true);
        return;
      }
      let nl = out.indexOf("\n");
      while (nl !== -1) {
        onLine(out.slice(0, nl));
        out = out.slice(nl + 1);
        nl = out.indexOf("\n");
      }
      if (isComplete()) finish(undefined, true);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 2_000) stderr += chunk.toString("utf8");
    });
    const sendLine = (line: string): void => {
      if (settled) return;
      try {
        child.stdin?.write(line + "\n");
      } catch {
        /* closed stdin is reported by close/timeout */
      }
    };
    try {
      child.stdin?.on("error", () => {});
      for (const line of input ?? []) sendLine(line);
      if (input !== null && onStarted === undefined) child.stdin?.end();
    } catch {
      /* a harness that closed its stdin early still may have answered */
    }
    onStarted?.(sendLine);
  });
}

async function grokCatalog(command: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<ModelOptionT[]> {
  const options: ModelOptionT[] = [];
  const push = (id: string, isDefault: boolean): void => {
    const existing = options.find((o) => o.id === id);
    if (existing === undefined) {
      options.push({ id, ...(isDefault ? { isDefault: true } : {}) });
      return;
    }
    // grok states the default twice (prologue + bullet) — merge, don't dup
    if (isDefault) existing.isDefault = true;
  };
  await spawnLines(
    command,
    ["models"],
    null,
    (line) => {
      // "  * grok-4.7 (default)", "  - grok-4.5", "  • grok-4.6"
      const bullet = /^\s*[*\-•]\s+(\S+)\s*(\(default\))?\s*$/iu.exec(line);
      if (bullet) {
        push(bullet[1]!, bullet[2] !== undefined);
        return;
      }
      const declared = /^Default model:\s*(\S+)\s*$/.exec(line);
      if (declared) push(declared[1]!, true);
    },
    () => false,
    env,
    undefined,
    timeoutMs,
  );
  if (options.length === 0) throw new ModelCatalogError("grok models produced no entries");
  return options.slice(0, 64);
}

interface CodexModelRow {
  id?: string;
  model?: string;
  displayName?: string;
  hidden?: boolean;
}

async function codexCatalog(command: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<ModelOptionT[]> {
  const options: ModelOptionT[] = [];
  let sawResponse = false;
  let failure: string | null = null;
  let listId = 1;
  let activeListId = 0;
  let sendList: (params: Record<string, unknown>) => void = () => {};
  await spawnLines(
    command,
    ["app-server"],
    [
      JSON.stringify({
        id: 0,
        method: "initialize",
        params: {
          clientInfo: {
            name: "ultra-ralph",
            title: "Ultra Ralph",
            version: "0.1.0",
          },
        },
      }),
    ],
    (line) => {
      if (failure !== null) return;
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      const row = msg as {
        id?: number;
        error?: { message?: string };
        result?: { data?: CodexModelRow[]; nextCursor?: string | null };
      };
      if (row.id === 0 && activeListId === 0) {
        // Wait for initialize before sending model/list; real app-servers
        // reject out-of-order requests.
        sendList({});
        return;
      }
      if (row.id !== activeListId) return;
      if (row.error) {
        failure = `codex model/list failed: ${String(row.error.message).slice(0, 120)}`;
        return;
      }
      for (const m of row.result?.data ?? []) {
        const id = m.id ?? m.model;
        if (!id || m.hidden === true) continue;
        options.push({
          id,
          ...(m.displayName !== undefined && m.displayName !== id ? { displayName: m.displayName.slice(0, 128) } : {}),
          ...(options.length === 0 ? { isDefault: true } : {}),
        });
      }
      const next =
        typeof row.result?.nextCursor === "string" && row.result.nextCursor !== "" ? row.result.nextCursor : null;
      if (next !== null && options.length < 64) {
        sendList({ cursor: next });
        return;
      }
      sawResponse = true;
    },
    () => sawResponse || failure !== null,
    env,
    (sendLine) => {
      sendList = (params) => {
        const id = listId;
        listId += 1;
        activeListId = id;
        sendLine(JSON.stringify({ id, method: "model/list", params }));
      };
      // First model/list is triggered by the initialize response above.
    },
    timeoutMs,
  );
  if (failure !== null) throw new ModelCatalogError(failure);
  if (!sawResponse) throw new ModelCatalogError("codex did not answer model/list");
  return options.slice(0, 64);
}

/**
 * Curated fallback ids for Claude Code: the CLI has no list command, so these
 * are the stable aliases it accepts plus a few dated full ids. Once the binary
 * resolves this list is shown instead of reporting the catalog unavailable.
 */
const CLAUDE_FALLBACK_MODELS: readonly ModelOptionT[] = [
  { id: "sonnet", displayName: "Sonnet", isDefault: true },
  { id: "opus", displayName: "Opus" },
  { id: "haiku", displayName: "Haiku" },
  { id: "claude-sonnet-4-5-20250929", displayName: "Claude Sonnet 4.5" },
  { id: "claude-opus-4-1-20250805", displayName: "Claude Opus 4.1" },
  { id: "claude-haiku-4-5-20251001", displayName: "Claude Haiku 4.5" },
];

function claudeCatalog(): ModelOptionT[] {
  return CLAUDE_FALLBACK_MODELS.map((model) => ({ ...model }));
}

/**
 * Curated fallback ids for Gemini CLI: no list command exists. A configured
 * model in `~/.gemini/settings.json` is included and takes the default mark.
 */
const GEMINI_FALLBACK_MODELS: readonly ModelOptionT[] = [
  { id: "gemini-2.5-pro", displayName: "Gemini 2.5 Pro", isDefault: true },
  { id: "gemini-2.5-flash", displayName: "Gemini 2.5 Flash" },
  { id: "gemini-2.5-flash-lite", displayName: "Gemini 2.5 Flash Lite" },
  { id: "gemini-2.0-flash", displayName: "Gemini 2.0 Flash" },
];

function geminiCatalog(home: string | null): ModelOptionT[] {
  const configured = home === null ? null : readGeminiConfiguredModel(home);
  const models: ModelOptionT[] = GEMINI_FALLBACK_MODELS.map((model) => ({
    id: model.id,
    ...(model.displayName === undefined ? {} : { displayName: model.displayName }),
  }));
  if (configured === null) {
    models[0]!.isDefault = true;
    return models;
  }
  const existing = models.find((model) => model.id === configured);
  if (existing) existing.isDefault = true;
  else models.unshift({ id: configured, isDefault: true });
  return models;
}

function readGeminiConfiguredModel(home: string): string | null {
  const parsed = readJson(path.join(home, ".gemini", "settings.json"));
  const root = asRecord(parsed);
  if (!root) return null;
  let raw: unknown = root.model;
  if (typeof raw !== "string") {
    const modelObject = asRecord(raw);
    raw = modelObject?.name ?? modelObject?.id;
  }
  if (typeof raw !== "string") raw = root.modelName;
  if (typeof raw !== "string") raw = asRecord(root.gemini)?.model;
  const id = typeof raw === "string" ? raw.trim() : "";
  if (id === "" || id.length > 128) return null;
  return id;
}

async function ompCatalog(
  command: string,
  env: NodeJS.ProcessEnv,
  home: string | null,
  timeoutMs: number,
): Promise<ModelOptionT[]> {
  let raw = "";
  await spawnLines(
    command,
    ["models", "--json"],
    null,
    (line) => {
      raw += `${line}\n`;
    },
    () => false,
    env,
    undefined,
    timeoutMs,
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ModelCatalogError("omp models did not return JSON");
  }
  const rows = Array.isArray(parsed) ? parsed : asRecord(parsed)?.models;
  if (!Array.isArray(rows)) throw new ModelCatalogError("omp models returned an unexpected shape");
  const options: ModelOptionT[] = [];
  const seen = new Set<string>();
  for (const rawRow of rows) {
    const row = asRecord(rawRow);
    if (!row || row.kind !== "chat") continue;
    const id = typeof row.selector === "string" ? row.selector.trim() : "";
    if (id === "" || id.length > 128 || seen.has(id)) continue;
    seen.add(id);
    const name = typeof row.name === "string" ? row.name.trim() : "";
    options.push({ id, ...(name !== "" && name !== id ? { displayName: name.slice(0, 128) } : {}) });
    if (options.length >= MAX_MODELS) break;
  }
  if (options.length === 0) throw new ModelCatalogError("omp models produced no chat models");
  const preferred = readOmpDefaultModel(home, seen);
  const defaultId = preferred ?? options[0]!.id;
  for (const option of options) {
    if (option.id === defaultId) option.isDefault = true;
  }
  return options;
}

function readOmpDefaultModel(home: string | null, selectors: Set<string>): string | null {
  if (home === null) return null;
  const text = readText(path.join(home, ".omp", "agent", "config.yml"));
  if (text === null) return null;
  let inRoles = false;
  let candidate = "";
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    if (!/^\s/.test(rawLine)) {
      inRoles = /^modelRoles\s*:/.test(trimmed);
      continue;
    }
    if (!inRoles) continue;
    const match = /^default\s*:\s*(.+?)\s*$/.exec(trimmed);
    if (match) candidate = match[1]!.replace(/^["']|["']$/g, "").trim();
  }
  return resolveModelPreference(candidate, selectors);
}

function resolveModelPreference(candidate: string, selectors: Set<string>): string | null {
  if (candidate === "") return null;
  if (selectors.has(candidate)) return candidate;
  // OMP role configs append a thinking level (e.g. `zai/glm-5.4:high`).
  let base = candidate;
  while (base.includes(":")) {
    base = base.slice(0, base.lastIndexOf(":"));
    if (selectors.has(base)) return base;
  }
  return null;
}

/** Union of `builtinModelIds` across the shipped provider templates, with the
 *  operator's configured models, Factory custom models, and default marked.
 *  Pure file reads — no login. */
function zcodeCatalog(env: RouteEnv): ModelOptionT[] {
  const roots = zcodeRoots(env);
  let root = roots[0]!;
  let runtimeDir = path.join(root, "v2", "runtime", "provider");
  for (const candidate of roots) {
    const runtime = path.join(candidate, "v2", "runtime", "provider");
    if (
      fs.existsSync(runtime) ||
      fs.existsSync(path.join(candidate, "v2", "provider_config.json")) ||
      fs.existsSync(path.join(candidate, "v2", "config.json"))
    ) {
      root = candidate;
      runtimeDir = runtime;
      break;
    }
  }

  const options = new Map<string, ModelOptionT>();
  const addOption = (rawId: unknown, rawDisplayName?: string): void => {
    if (typeof rawId !== "string") return;
    const id = rawId.trim();
    if (id === "" || id.length > 128) return;
    const displayName = rawDisplayName?.trim() ?? "";
    const existing = options.get(id);
    if (existing !== undefined) {
      if (existing.displayName === undefined && displayName !== "" && displayName !== id) {
        existing.displayName = displayName.slice(0, 128);
      }
      return;
    }
    options.set(id, {
      id,
      ...(displayName !== "" && displayName !== id ? { displayName: displayName.slice(0, 128) } : {}),
    });
  };

  const providerConfig = readJson(path.join(root, "v2", "provider_config.json"));
  const providerConfigRoot = asRecord(providerConfig?.config) ?? asRecord(providerConfig);
  const providerConfigRules = asRecord(providerConfigRoot?.providerConfigRules);
  const modelConfigRules = asRecord(providerConfigRoot?.modelConfigRules);

  const disabled = new Set<string>();
  for (const field of ["providerModelRules", "manualProviderModelRules"]) {
    const rules = modelConfigRules?.[field];
    if (!Array.isArray(rules)) continue;
    for (const rawRule of rules) {
      const rule = asRecord(rawRule);
      const config = asRecord(rule?.config);
      if (!rule || config?.enabled !== false) continue;
      const modelId = typeof rule.modelId === "string" ? rule.modelId.trim() : "";
      const providerId = typeof rule.providerId === "string" ? rule.providerId.trim() : "";
      if (modelId !== "") disabled.add(`${providerId}\0${modelId}`);
    }
  }

  const providerRules = providerConfigRules?.providerRules;
  if (Array.isArray(providerRules)) {
    for (const rawRule of providerRules) {
      const rule = asRecord(rawRule);
      if (!rule) continue;
      const providerId = typeof rule.providerId === "string" ? rule.providerId.trim() : "";
      const config = asRecord(rule.config);
      for (const id of [...stringIds(config?.personalModelIds), ...stringIds(config?.modelOrder)]) {
        if (providerId !== "" && disabled.has(`${providerId}\0${id}`)) continue;
        addOption(id);
      }
    }
  }

  const home = explicitHome(env);
  const customAliases = new Map<string, string>();
  const factorySettings = home === null ? null : readJson(path.join(home, ".factory", "settings.json"));
  const customModels = factorySettings?.customModels;
  if (Array.isArray(customModels)) {
    for (const [index, rawCustom] of customModels.entries()) {
      const custom = asRecord(rawCustom);
      if (!custom) continue;
      const model = typeof custom.model === "string" ? custom.model.trim() : "";
      const displayName = typeof custom.displayName === "string" ? custom.displayName.trim() : "";
      const slug = (displayName || model).replace(/\s+/g, "-");
      const alias = slug === "" ? "" : `custom:${slug}-${index}`;
      const id = model !== "" ? model : alias;
      if (id === "") continue;
      addOption(id, displayName);
      if (alias !== "" && alias !== id) customAliases.set(alias, id);
    }
  }

  const descriptors: string[] = [];
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && /^zcode-builtin.*\.json$/.test(entry.name)) descriptors.push(full);
    }
  };
  walk(runtimeDir);
  descriptors.sort(compareDescriptorVersions);

  let descriptorIds = 0;
  for (const file of descriptors) {
    const parsed = readJson(file);
    if (!parsed) continue;
    const config = asRecord(parsed.config) ?? parsed;
    const rules = asRecord(config.providerConfigRules);
    for (const field of ["templateRules", "providerRules"]) {
      const entries = rules?.[field];
      if (!Array.isArray(entries)) continue;
      for (const rawRule of entries) {
        const rule = asRecord(rawRule);
        const ruleConfig = asRecord(rule?.config);
        for (const id of stringIds(ruleConfig?.builtinModelIds)) {
          descriptorIds += 1;
          addOption(id);
        }
      }
    }
  }
  if (descriptorIds === 0) throw new ModelCatalogError("no zcode provider descriptor found (is zcode installed?)");

  const defaultSelection =
    asRecord(providerConfigRoot?.defaultModelSelection) ?? asRecord(providerConfig?.defaultModelSelection);
  let defaultId =
    firstString(defaultSelection?.modelId, defaultSelection?.model, defaultSelection?.id) ??
    currentModelFromZcodeConfig(readJson(path.join(root, "v2", "config.json")));
  if (defaultId !== undefined) defaultId = customAliases.get(defaultId) ?? defaultId;

  const models = [...options.values()].slice(0, MAX_MODELS);
  if (defaultId !== undefined) {
    for (const model of models) {
      if (model.id === defaultId) model.isDefault = true;
    }
  }
  return models;
}

function compareDescriptorVersions(a: string, b: string): number {
  const versionOf = (file: string): number[] => {
    const match = /[\\/]provider[\\/][^\\/]+[\\/]([^\\/]+)[\\/]/.exec(file);
    if (!match) return [];
    return match[1]!
      .split(/[^0-9]+/)
      .filter(Boolean)
      .map(Number);
  };
  const left = versionOf(a);
  const right = versionOf(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const lv = left[i] ?? 0;
    const rv = right[i] ?? 0;
    if (lv !== rv) return rv - lv;
  }
  return b.localeCompare(a);
}

/** User config dirs are only read from an explicit env HOME/USERPROFILE. */
function explicitHome(env: RouteEnv): string | null {
  const home = env.HOME ?? env.USERPROFILE;
  return typeof home === "string" && home.trim() !== "" ? home : null;
}

function zcodeRoots(env: RouteEnv): string[] {
  const explicit = env.ZCODE_DATA_BASE_DIR?.trim();
  if (explicit) return [path.join(explicit, ".zcode"), explicit];
  const home = env.HOME ?? env.USERPROFILE ?? os.homedir();
  return [path.join(home, ".zcode"), path.join(home, ".zcode-standalone", ".zcode")];
}

function currentModelFromZcodeConfig(value: unknown): string | undefined {
  const root = asRecord(value);
  if (!root) return undefined;
  const config = asRecord(root.config) ?? root;
  for (const key of ["defaultModelSelection", "modelSelection"]) {
    const selection = asRecord(config[key] ?? root[key]);
    const found = firstString(selection?.modelId, selection?.model, selection?.id);
    if (found !== undefined) return found;
  }
  return firstString(
    config.currentModel,
    config.defaultModel,
    config.selectedModel,
    config.currentModelId,
    config.model,
    root.currentModel,
    root.defaultModel,
    root.selectedModel,
    root.model,
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return undefined;
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function readJson(file: string): Record<string, unknown> | null {
  const text = readText(file);
  if (text === null) return null;
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return null;
  }
}

export interface FetchModelCatalogOptions {
  timeoutMs?: number;
}

/** Fetch a harness's model catalog. Throws ModelCatalogError with a readable
 *  message; main degrades that into `{models: [], unavailable}` for the UI. */
export async function fetchModelCatalog(
  agent: string,
  env: RouteEnv,
  options: FetchModelCatalogOptions = {},
): Promise<ModelOptionT[]> {
  const timeoutMs = options.timeoutMs ?? SPAWN_TIMEOUT_MS;
  if (agent === "zcode") return zcodeCatalog(env);
  const home = explicitHome(env);
  const route = resolveLivePtyRoute(env, agent);
  if (route.kind !== "pty") throw new ModelCatalogError(`no CLI configured for agent "${agent}"`);
  const pathParts = [env.PATH, process.env.PATH].filter(
    (part): part is string => typeof part === "string" && part !== "",
  );
  const childEnv = { ...process.env, ...env, PATH: [...new Set(pathParts)].join(":") };
  if (agent === "grok") return grokCatalog(route.command, childEnv, timeoutMs);
  if (agent === "codex") return codexCatalog(route.command, childEnv, timeoutMs);
  if (agent === "claude") return claudeCatalog();
  if (agent === "gemini") return geminiCatalog(home);
  if (agent === "omp") return ompCatalog(route.command, childEnv, home, timeoutMs);
  throw new ModelCatalogError(`no model catalog channel for "${agent}" on this host`);
}
