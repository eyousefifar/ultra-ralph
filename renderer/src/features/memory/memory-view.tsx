import { useEffect, useState } from "react";
import { observer } from "mobx-react-lite";
import { Database, Plug, Search } from "lucide-react";
import type { FactRowT, UnitRowT } from "@shared/contracts/memory";
import { graphNote } from "@shared/memory/layout";
import { providerNote, visibleProvider, type ProviderKind } from "@shared/memory/providers";
import { countLabel } from "@shared/memory/search";
import { Combobox } from "@/components/ui/combobox";
import { MemCanvas } from "./mem-canvas";
import { memorySession } from "./session";
import { VirtualList } from "./virtual-list";

const CLI_OPTIONS = [
  { value: "droid", label: "Factory Droid", description: "droid CLI" },
  { value: "grok", label: "Grok", description: "grok CLI" },
];

const FIELD_CLASS = "flex flex-col gap-1.5 text-[12px] font-medium text-muted-foreground";

export const MemoryView = observer(function MemoryView() {
  const session = memorySession;
  return (
    <div data-testid="view-memory" className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border bg-card px-4">
        <span className="flex size-7 items-center justify-center rounded-lg bg-accent-soft text-accent-ink">
          <Database aria-hidden className="size-3.5" />
        </span>
        <strong className="text-[13.5px] font-semibold tracking-[-0.01em]">Memory</strong>
        <span data-testid="memory-status" className="truncate text-[12px] text-muted-foreground">
          {session.statusLine()}
        </span>
        <span className="flex-1" />
        {session.connected ? (
          <button
            type="button"
            data-testid="memory-disconnect"
            className="inline-flex h-8 items-center rounded-[8px] border border-border bg-card px-2.5 text-[12px] font-medium text-muted-foreground transition-colors hover:border-border-strong hover:bg-surface-hover hover:text-foreground"
            onClick={() => void session.disconnect()}
          >
            Disconnect
          </button>
        ) : null}
      </header>
      {session.connected ? <MemoryLive /> : <MemorySetup />}
    </div>
  );
});

const MemorySetup = observer(function MemorySetup() {
  const session = memorySession;
  return (
    <div className="memory-setup">
      <div className="flex max-w-[68ch] flex-col gap-1.5">
        <h2 className="text-[20px] leading-tight font-semibold tracking-[-0.02em] text-foreground">
          Give your graph long-term memory.
        </h2>
        <p>
          Memory is part of this app. It needs an embedding model and a language model. Each one can be local or remote.
          The language model can also be a CLI. Connect both, and the facts, the memories, and the links between them
          are here.
        </p>
      </div>
      <div className="memory-providers">
        <ProviderCard kind="embed" title="Embeddings" />
        <ProviderCard kind="llm" title="Language model" />
      </div>
      <div className="flex items-center gap-3">
        <button
          type="button"
          data-testid="memory-connect"
          className="inline-flex h-9 items-center gap-1.5 rounded-[9px] bg-primary px-4 text-[12.5px] font-semibold text-primary-foreground shadow-xs transition-colors hover:bg-primary/90 disabled:opacity-45"
          disabled={session.probing}
          onClick={() => void session.connect()}
        >
          <Plug aria-hidden className="size-3.5" />
          Connect
        </button>
        {session.error ? (
          <span data-testid="memory-error" className="text-[12px] text-status-red">
            {session.error}
          </span>
        ) : null}
      </div>
    </div>
  );
});

const ProviderCard = observer(function ProviderCard({ kind, title }: { kind: ProviderKind; title: string }) {
  const box = kind === "embed" ? memorySession.embed : memorySession.llm;
  const visible = visibleProvider(box);
  const label = kind === "embed" ? "Embedding location" : "Language model location";
  return (
    <section className="card">
      <h3>{title}</h3>
      <div className="seg" role="group" aria-label={label}>
        <button
          type="button"
          data-testid={`${kind}-local`}
          aria-pressed={box.where === "local"}
          onClick={() => memorySession.setWhere(kind, "local")}
        >
          Local
        </button>
        <button
          type="button"
          data-testid={`${kind}-remote`}
          aria-pressed={box.where === "remote"}
          onClick={() => memorySession.setWhere(kind, "remote")}
        >
          Remote
        </button>
        {kind === "llm" ? (
          <button
            type="button"
            data-testid="llm-cli-mode"
            aria-pressed={box.where === "cli"}
            onClick={() => memorySession.setWhere("llm", "cli")}
          >
            CLI
          </button>
        ) : null}
      </div>
      {box.where === "cli" && kind === "llm" ? (
        <div className={FIELD_CLASS}>
          <span>CLI</span>
          <Combobox
            data-testid="llm-cli"
            aria-label="CLI"
            value={visible.endpoint === "grok" ? "grok" : "droid"}
            onChange={(endpoint) => {
              memorySession.setField("llm", "endpoint", endpoint);
              const model = memorySession.llm.cliModel ?? "";
              if (endpoint === "grok" && model === "glm-5.3-flash") memorySession.setField("llm", "model", "");
              if (endpoint === "droid" && model.trim() === "") memorySession.setField("llm", "model", "glm-5.3-flash");
            }}
            options={CLI_OPTIONS}
            className="w-full"
          />
        </div>
      ) : (
        <label>
          Endpoint
          <input
            data-testid={`${kind}-endpoint`}
            value={visible.endpoint}
            spellCheck={false}
            onChange={(event) => memorySession.setField(kind, "endpoint", event.target.value)}
          />
        </label>
      )}
      <label>
        Model
        <input
          data-testid={`${kind}-model`}
          value={visible.model}
          spellCheck={false}
          onChange={(event) => memorySession.setField(kind, "model", event.target.value)}
        />
      </label>
      <p className="meta" data-testid={`${kind}-note`}>
        {providerNote(kind, box.where)}
      </p>
    </section>
  );
});

