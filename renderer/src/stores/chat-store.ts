import { makeAutoObservable, runInAction } from "mobx";
import { Value } from "@sinclair/typebox/value";
import { ChatFile, ChatNotice, type ChatCardT, type ChatFileT, type ChatNoticeT } from "@shared/contracts/chat";
import type { StudioFileT } from "@shared/contracts/studio";
import { chatStatus, isRunRequest, parseChatPlan } from "@shared/chat/plan";
import type { AgentKind } from "./graph-model";
import { isAgentKind } from "./graph-model";
import { graphStore } from "./graph-store";
import { projectStore } from "./project-store";
import { runStore } from "./run-store";
import { memorySession } from "@/features/memory/session";
import { studioStore } from "./studio-store";
import { commitChatPlan, type ChatCard } from "./chat-apply";

const RUN_REPLY = "Run stays on the title bar. I can change the graph first.";

export interface ChatUndoFile {
  path: string;
  previous: string | null;
}

export interface ChatMessage {
  role: "user" | "assistant";
  text: string;
  harness?: AgentKind;
  cards?: ChatCard[];
  follows?: string[];
  undoDepth?: number;
  undoFiles?: ChatUndoFile[];
  undoStudio?: StudioFileT;
  pending?: boolean;
}

export interface ChatThread {
  id: string;
  messages: ChatMessage[];
}

export interface ChatPin {
  label: string;
  text: string;
}

function emptyThread(): ChatThread {
  return { id: "c-new", messages: [] };
}

function toCard(card: ChatCard): ChatCardT {
  return {
    title: card.title.slice(0, 200),
    meta: card.meta.slice(0, 240),
    body: card.body.slice(0, 2_000),
    ...(card.nodeId ? { nodeId: card.nodeId } : {}),
    ...(card.path ? { path: card.path } : {}),
    ...(card.front ? { front: card.front.slice(0, 4_000) } : {}),
  };
}

export class ChatStore {
  threads: ChatThread[] = [emptyThread()];
  activeId = "c-new";
  harness: AgentKind = "grok";
  model = "";
  pins: ChatPin[] = [];
  pending = false;
  status = "";
  loadedFor: string | null = null;
  private bound = false;
  private turn = 0;
  private activeTurn = 0;
  private loadToken = 0;

  constructor() {
    makeAutoObservable<this, "bound" | "activeTurn" | "loadToken">(this, {
      bound: false,
      activeTurn: false,
      loadToken: false,
    });
  }

  get active(): ChatThread {
    return this.threads.find((thread) => thread.id === this.activeId) ?? this.threads[0]!;
  }

  bind(): void {
    if (this.bound) return;
    this.bound = true;
    window.ultra?.chat?.onTurn?.((notice) => {
      if (!Value.Check(ChatNotice, notice)) return;
      void this.onNotice(notice);
    });
  }

  resetForProject(): void {
    if (this.pending) window.ultra?.chat?.turn?.({ kind: "stop" });
    this.turn += 1;
    this.activeTurn = 0;
    this.loadToken += 1;
    this.threads = [emptyThread()];
    this.activeId = "c-new";
    this.pins = [];
    this.pending = false;
    this.status = "";
    this.loadedFor = null;
  }

  async load(): Promise<void> {
    const key = `${projectStore.path ?? ""}\u0000${projectStore.graphFile ?? ""}`;
    if (this.loadedFor === key) return;
    this.loadedFor = key;
    const token = ++this.loadToken;
    const file = await window.ultra?.chat?.read?.();
    const current = `${projectStore.path ?? ""}\u0000${projectStore.graphFile ?? ""}`;
    if (token !== this.loadToken || key !== current) return;
    runInAction(() => {
      if (Value.Check(ChatFile, file)) this.install(file);
      else {
        this.threads = [emptyThread()];
        this.activeId = "c-new";
      }
    });
  }

  setHarness(agent: string): void {
    if (!isAgentKind(agent) || agent === this.harness) return;
    this.harness = agent;
    this.model = "";
  }

  setModel(model: string): void {
    this.model = model.slice(0, 128);
  }

  addPin(pin: ChatPin): void {
    if (this.pins.length >= 8) return;
    if (this.pins.some((item) => item.label === pin.label)) return;
    this.pins.push(pin);
  }

