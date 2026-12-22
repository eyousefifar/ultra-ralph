import { runInAction } from "mobx";
import { readPaths } from "@shared/studio/document";
import { ensureProjectReads } from "./studio-files";
import type { StudioStore } from "./studio-store";

/** One harness turn. A frozen or archived row is a transcript line, not a write. */
export async function sendInstruction(store: StudioStore, instruction: string): Promise<void> {
  const text = instruction.trim();
  const doc = store.doc;
  if (!text || !doc || !store.agentId) return;
  const row = doc.selected;
  if (!row || row.label !== "draft") {
    const version = row?.version ?? 0;
    const label = row?.label ?? "missing";
    store.messages.push({
      role: "operator",
      text: `v${version} is ${label}. The draft is the file I can write.`,
    });
    return;
  }
  store.messages.push({ role: "operator", text });
  if (!window.ultra?.studio?.session) {
    store.messages.push({
      role: "cli",
      text: "The run host is not running. Nothing was written.",
    });
    return;
  }
  if (store.sessionOpen) {
    window.ultra.studio.session({ kind: "send", text });
    return;
  }
  const agentId = store.agentId;
  const document = row.text;
  const agent = store.harnessId;
  const model = store.model.trim();
  const target = store.filesystemTarget;
  await ensureProjectReads(store, readPaths(document));
  const files = readPaths(document).flatMap((path) => {
    const cached = store.reads.get(path);
    if (!cached || cached.kind !== "text") return [];
    return [{ path, text: cached.text }];
  });
  runInAction(() => {
    const current = store.doc?.selected;
    if (store.agentId !== agentId || !current || current.label !== "draft") return;
    if (store.sessionOpen) {
      window.ultra?.studio?.session?.({ kind: "send", text });
      return;
    }
    store.sessionOpen = true;
    window.ultra?.studio?.session?.({
      kind: "start",
      agent,
      target,
      instruction: text,
      document,
      files,
      memory: [],
      ...(model === "" ? {} : { model }),
    });
  });
}
