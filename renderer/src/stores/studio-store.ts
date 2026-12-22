import { autorun, makeAutoObservable, runInAction } from "mobx";
import type { StudioFileT } from "@shared/contracts/studio";
import { StudioFile } from "@shared/contracts/studio";
import { Value } from "@sinclair/typebox/value";
import { readPaths, MISSING_FILE } from "@shared/studio/document";
import { countTokens } from "@shared/text/token-count";
import type { PromptRefT } from "@shared/contracts/prompt";
import { graphStore } from "./graph-store";
import { makeVersion, PromptStore } from "./prompt-store";
import type { ReadCache } from "./studio-files";
import {
  addPathToAgent,
  compileFinalForm,
  createProjectFile,
  openProjectFiles,
  openProjectPath,
  readProjectFile,
  selectListedFile,
} from "./studio-files";
import { HARNESS_OPTIONS } from "@/lib/harnesses";
import { sendInstruction } from "./studio-send";

export interface StudioMessage {
  role: "operator" | "cli";
  text: string;
}

export interface StudioWindow {
  title: string;
  path: string;
  text: string;
  edit: boolean;
}

function isHarness(value: string): boolean {
  return HARNESS_OPTIONS.some((option) => option.id === value);
}

/** Per-node documents, file cache, and the harness transcript. Does not import forge. */
export class StudioStore {
  docs = new Map<string, PromptStore>();
  agentId = "";
  loaded = false;
  writable = true;
  target = "";
  harnessId: string = "zcode";
  /** Empty means the harness default. Sent with the start message when set. */
  model = "";
  messages: StudioMessage[] = [];
  sessionOpen = false;
  filesOpen = false;
  paths: string[] = [];
  panelPath = "";
  panelText = "";
  window: StudioWindow | null = null;
  reads = new Map<string, ReadCache>();
  lastError = "";
  private sessionBound = false;

  constructor() {
    makeAutoObservable(this);
  }

  get doc(): PromptStore | null {
    if (!this.agentId) return null;
    return this.docs.get(this.agentId) ?? null;
  }

  get displayTarget(): string {
    return this.target || "agent.md";
  }

  get filesystemTarget(): string {
    if (this.target) return this.target;
    return graphStore.node(this.agentId)?.md || "agent.md";
  }

  get isDraft(): boolean {
    return this.doc?.selectedLabel === "draft";
  }

  get sees(): string {
    const reads = this.doc ? readPaths(this.doc.selectedText) : [];
    const files = reads.length > 0 ? reads.join(", ") : "no files yet";
    return `Editing ${this.displayTarget}. Knows agent.md, ${files}, and memory ().`;
  }

  get meterTokens(): number {
    const text = this.doc?.selectedText ?? "";
    let total = countTokens(text);
    for (const path of readPaths(text)) {
      const cached = this.reads.get(path);
      if (cached?.kind === "text") total += cached.tokens;
      else if (!cached) void readProjectFile(this, path);
    }
    return total;
  }

  get saveFingerprint(): string {
    const parts: string[] = [];
    for (const [id, doc] of this.docs) {
      const rows = doc.versions.map((row) => `${row.version}:${row.label}:${row.hash}`).join(",");
      parts.push(`${id}#${doc.selectedVersion}#${rows}`);
    }
    return parts.join("\n");
  }

  documentFor(id: string): PromptStore | undefined {
    return this.docs.get(id);
  }

  bindSession(): void {
    if (this.sessionBound) return;
    this.sessionBound = true;
    window.ultra?.studio?.onSession?.((notice) => {
      runInAction(() => this.ingest(notice));
    });
  }

  focus(id: string): void {
    if (id !== this.agentId) {
      this.endSession();
      this.target = "";
      this.messages = [];
      this.agentId = id;
      const node = id ? graphStore.node(id) : undefined;
      if (node) {
        this.harnessId = node.agent;
        this.model = node.model;
      }
    }
    if (!this.loaded || !id) return;
    this.ensure(id);
  }

  setText(text: string): void {
    this.doc?.setText(text);
  }

  select(version: number): void {
    this.doc?.select(version);
    this.endSession();
  }

  restore(): void {
    const next = this.doc?.restore();
    if (next) this.endSession();
  }