  removePin(label: string): void {
    this.pins = this.pins.filter((pin) => pin.label !== label);
  }

  newChat(): void {
    const id = `c-${Date.now().toString(36)}`;
    this.threads.unshift({ id, messages: [] });
    this.activeId = id;
    this.pins = [];
    this.persist();
  }

  openThread(id: string): void {
    if (!this.threads.some((thread) => thread.id === id)) return;
    this.activeId = id;
    this.persist();
  }

  deleteThread(id: string): void {
    this.threads = this.threads.filter((thread) => thread.id !== id);
    if (this.threads.length === 0) this.threads.push(emptyThread());
    if (!this.threads.some((thread) => thread.id === this.activeId)) this.activeId = this.threads[0]!.id;
    this.persist();
  }

  send(raw: string): void {
    const text = raw.trim();
    if (!text || this.pending) return;
    const thread = this.active;
    const pins = this.pins.slice();
    this.pins = [];
    thread.messages.push({ role: "user", text });
    if (isRunRequest(text)) {
      thread.messages.push({
        role: "assistant",
        text: RUN_REPLY,
        harness: this.harness,
        follows: [],
      });
      this.persist();
      return;
    }
    const token = ++this.turn;
    this.activeTurn = token;
    this.pending = true;
    this.status = chatStatus(text);
    thread.messages.push({
      role: "assistant",
      text: "",
      harness: this.harness,
      pending: true,
    });
    const snapshot = this.snapshot();
    window.ultra?.chat?.turn?.({
      kind: "start",
      agent: this.harness,
      ...(this.model !== "" ? { model: this.model } : {}),
      text,
      snapshot,
      pins: pins.map((pin) => ({ label: pin.label, text: pin.text })),
    });
    this.persist();
  }

  stop(): void {
    if (!this.pending) return;
    this.turn += 1;
    this.activeTurn = 0;
    this.pending = false;
    this.status = "";
    const last = this.active.messages.at(-1);
    if (last?.pending) this.active.messages.pop();
    window.ultra?.chat?.turn?.({ kind: "stop" });
  }

  canUndo(message: ChatMessage): boolean {
    return message.undoDepth !== undefined && graphStore.past.length === message.undoDepth;
  }

  async undo(message: ChatMessage): Promise<void> {
    if (!this.canUndo(message) || !message.undoFiles) return;
    const files = message.undoFiles;
    runInAction(() => {
      graphStore.undo();
      if (message.undoStudio !== undefined) studioStore.restoreFile(message.undoStudio);
    });
    message.undoDepth = undefined;
    message.undoStudio = undefined;
    for (const file of files) {
      if (file.previous === null) await window.ultra?.project?.delete?.({ path: file.path });
      else
        await window.ultra?.project?.write?.({
          path: file.path,
          text: file.previous,
        });
    }
    this.persist();
  }

  private snapshot() {
    const agents = graphStore.order.flatMap((id) => {
      const node = graphStore.node(id);
      if (!node) return [];
      return [
        {
          id: node.id,
          label: node.label,
          agent: node.agent,
          model: node.model,
          md: node.md,
          purpose: node.purpose,
        },
      ];
    });
    return {
      graph: projectStore.graphLabel.slice(0, 80),
      agents,
      edges: [...graphStore.edges.values()].map((edge) => ({
        source: edge.source,
        target: edge.target,
      })),
      order: [...graphStore.order],
      memory: (memorySession.connected ? "connected" : "not connected").slice(0, 500),
      run: runStore.phase.slice(0, 80),
    };
  }

  private async onNotice(notice: ChatNoticeT): Promise<void> {
    if (!this.pending || this.activeTurn === 0) return;
    const turn = this.activeTurn;
    if (notice.kind === "ended") return;
    if (notice.kind === "error") {
      if (this.activeTurn !== turn) return;
      this.complete(notice.text === "stopped" ? "" : notice.text, true);
      return;
    }
    await this.applyResult(notice.text, turn);
  }

