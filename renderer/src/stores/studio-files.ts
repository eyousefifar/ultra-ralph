import { runInAction } from "mobx";
import {
  agentDocument,
  filePathFromName,
  finalForm,
  proseOf,
  readPaths,
  stubForPath,
  MISSING_FILE,
} from "@shared/studio/document";
import { countTokens } from "@shared/text/token-count";
import type { StudioStore } from "./studio-store";

export type ReadCache =
  { kind: "text"; text: string; tokens: number } | { kind: "missing" } | { kind: "reason"; reason: string };

const inflight = new WeakMap<StudioStore, Map<string, Promise<string>>>();

function flight(store: StudioStore): Map<string, Promise<string>> {
  let pending = inflight.get(store);
  if (!pending) {
    pending = new Map();
    inflight.set(store, pending);
  }
  return pending;
}

export async function readProjectFile(store: StudioStore, path: string): Promise<string> {
  const pending = flight(store);
  const existing = pending.get(path);
  if (existing) return existing;
  const job = loadProjectFile(store, path).finally(() => {
    if (pending.get(path) === job) pending.delete(path);
  });
  pending.set(path, job);
  return job;
}

async function loadProjectFile(store: StudioStore, path: string): Promise<string> {
  const result = await window.ultra?.project?.read?.({ path });
  let entry: ReadCache;
  let text: string;
  if (!result) {
    entry = { kind: "missing" };
    text = MISSING_FILE;
  } else if ("reason" in result) {
    entry = result.reason === MISSING_FILE ? { kind: "missing" } : { kind: "reason", reason: result.reason };
    text = result.reason;
  } else {
    entry = {
      kind: "text",
      text: result.text,
      tokens: countTokens(result.text),
    };
    text = result.text;
  }
  runInAction(() => store.remember(path, entry));
  return text;
}

/** Read paths that are not cached yet. Cached text, missing, and refusals stay put. */
export async function ensureProjectReads(store: StudioStore, paths: string[]): Promise<void> {
  await Promise.all(paths.filter((path) => !store.reads.has(path)).map((path) => readProjectFile(store, path)));
}

export async function openProjectFiles(store: StudioStore): Promise<void> {
  store.filesOpen = true;
  store.window = null;
  const result = await window.ultra?.project?.list?.();
  if (!result || !("paths" in result)) return;
  runInAction(() => {
    store.paths = result.paths;
  });
}

export async function selectListedFile(store: StudioStore, path: string): Promise<void> {
  store.panelPath = path;
  const text = await readProjectFile(store, path);
  runInAction(() => {
    store.panelText = text;
  });
}

export async function openProjectPath(store: StudioStore, path: string): Promise<void> {
  store.filesOpen = false;
  const text = await readProjectFile(store, path);
  runInAction(() => {
    store.window = { title: path, path, text, edit: true };
  });
}

export async function compileFinalForm(store: StudioStore): Promise<void> {
  const text = store.doc?.selectedText ?? "";
  const paths = readPaths(text);
  await ensureProjectReads(store, paths);
  const files = paths.map((path) => ({ path, text: store.bodyFor(path) }));
  const form = finalForm(proseOf(text), files);
  runInAction(() => {
    store.filesOpen = false;
    store.window = { title: "Final form", path: "", text: form, edit: false };
  });
}

export function addPathToAgent(store: StudioStore, path: string): void {
  const doc = store.doc;
  if (!doc || doc.selectedLabel !== "draft") return;
  const reads = readPaths(doc.selectedText);
  if (reads.includes(path)) return;
  doc.setText(agentDocument(proseOf(doc.selectedText), [...reads, path]));
}

export async function createProjectFile(store: StudioStore, raw: string): Promise<void> {
  const rel = filePathFromName(raw);
  if (!rel) {
    store.lastError = "path is not a project markdown file";
    return;
  }
  const stub = stubForPath(rel);
  const result = await window.ultra?.project?.write?.({
    path: rel,
    text: stub,
    createOnly: true,
  });
  if (!result) {
    store.lastError = "project files are unavailable";
    return;
  }
  if ("reason" in result) {
    if (result.reason === "file already exists") {
      await selectListedFile(store, rel);
      return;
    }
    runInAction(() => {
      store.lastError = result.reason;
    });
    return;
  }
  runInAction(() => {
    store.remember(rel, {
      kind: "text",
      text: stub,
      tokens: countTokens(stub),
    });
    if (!store.paths.includes(rel)) store.paths = [...store.paths, rel].sort((a, b) => a.localeCompare(b));
    store.panelPath = rel;
    store.panelText = stub;
    store.lastError = "";
  });
}