  publish(): void {
    const id = this.agentId;
    const pin = this.doc?.publish();
    if (!id || !pin) return;
    graphStore.setNodePromptRef(id, pin);
    graphStore.bumpVersion();
    this.endSession();
  }

  /** Freeze `text` as this node's pinned version. Does not push graph history. */
  publishBody(nodeId: string, text: string): { version: number; hash: string } | null {
    const doc = this.ensure(nodeId);
    if (doc.selectedLabel !== "draft") doc.restore();
    doc.setText(text);
    if (doc.selectedLabel !== "draft") return null;
    return doc.publish();
  }

  setHarness(agent: string): void {
    if (!isHarness(agent) || agent === this.harnessId) return;
    this.harnessId = agent;
    this.endSession();
  }

  setModel(model: string): void {
    const next = model.trim();
    if (next === this.model) return;
    this.model = next;
    this.endSession();
  }

  backToAgent(): void {
    this.target = "";
    this.endSession();
  }

  editTarget(path: string): void {
    this.target = path;
    this.endSession();
  }

  async loadFromDisk(): Promise<void> {
    this.loaded = false;
    if (!window.ultra?.studio?.read) {
      this.loaded = true;
      if (this.agentId) this.ensure(this.agentId);
      return;
    }
    const result = await window.ultra.studio.read();
    runInAction(() => {
      if (!result || typeof result !== "object") {
        this.writable = true;
      } else if ("refused" in result && typeof (result as { refused: unknown }).refused === "string") {
        this.writable = false;
        this.lastError = (result as { refused: string }).refused;
      } else if ("file" in result && Value.Check(StudioFile, (result as { file: unknown }).file)) {
        this.install((result as { file: StudioFileT }).file);
        this.writable = true;
        this.lastError = "";
      } else {
        this.writable = false;
        this.lastError = "studio file does not match the contract";
      }
      this.loaded = true;
      if (this.agentId && !this.docs.has(this.agentId)) this.ensure(this.agentId);
    });
  }

  openFiles(): Promise<void> {
    return openProjectFiles(this);
  }

  closeFiles(): void {
    this.filesOpen = false;
  }

  selectListed(path: string): Promise<void> {
    return selectListedFile(this, path);
  }

  openPath(path: string): Promise<void> {
    return openProjectPath(this, path);
  }

  compile(): Promise<void> {
    return compileFinalForm(this);
  }

  closeWindow(): void {
    this.window = null;
  }

  addToAgent(path: string): void {
    addPathToAgent(this, path);
  }

  createFile(raw: string): Promise<void> {
    return createProjectFile(this, raw);
  }

  send(instruction: string): Promise<void> {
    return sendInstruction(this, instruction);
  }

  endSession(): void {
    if (!this.sessionOpen) return;
    this.sessionOpen = false;
    window.ultra?.studio?.session?.({ kind: "end" });
  }

  rememberRead(path: string, text: string): void {
    this.remember(path, { kind: "text", text, tokens: countTokens(text) });
  }

  /** Cache a project file without opening a window. */
  primeRead(path: string): Promise<string> {
    return readProjectFile(this, path);
  }

  cachedBody(path: string): ReadCache | undefined {
    return this.reads.get(path);
  }

  /** Replace the node's document with a frozen v1 and a draft v2. Returns the pin. */
  seedFrozen(nodeId: string, text: string): PromptRefT {
    const body = text === "" ? "\n" : text;
    const frozen = makeVersion(1, "frozen", body, 1);
    const draft = makeVersion(2, "draft", body, 2);
    const doc = new PromptStore([frozen, draft]);
    doc.select(2);
    this.docs.set(nodeId, doc);
    this.loaded = true;
    return { version: 1, hash: frozen.hash };
  }

  /** Restore a previously snapshotted Studio file after a failed chat plan. */
  restoreFile(file: StudioFileT): void {
    this.install(file);
    this.loaded = true;
    if (this.agentId && !this.docs.has(this.agentId)) this.ensure(this.agentId);
  }