  private async applyResult(raw: string, turn: number): Promise<void> {
    const plan = parseChatPlan(raw);
    if (!plan) {
      if (this.activeTurn !== turn) return;
      this.complete(raw.trim().slice(0, 2_000) || "I could not read a plan from that reply. Nothing was written.");
      return;
    }
    if (!this.pending || this.activeTurn !== turn) return;
    const studioBefore = studioStore.toFile();
    const applied = runInAction(() =>
      commitChatPlan(graphStore, plan, {
        harness: this.harness,
        pin: (id, body) => studioStore.publishBody(id, body),
      }),
    );
    const done: { path: string; previous: string | null }[] = [];
    for (const write of applied.writes) {
      const prior = await window.ultra?.project?.read?.({ path: write.path });
      const previous = prior && "text" in prior ? prior.text : null;
      const wrote = await window.ultra?.project?.write?.({
        path: write.path,
        text: write.text,
      });
      if (this.activeTurn !== turn || !this.pending || !wrote || !("ok" in wrote)) {
        if (wrote && "ok" in wrote) {
          if (previous === null) await window.ultra?.project?.delete?.({ path: write.path });
          else
            await window.ultra?.project?.write?.({
              path: write.path,
              text: previous,
            });
        }
        for (const file of done) {
          if (file.previous === null) await window.ultra?.project?.delete?.({ path: file.path });
          else
            await window.ultra?.project?.write?.({
              path: file.path,
              text: file.previous,
            });
        }
        if (applied.changed)
          runInAction(() => {
            graphStore.undo();
            studioStore.restoreFile(studioBefore);
          });
        if (this.activeTurn !== turn) return;
        const stopped = !this.pending;
        this.complete(stopped ? "" : wrote && "reason" in wrote ? wrote.reason : "The file was not written.", stopped);
        return;
      }
      done.push({ path: write.path, previous });
    }
    if (this.activeTurn !== turn) return;
    runInAction(() => {
      const last = this.active.messages.at(-1);
      if (!last?.pending) return;
      last.pending = false;
      last.text = applied.prose;
      last.cards = applied.cards;
      last.follows = applied.follows;
      if (applied.changed) {
        last.undoDepth = graphStore.past.length;
        last.undoFiles = done;
        last.undoStudio = studioBefore;
      }
      this.activeTurn = 0;
      this.pending = false;
      this.status = "";
      this.persist();
    });
  }

  private complete(text: string, dropEmpty = false): void {
    runInAction(() => {
      const last = this.active.messages.at(-1);
      if (last?.pending) {
        if (dropEmpty && text === "") this.active.messages.pop();
        else {
          last.pending = false;
          last.text = text;
        }
      } else if (text) {
        this.active.messages.push({
          role: "assistant",
          text,
          harness: this.harness,
        });
      }
      this.pending = false;
      this.status = "";
      this.persist();
    });
  }

  private install(file: ChatFileT): void {
    this.threads = file.threads.map((thread) => ({
      id: thread.id,
      messages: thread.messages.map((message) => ({ ...message })),
    }));
    if (this.threads.length === 0) this.threads = [emptyThread()];
    this.activeId = this.threads.some((thread) => thread.id === file.active) ? file.active : this.threads[0]!.id;
  }

  private persist(): void {
    const threads = this.threads.slice(0, 40).map((thread) => ({
      id: thread.id,
      messages: thread.messages
        .filter((message) => !message.pending)
        .slice(-80)
        .map((message) => ({
          role: message.role,
          text: message.text.slice(0, 8_000),
          ...(message.harness ? { harness: message.harness } : {}),
          ...(message.cards && message.cards.length > 0 ? { cards: message.cards.slice(0, 12).map(toCard) } : {}),
          ...(message.follows && message.follows.length > 0 ? { follows: message.follows.slice(0, 3) } : {}),
          ...(message.undoDepth !== undefined ? { undoDepth: message.undoDepth } : {}),
          ...(message.undoFiles && message.undoFiles.length > 0 ? { undoFiles: message.undoFiles.slice(0, 16) } : {}),
        })),
    }));
    let file: ChatFileT = { version: 1, active: this.activeId, threads };
    while (JSON.stringify(file).length > 180_000 && file.threads.length > 1) file.threads.shift();
    if (Value.Check(ChatFile, file)) window.ultra?.chat?.write?.(file);
  }
}

export const chatStore = new ChatStore();
