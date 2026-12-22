import { useEffect, useState } from "react";
import { observer } from "mobx-react-lite";
import { PromptEditor } from "@/components/prompt/prompt-editor";
import { Button } from "@/components/ui/button";
import { graphStore } from "@/stores/graph-store";
import { projectStore } from "@/stores/project-store";
import { studioStore } from "@/stores/studio-store";
import { cn } from "@/lib/utils";
import type { TabId } from "@/components/shell/tab-ids";
import { FileWindow } from "./file-window";
import { FilesPanel } from "./files-panel";
import { HarnessPane } from "./harness-pane";
import { PackageView } from "./package/package-view";

type StudioMode = "agent" | "workflows";

const STUDIO_MODES: ReadonlyArray<{ id: StudioMode; label: string }> = [
  { id: "agent", label: "Agent" },
  { id: "workflows", label: "Workflows" },
];

function StudioModeTabs({ mode, onSelect }: { mode: StudioMode; onSelect: (mode: StudioMode) => void }) {
  return (
    <div
      role="tablist"
      aria-label="Studio mode"
      data-testid="studio-mode-switch"
      className="flex shrink-0 items-center rounded-[var(--radius-control)] border border-border bg-background p-0.5 shadow-card"
    >
      {STUDIO_MODES.map((item) => {
        const selected = mode === item.id;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={selected}
            data-testid={`studio-mode-${item.id}`}
            onClick={() => onSelect(item.id)}
            className={cn(
              "rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors",
              selected ? "bg-accent-soft text-accent-ink" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

function AgentEmptyState({
  onUseWorkflows,
  onNavigate,
}: {
  onUseWorkflows: () => void;
  onNavigate?: (tab: TabId) => void;
}) {
  const hasProject = projectStore.path !== null;
  const hasGraph = projectStore.graphFile !== null;
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6" data-testid="studio-agent-empty">
      <div className="flex w-full max-w-xl flex-col gap-4 rounded-xl border border-border bg-card p-5 shadow-card">
        <div className="space-y-1.5">
          <h2 className="text-[14px] font-semibold text-foreground">Add an agent on the graph to edit it here.</h2>
          <p className="text-[12px] leading-relaxed text-muted-foreground">
            Studio edits the markdown prompt of an agent on the open graph. The graph and its agents come first.
          </p>
        </div>
        <div className="rounded-lg border border-border bg-secondary/50 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
          {!hasProject ? (
            <p>
              No project is open. Select a project folder from the title bar, then open a graph with at least one agent.
            </p>
          ) : !hasGraph ? (
            <p>No graph file is open. Open a graph in Graph, then pick an agent to edit its prompt here.</p>
          ) : (
            <p>This graph has no agents yet. Add an agent on Graph, then come back to edit its prompt.</p>
          )}
        </div>
        <p className="text-[11.5px] leading-relaxed text-muted-foreground">
          Workflow authoring is independent of the graph. You can open a package, compile it, and add it to Workflows
          without an agent or graph open.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={() => onNavigate?.("graph")} data-testid="studio-open-graph">
            Open Graph
          </Button>
          {!hasProject ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void projectStore.select()}
              data-testid="studio-select-project"
            >
              Select project…
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" onClick={onUseWorkflows} data-testid="studio-use-workflows">
            Use Workflows instead
          </Button>
        </div>
      </div>
    </div>
  );
}

export interface StudioViewProps {
  /** Optional so unit tests can mount StudioView without the shell router. */
  onNavigate?: (tab: TabId) => void;
}

export const StudioView = observer(function StudioView({ onNavigate }: StudioViewProps = {}) {
  const selected = graphStore.selectedNodeIds.find((id) => graphStore.nodes.has(id));
  const agentId = selected ?? graphStore.order[0] ?? "";
  const [mode, setMode] = useState<StudioMode>("agent");
  useEffect(() => {
    studioStore.focus(agentId);
  }, [agentId]);

  const tokens = studioStore.meterTokens;
  const [meter, setMeter] = useState("0 tok");
  useEffect(() => {
    const timer = setTimeout(() => setMeter(`${tokens.toLocaleString("en-US")} tok`), 150);
    return () => clearTimeout(timer);
  }, [tokens]);

  const node = agentId ? graphStore.node(agentId) : undefined;
  const doc = studioStore.doc;
  const row = doc?.selected;
  const readOnly = row?.label !== "draft";

  // A missing project/graph is explained by the guided empty state; never flash
  // the raw bridge refusal in the middle of the editor.
  const rawError = studioStore.lastError;
  const missingGraphRefusal =
    rawError === "no graph file is open" && (projectStore.path === null || projectStore.graphFile === null);
  const visibleError = rawError !== "" && !missingGraphRefusal ? rawError : "";

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border bg-card/40 px-3 py-2">
        <StudioModeTabs mode={mode} onSelect={setMode} />
        {mode === "workflows" ? (
          <p className="min-w-0 truncate text-[11.5px] text-muted-foreground">
            Author a workflow package, compile it, then add it to Workflows.
          </p>
        ) : agentId ? (
          <>
            <div className="flex min-w-0 items-center gap-2 text-[12px]">
              <span className="truncate font-semibold text-foreground">{node?.label ?? agentId}</span>
              <span className="truncate font-mono text-[11px] text-muted-foreground">{node?.md}</span>
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="studio-files-toggle"
                onClick={() => void studioStore.openFiles()}
              >
                Files
              </Button>
            </div>
          </>
        ) : (
          <p className="min-w-0 truncate text-[11.5px] text-muted-foreground">
            Agent document · edits the open graph's agents
          </p>
        )}
      </header>

      {mode === "workflows" ? (
        <div className="min-h-0 flex-1">
          <PackageView onNavigate={onNavigate} />
        </div>
      ) : !agentId ? (
        <AgentEmptyState onUseWorkflows={() => setMode("workflows")} onNavigate={onNavigate} />
      ) : (
        <div className="relative flex min-h-0 flex-1">
          <section className="flex min-w-0 flex-1 flex-col">
            {visibleError !== "" ? (
              <p
                data-testid="studio-error"
                role="alert"
                className="border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-[11.5px] text-destructive"
              >
                {visibleError}
              </p>
            ) : null}
            <PromptEditor
              text={doc?.selectedText ?? ""}
              readOnly={readOnly}
              onChange={(text) => studioStore.setText(text)}
              onOpenPath={(path) => void studioStore.openPath(path)}
            />
            <footer className="flex flex-wrap items-center gap-2 border-t border-border bg-card/40 px-3 py-2 text-[12px]">
              <span data-testid="prompt-status-strip" className="min-w-0 truncate text-muted-foreground">
                {row ? `v${row.version} ${row.label} · hash ${row.hash}` : "no version"}
              </span>
              <div data-testid="prompt-version-list" className="flex items-center gap-1">
                {doc?.versions.map((version) => {
                  const selectedVersion = version.version === doc.selectedVersion;
                  return (
                    <button
                      key={version.version}
                      type="button"
                      data-testid={`prompt-version-${version.version}`}
                      aria-current={selectedVersion ? "true" : undefined}
                      className={cn(
                        "rounded-full border px-2 py-0.5 text-[11px] transition-colors",
                        selectedVersion
                          ? "border-accent-ink/40 bg-accent-soft text-accent-ink"
                          : "border-transparent text-muted-foreground hover:bg-secondary hover:text-foreground",
                      )}
                      onClick={() => studioStore.select(version.version)}
                    >
                      v{version.version}
                    </button>
                  );
                })}
              </div>
              {row && row.label !== "draft" ? (
                <button
                  type="button"
                  data-testid={`prompt-restore-${row.version}`}
                  className="rounded-md px-1.5 py-0.5 text-[11.5px] text-accent-ink hover:bg-accent-soft"
                  onClick={() => studioStore.restore()}
                >
                  Restore
                </button>
              ) : null}
              <span data-testid="studio-meter" className="ml-auto font-mono text-[11px] text-muted-foreground">
                {meter}
              </span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-testid="compile-btn"
                onClick={() => void studioStore.compile()}
              >
                Compile
              </Button>
              <Button
                type="button"
                size="xs"
                data-testid="prompt-publish"
                disabled={readOnly}
                onClick={() => studioStore.publish()}
              >
                Publish
              </Button>
            </footer>
          </section>
          <HarnessPane />
          {studioStore.filesOpen ? <FilesPanel /> : null}
          <FileWindow />
        </div>
      )}
    </div>
  );
});