  /** Drop project-scoped documents before/after a project or graph switch.
   *  Keeps the agent focus so StudioView can resolve the new node immediately. */
  resetForProject(): void {
    this.endSession();
    this.docs.clear();
    this.reads.clear();
    this.paths = [];
    this.panelPath = "";
    this.panelText = "";
    this.window = null;
    this.messages = [];
    this.filesOpen = false;
    this.loaded = false;
    this.writable = true;
    this.target = "";
    this.model = "";
    this.lastError = "";
  }

  resetForTest(): void {
    this.endSession();
    this.docs.clear();
    this.agentId = "";
    this.loaded = false;
    this.writable = true;
    this.target = "";
    this.harnessId = "zcode";
    this.model = "";
    this.messages = [];
    this.sessionOpen = false;
    this.filesOpen = false;
    this.paths = [];
    this.panelPath = "";
    this.panelText = "";
    this.window = null;
    this.reads.clear();
    this.lastError = "";
  }

  bodyFor(path: string): string {
    const cached = this.reads.get(path);
    if (!cached || cached.kind === "missing") return MISSING_FILE;
    if (cached.kind === "reason") return cached.reason;
    return cached.text;
  }

  private ensure(id: string): PromptStore {
    const existing = this.docs.get(id);
    if (existing) return existing;
    const node = graphStore.node(id);
    const text = node ? `# ${node.label}\n\n${node.purpose}\n` : "# Agent\n";
    const doc = new PromptStore([makeVersion(1, "draft", text)]);
    this.docs.set(id, doc);
    return doc;
  }

  private install(file: StudioFileT): void {
    this.docs.clear();
    for (const [id, agent] of Object.entries(file.agents)) {
      const doc = new PromptStore();
      doc.load(agent.versions, agent.selected);
      this.docs.set(id, doc);
    }
  }

  remember(path: string, entry: ReadCache): void {
    this.reads.set(path, entry);
  }

  private ingest(notice: unknown): void {
    if (!notice || typeof notice !== "object" || !("kind" in notice)) return;
    const kind = (notice as { kind: unknown }).kind;
    if (kind === "text") {
      const text = (notice as { text?: unknown }).text;
      if (typeof text === "string" && text.trim() !== "") this.messages.push({ role: "cli", text });
      return;
    }
    if (kind === "ended") {
      this.sessionOpen = false;
      return;
    }
    if (kind !== "file-changed") return;
    const path = (notice as { path?: unknown }).path;
    const text = (notice as { text?: unknown }).text;
    if (typeof path !== "string" || typeof text !== "string") return;
    const agentPath = graphStore.node(this.agentId)?.md ?? "";
    if (path === agentPath) this.doc?.setText(text);
    this.remember(path, { kind: "text", text, tokens: countTokens(text) });
    if (this.window?.path === path) this.window = { ...this.window, text };
    if (this.panelPath === path) this.panelText = text;
  }

  toFile(): StudioFileT {
    const onCanvas = new Set(graphStore.order);
    let ids = [...this.docs.keys()];
    if (ids.length > 80) ids = ids.filter((id) => onCanvas.has(id)).slice(0, 80);
    const agents: StudioFileT["agents"] = {};
    for (const id of ids) {
      if (!/^node-[a-z0-9-]+$/.test(id)) continue;
      const doc = this.docs.get(id);
      if (!doc || doc.versions.length === 0) continue;
      agents[id] = {
        versions: doc.versions.map((row) => ({ ...row })),
        selected: doc.selectedVersion || doc.versions[0]!.version,
      };
    }
    return { version: 1, agents };
  }
}

export const studioStore = new StudioStore();

export function flushStudioFile(): void {
  if (!studioStore.loaded || !studioStore.writable) return;
  window.ultra?.studio?.write?.(studioStore.toFile());
}

export function watchStudioFile(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;
  let primed = false;
  const flush = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!dirty || !studioStore.loaded || !studioStore.writable) return;
    dirty = false;
    window.ultra?.studio?.write?.(studioStore.toFile());
  };
  const disposer = autorun(() => {
    void studioStore.saveFingerprint;
    if (!studioStore.loaded) return;
    if (!primed) {
      primed = true;
      return;
    }
    dirty = true;
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, 200);
  });
  return () => {
    disposer();
    if (timer) clearTimeout(timer);
  };
}