const MemoryLive = observer(function MemoryLive() {
  const session = memorySession;
  const factQ = session.factQ;
  const memoryQ = session.memoryQ;
  const focusId = session.focusId;
  useEffect(() => {
    if (factQ === "") {
      void session.loadFacts(0, 64);
      return;
    }
    const timer = setTimeout(() => void session.loadFacts(0, 64), 150);
    return () => clearTimeout(timer);
  }, [session, factQ]);
  useEffect(() => {
    if (memoryQ === "") {
      void session.loadMemories(0, 64);
      return;
    }
    const timer = setTimeout(() => void session.loadMemories(0, 64), 150);
    return () => clearTimeout(timer);
  }, [session, memoryQ]);
  useEffect(() => {
    void session.loadNeighborhood();
  }, [session, focusId]);

  const graph = session.graph;
  const shown = graph?.nodes.length ?? 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <MemoryAsk />
      <div className="memory-live">
        <section className="mem-col">
          <header className="mem-col-head">
            <h3>Facts</h3>
            <span className="meta" data-testid="fact-count">
              {session.factsReady ? countLabel(session.factMatched, session.factTotal) : ""}
            </span>
          </header>
          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <input
              data-testid="fact-search"
              aria-label="Search facts"
              placeholder="Search facts"
              spellCheck={false}
              value={factQ}
              className="w-full pl-8"
              onChange={(event) => session.setFactQuery(event.target.value)}
            />
          </div>
          <VirtualList
            count={session.factsReady ? session.factMatched : 0}
            getRow={(index) => session.factRows.get(index)}
            scrollKey={factQ}
            testId="fact-scroll"
            empty={session.factsReady ? "Nothing matches." : ""}
            revealIndex={focusId ? session.factIndex(focusId) : -1}
            onRange={(start, end) => void session.loadFacts(start, end - start + 1)}
            renderRow={(row: FactRowT) => (
              <button
                type="button"
                data-testid={`fact-row-${row.id}`}
                className={`mem-item${row.state === "closed" ? " closed" : ""}${row.unitId === focusId ? " on" : ""}`}
                onClick={() => session.focus(row.unitId)}
              >
                <strong>
                  {row.subject} {row.predicate} {row.object}
                </strong>
                <span className="meta">
                  {row.unitId} · {row.state}
                </span>
              </button>
            )}
          />
        </section>
        <section className="mem-col">
          <header className="mem-col-head">
            <h3>Memories</h3>
            <span className="meta" data-testid="memory-count">
              {session.memoriesReady ? countLabel(session.memoryMatched, session.memoryTotal) : ""}
            </span>
          </header>
          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <input
              data-testid="memory-search"
              aria-label="Search memories"
              placeholder="Search memories"
              spellCheck={false}
              value={memoryQ}
              className="w-full pl-8"
              onChange={(event) => session.setMemoryQuery(event.target.value)}
            />
          </div>
          <VirtualList
            count={session.memoriesReady ? session.memoryMatched : 0}
            getRow={(index) => session.memoryRows.get(index)}
            scrollKey={memoryQ}
            testId="memory-scroll"
            empty={session.memoriesReady ? "Nothing matches." : ""}
            revealIndex={focusId ? session.memoryIndex(focusId) : -1}
            onRange={(start, end) => void session.loadMemories(start, end - start + 1)}
            renderRow={(row: UnitRowT) => (
              <button
                type="button"
                data-testid={`memory-row-${row.id}`}
                className={`mem-item${row.closed ? " closed" : ""}${row.id === focusId ? " on" : ""}`}
                onClick={() => session.focus(row.id)}
              >
                <strong>
                  {row.id} · {row.kind}
                </strong>
                <span className="meta">{row.text}</span>
              </button>
            )}
          />
        </section>
        <section className="mem-graph-col">
          <header className="mem-col-head">
            <h3>Connections</h3>
            <span className="meta" data-testid="mem-graph-note">
              {graph && focusId ? graphNote(shown, focusId, graph.clipped) : ""}
            </span>
          </header>
          <MemCanvas nodes={graph?.nodes ?? []} edges={graph?.edges ?? []} onFocus={(id) => session.focus(id)} />
        </section>
      </div>
    </div>
  );
});

const MemoryAsk = observer(function MemoryAsk() {
  const [text, setText] = useState("");
  if (memorySession.llm.where !== "cli") return null;
  return (
    <form
      className="flex shrink-0 items-center gap-2 border-b border-border bg-card px-4 py-2"
      onSubmit={(event) => {
        event.preventDefault();
        void memorySession.ask(text);
      }}
    >
      <input
        data-testid="memory-ask"
        aria-label="Ask memory"
        className="h-8 min-w-0 flex-1 rounded-[8px] border border-border-strong bg-background px-2.5 text-[12.5px] outline-none focus:border-ring focus:ring-2 focus:ring-ring/20"
        value={text}
        spellCheck={false}
        placeholder="Ask"
        onChange={(event) => setText(event.target.value)}
      />
      <button
        type="submit"
        data-testid="memory-ask-send"
        className="inline-flex h-8 items-center rounded-[8px] bg-primary px-3 text-[12px] font-semibold text-primary-foreground shadow-xs transition-colors hover:bg-primary/90 disabled:opacity-50"
        disabled={memorySession.asking}
      >
        Ask
      </button>
      <span data-testid="memory-answer" className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">
        {memorySession.answer}
      </span>
    </form>
  );
});
