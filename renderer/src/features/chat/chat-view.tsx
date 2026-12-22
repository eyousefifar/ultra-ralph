import { useEffect, useRef, useState } from "react";
import { observer } from "mobx-react-lite";
import {
  ArrowUp,
  ChevronRight,
  Clock,
  Database,
  FileText,
  MessageSquare,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { Combobox } from "@/components/ui/combobox";
import { ModelCombobox } from "@/components/ui/model-combobox";
import { chatStore } from "@/stores/chat-store";
import { graphStore } from "@/stores/graph-store";
import { projectBasename, projectStore } from "@/stores/project-store";
import { runStore } from "@/stores/run-store";
import { studioStore } from "@/stores/studio-store";
import { memorySession } from "@/features/memory/session";
import { HARNESS_OPTIONS, harnessLabel } from "@/lib/harnesses";
import { cn } from "@/lib/utils";
import type { TabId } from "@/components/shell/tab-ids";
import type { ChatCard } from "@/stores/chat-apply";

const SUGGESTIONS = [
  "Make a workflow that researches a topic, drafts a post, checks cites, and publishes.",
  "Build a workflow: Researcher, Outline, Draft, Checker.",
  "Rewrite Checker so it rejects bare urls.",
  "Add a cite doc to Publish.",
];

const HARNESS_CHOICES = HARNESS_OPTIONS.map((option) => ({
  value: option.id,
  label: option.label,
  description: option.blurb,
  hint: option.tag,
}));

const PHASE_LABEL: Record<string, string> = {
  idle: "Idle",
  review: "Review",
  running: "Running",
  "checker-failed": "Checker failed",
  cancelled: "Cancelled",
  finished: "Finished",
};

function threadTitle(messages: { role: string; text: string }[]): string {
  const first = messages.find((message) => message.role === "user");
  if (!first) return "New chat";
  const text = first.text.replace(/\s+/g, " ").trim();
  return text.length <= 42 ? text : `${text.slice(0, 41)}…`;
}

export const ChatView = observer(function ChatView({ onNavigate }: { onNavigate: (tab: TabId) => void }) {
  const [filter, setFilter] = useState("");
  const [draft, setDraft] = useState("");
  const [menu, setMenu] = useState(false);
  const menuHostRef = useRef<HTMLDivElement>(null);
  const thread = chatStore.active;
  const count = graphStore.order.length;
  const agents = count === 1 ? "1 agent" : `${count} agents`;
  const memory = memorySession.connected ? "memory connected" : "memory not connected";
  const graphName = projectStore.graphFile
    ? projectStore.graphLabel
    : projectStore.path
      ? projectBasename(projectStore.path)
      : "No project open";

  useEffect(() => {
    void chatStore.load();
  }, [projectStore.path, projectStore.graphFile]);

  useEffect(() => {
    if (!menu) return;
    const onDoc = (event: MouseEvent): void => {
      if (menuHostRef.current?.contains(event.target as Node)) return;
      setMenu(false);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setMenu(false);
    };
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const openCard = (card: ChatCard): void => {
    if (card.path) {
      void studioStore.openPath(card.path);
      onNavigate("studio");
      return;
    }
    if (card.nodeId) graphStore.select([card.nodeId], []);
    onNavigate("graph");
  };

  const send = (text: string): void => {
    chatStore.send(text);
    setDraft("");
    setMenu(false);
  };

  const shown = chatStore.threads.filter((item) =>
    threadTitle(item.messages).toLowerCase().includes(filter.trim().toLowerCase()),
  );

  return (
    <div className="flex h-full min-h-0 bg-background">
      <aside className="flex w-[252px] shrink-0 flex-col gap-3 border-r border-border bg-card p-3.5" aria-label="Chats">
        <div className="flex items-center gap-2.5 px-0.5 pt-0.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-accent-soft text-accent-ink">
            <MessageSquare aria-hidden className="size-4" />
          </span>
          <div className="min-w-0">
            <p className="text-[12.5px] font-semibold tracking-[-0.01em] text-foreground">Chats</p>
            <p className="truncate text-[11px] text-muted-foreground">{graphName}</p>
          </div>
        </div>
        <button
          type="button"
          className="flex h-9 items-center justify-center gap-1.5 rounded-[10px] bg-primary px-3 text-[12.5px] font-semibold text-primary-foreground shadow-xs transition-colors hover:bg-primary/90"
          data-testid="chat-new"
          onClick={() => chatStore.newChat()}
        >
          <Plus aria-hidden className="size-4" />
          New chat
        </button>
        <div className="relative">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <input
            data-testid="chat-filter"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter chats"
            aria-label="Filter chats"
            className="h-8 w-full rounded-[8px] border border-border-strong bg-background pr-2.5 pl-8 text-[12.5px] text-foreground outline-none transition-[border-color,box-shadow] placeholder:text-text-3 focus:border-ring focus:ring-2 focus:ring-ring/20"
          />
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-auto px-0.5">
          {shown.length === 0 ? (
            <p className="px-2 py-3 text-[12px] text-muted-foreground">No chats match that filter.</p>
          ) : null}
          {shown.map((item) => {
            const active = item.id === chatStore.activeId;
            return (
              <div key={item.id} className="group flex items-stretch gap-0.5">
                <button
                  type="button"
                  className={cn(
                    "flex min-w-0 flex-1 items-center gap-2 rounded-[9px] px-2.5 py-2 text-left text-[12.5px] transition-colors",
                    active
                      ? "bg-accent-soft font-medium text-foreground"
                      : "text-muted-foreground hover:bg-surface-hover hover:text-foreground",
                  )}
                  onClick={() => chatStore.openThread(item.id)}
                >
                  <MessageSquare
                    aria-hidden
                    className={cn("size-3.5 shrink-0", active ? "text-accent-ink" : "text-text-3")}
                  />
                  <span className="min-w-0 flex-1 truncate">{threadTitle(item.messages)}</span>
                </button>
                <button
                  type="button"
                  aria-label="Delete chat"
                  className="flex w-7 shrink-0 items-center justify-center rounded-[8px] text-muted-foreground opacity-0 transition-all hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100"
                  onClick={() => chatStore.deleteThread(item.id)}
                >
                  <Trash2 aria-hidden className="size-3.5" />
                </button>
              </div>
            );
          })}
        </div>
        <p className="border-t border-border px-0.5 pt-3 text-[11px] leading-relaxed text-muted-foreground">
          Deleting a chat keeps the graph.
        </p>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div
          data-testid="chat-map"
          aria-label="What this agent sees"
          className="flex flex-wrap items-center justify-center gap-1.5 border-b border-border bg-card/50 px-5 py-2 text-[11.5px] text-muted-foreground"
        >
          <button
            type="button"
            className="inline-flex h-6 items-center gap-1.5 rounded-full border border-border bg-card px-2.5 font-medium text-foreground transition-colors hover:border-border-strong hover:bg-surface-hover"
            onClick={() => onNavigate("graph")}
          >
            <FileText aria-hidden className="size-3 text-muted-foreground" />
            {projectStore.graphFile ? projectStore.graphLabel : "Graph"}
          </button>
          <button
            type="button"
            className="inline-flex h-6 items-center gap-1.5 rounded-full border border-border bg-card px-2.5 font-medium text-foreground transition-colors hover:border-border-strong hover:bg-surface-hover"
            onClick={() => onNavigate("graph")}
          >
            {agents}
          </button>
          <span className="inline-flex h-6 items-center gap-1.5 rounded-full border border-border bg-card px-2.5">
            <span
              aria-hidden
              className={cn("size-1.5 rounded-full", memorySession.connected ? "bg-status-green" : "bg-text-3")}
            />
            {memory}
          </span>
          <button
            type="button"
            className="inline-flex h-6 items-center gap-1.5 rounded-full border border-border bg-card px-2.5 font-medium text-foreground transition-colors hover:border-border-strong hover:bg-surface-hover"
            onClick={() => onNavigate("timeline")}
          >
            <Clock aria-hidden className="size-3 text-muted-foreground" />
            last run {PHASE_LABEL[runStore.phase] ?? runStore.phase}
          </button>
        </div>
        <div
          className={`min-h-0 flex-1 overflow-auto ${thread.messages.length === 0 ? "flex items-center justify-center" : ""}`}
        >
          <div className="mx-auto w-[min(760px,calc(100%-48px))] py-8">
            {thread.messages.length === 0 && (
              <div className="rounded-2xl border border-border bg-card p-7 shadow-card sm:p-8">
                <div className="flex size-11 items-center justify-center rounded-xl bg-accent-soft text-accent-ink">
                  <Sparkles aria-hidden className="size-5" />
                </div>
                <h2 className="mt-5 text-[26px] leading-tight font-semibold tracking-[-0.025em] text-foreground">
                  Build this graph by talking.
                </h2>
                <p className="mt-2.5 max-w-[52ch] text-[14px] leading-relaxed text-muted-foreground">
                  This agent can read and change the open graph, the agent files, the last run, and memory.
                </p>
                <div className="mt-6 grid gap-2.5 sm:grid-cols-2">
                  {SUGGESTIONS.map((sentence) => (
                    <button
                      key={sentence}
                      type="button"
                      data-testid="chat-suggestion"
                      className="group flex items-start gap-2.5 rounded-xl border border-border bg-background/60 p-3.5 text-left text-[12.5px] leading-relaxed text-foreground transition-all duration-150 hover:-translate-y-px hover:border-accent-ink/40 hover:bg-card hover:shadow-card"
                      onClick={() => send(sentence)}
                    >
                      <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent-ink">
                        <Sparkles aria-hidden className="size-3" />
                      </span>
                      <span className="min-w-0 flex-1">{sentence}</span>
                      <ChevronRight
                        aria-hidden
                        className="mt-0.5 size-3.5 shrink-0 text-text-3 opacity-0 transition-opacity group-hover:opacity-100"
                      />
                    </button>
                  ))}
                </div>
              </div>
            )}
            {thread.messages.map((message, index) =>
              message.role === "user" ? (
                <div key={index} className="my-4 flex justify-end">
                  <p className="max-w-[78%] rounded-2xl rounded-br-md bg-primary px-3.5 py-2.5 text-[13.5px] leading-relaxed text-primary-foreground shadow-xs">
                    {message.text}
                  </p>
                </div>
              ) : (
                <div key={index} className="my-5 flex items-start gap-3">
                  <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-ink">
                    <Sparkles aria-hidden className="size-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[11.5px] font-semibold text-muted-foreground">
                      {harnessLabel(message.harness ?? chatStore.harness)}
                    </p>
                    {message.pending ? (
                      <p className="mt-1 flex items-center gap-2 text-[13.5px] text-muted-foreground">
                        <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-accent-ink" />
                        {chatStore.status}
                      </p>
                    ) : (
                      <p className="mt-1 max-w-[62ch] text-[13.5px] leading-relaxed text-foreground">{message.text}</p>
                    )}
                    {message.cards?.map((card) => (
                      <article
                        key={card.title + card.meta}
                        data-testid="chat-card"
                        className="mt-3 rounded-xl border border-border bg-card p-3.5 shadow-card transition-shadow hover:shadow-float"
                      >
                        <button
                          type="button"
                          className="flex w-full items-start gap-3 text-left"
                          onClick={() => openCard(card)}
                        >
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-ink">
                            {card.path ? (
                              <FileText aria-hidden className="size-4" />
                            ) : (
                              <MessageSquare aria-hidden className="size-4" />
                            )}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-[13px] font-semibold text-foreground">{card.title}</span>
                            <span className="mt-0.5 block text-[11.5px] text-muted-foreground">{card.meta}</span>
                            <span className="mt-1.5 block text-[12.5px] leading-relaxed text-foreground/85">
                              {card.body}
                            </span>
                          </span>
                          <ChevronRight aria-hidden className="mt-1 size-4 shrink-0 text-text-3" />
                        </button>
                        {card.front && (
                          <details className="mt-2.5 border-t border-border pt-2">
                            <summary className="cursor-pointer text-[11.5px] font-medium text-muted-foreground hover:text-foreground">
                              Procedure
                            </summary>
                            <pre className="mt-2 overflow-auto rounded-lg bg-code p-2.5 font-mono text-[11.5px] leading-relaxed text-foreground">
                              {card.front}
                            </pre>
                          </details>
                        )}
                      </article>
                    ))}
                    {message.follows && message.follows.length > 0 && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        {message.follows.map((follow) => (
                          <button
                            key={follow}
                            type="button"
                            data-testid="chat-follow"
                            className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-left text-[12px] font-medium text-foreground transition-colors hover:border-accent-ink/40 hover:bg-accent-soft hover:text-accent-ink"
                            onClick={() => send(follow)}
                          >
                            {follow}
                            <ChevronRight aria-hidden className="size-3" />
                          </button>
                        ))}
                      </div>
                    )}
                    {chatStore.canUndo(message) && (
                      <button
                        type="button"
                        data-testid="chat-undo"
                        className="mt-3 inline-flex items-center gap-1.5 rounded-[8px] border border-border px-2.5 py-1 text-[11.5px] font-medium text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
                        onClick={() => void chatStore.undo(message)}
                      >
                        <RotateCcw aria-hidden className="size-3" />
                        Undo
                      </button>
                    )}
                  </div>
                </div>
              ),
            )}
          </div>
        </div>
        <form
          className="mx-auto w-[min(760px,calc(100%-48px))] pb-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (chatStore.pending) chatStore.stop();
            else send(draft);
          }}
        >
          <div className="rounded-2xl border border-border-strong bg-card p-2.5 shadow-card transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/15">
            {chatStore.pins.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1.5 px-1 pt-1">
                {chatStore.pins.map((pin) => (
                  <button
                    key={pin.label}
                    type="button"
                    className="inline-flex items-center gap-1 rounded-full border border-accent-ink/25 bg-accent-soft px-2.5 py-0.5 text-[11.5px] font-medium text-accent-ink"
                    onClick={() => chatStore.removePin(pin.label)}
                  >
                    {pin.label}
                    <X aria-hidden className="size-3" />
                  </button>
                ))}
              </div>
            )}
            <textarea
              data-testid="chat-input"
              value={draft}
              rows={2}
              placeholder="Describe a flow, or ask about this graph"
              className="min-h-[48px] w-full resize-none bg-transparent px-1.5 pt-1.5 text-[13.5px] leading-relaxed text-foreground outline-none placeholder:text-text-3"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  if (!chatStore.pending) send(draft);
                }
              }}
            />
            <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-border/70 pt-2.5">
              <div ref={menuHostRef} className="relative">
                <button
                  type="button"
                  className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-transparent px-2 text-[12px] font-medium text-muted-foreground transition-colors hover:border-border hover:bg-surface-hover hover:text-foreground"
                  aria-expanded={menu}
                  onClick={() => setMenu((open) => !open)}
                >
                  <Plus aria-hidden className="size-3.5" />
                  Add context
                </button>
                {menu && (
                  <div
                    role="menu"
                    className="absolute bottom-full left-0 z-30 mb-2 flex w-[236px] flex-col gap-0.5 rounded-[12px] border border-border-strong bg-popover p-1.5 text-popover-foreground shadow-pop"
                  >
                    <p className="px-2 pt-1 pb-1.5 text-[10.5px] font-semibold text-muted-foreground">Add context</p>
                    {graphStore.order.length === 0 ? (
                      <p className="px-2 py-1.5 text-[11.5px] text-muted-foreground">No agents on the canvas yet.</p>
                    ) : (
                      graphStore.order.map((id) => {
                        const node = graphStore.node(id);
                        if (!node) return null;
                        return (
                          <button
                            key={id}
                            type="button"
                            role="menuitem"
                            className="flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[12.5px] text-foreground transition-colors hover:bg-surface-hover"
                            onClick={() => {
                              chatStore.addPin({
                                label: node.label,
                                text: `Looking at ${node.label}.`,
                              });
                              setMenu(false);
                            }}
                          >
                            <FileText aria-hidden className="size-3.5 text-muted-foreground" />
                            {node.label}
                          </button>
                        );
                      })
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      className="flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[12.5px] text-foreground transition-colors hover:bg-surface-hover"
                      onClick={() => {
                        chatStore.addPin({
                          label: "Last run",
                          text: `Last run is ${runStore.phase}.`,
                        });
                        setMenu(false);
                      }}
                    >
                      <Clock aria-hidden className="size-3.5 text-muted-foreground" />
                      Last run
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[12.5px] text-foreground transition-colors hover:bg-surface-hover"
                      onClick={() => {
                        chatStore.addPin({ label: "Memory", text: memory });
                        setMenu(false);
                      }}
                    >
                      <Database aria-hidden className="size-3.5 text-muted-foreground" />
                      Memory
                    </button>
                  </div>
                )}
              </div>
              <span aria-hidden className="h-4 w-px bg-border" />
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-muted-foreground">Harness</span>
                <Combobox
                  data-testid="chat-harness"
                  aria-label="Harness"
                  value={chatStore.harness}
                  onChange={(value) => chatStore.setHarness(value)}
                  options={HARNESS_CHOICES}
                  className="w-[126px]"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-muted-foreground">Model</span>
                <ModelCombobox
                  agent={chatStore.harness}
                  value={chatStore.model}
                  onChange={(value) => chatStore.setModel(value)}
                  data-testid="chat-model"
                  aria-label="Model"
                  className="w-[168px]"
                />
              </div>
              <button
                type="submit"
                data-testid="chat-send"
                aria-label={chatStore.pending ? "Stop" : "Send"}
                className={cn(
                  "ml-auto inline-flex h-8 items-center gap-1.5 rounded-[9px] px-3.5 text-[12.5px] font-semibold shadow-xs transition-colors",
                  chatStore.pending
                    ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                    : "bg-primary text-primary-foreground hover:bg-primary/90",
                )}
              >
                {chatStore.pending ? (
                  <Square aria-hidden className="size-3 fill-current" />
                ) : (
                  <ArrowUp aria-hidden className="size-3.5" />
                )}
                {chatStore.pending ? "Stop" : "Send"}
              </button>
            </div>
          </div>
          <p className="mt-2 px-1 text-[11.5px] text-muted-foreground">
            Changes land on this graph. Undo puts the canvas back.
          </p>
        </form>
      </div>
    </div>
  );
});
