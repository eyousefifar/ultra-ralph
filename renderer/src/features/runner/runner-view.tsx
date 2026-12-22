import { useEffect } from "react";
import { observer } from "mobx-react-lite";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { TabId } from "@/components/shell/tab-ids";
import type { WorkflowCatalogEntryT } from "@shared/contracts/workflow-ipc";
import { appModeStore } from "@/stores/app-mode-store";
import { workflowStore } from "@/stores/workflow-store";
import { LibraryView, MarketplaceView } from "./marketplace";
import { RunDetail, RunWizard } from "./run-panel";
import type { RunnerTab } from "@/stores/workflow-store";

export interface RunnerViewProps {
  /** Shell navigation; optional so RunnerView can be unit-tested alone. */
  onNavigate?: (tab: TabId) => void;
}

export const RunnerView = observer(function RunnerView({ onNavigate }: RunnerViewProps = {}) {
  const tab = workflowStore.tab;
  const client = appModeStore.mode === "client";

  useEffect(() => {
    workflowStore.attach();
    if (!workflowStore.loading && workflowStore.catalog.length === 0) void workflowStore.load();
  }, []);

  const selected =
    workflowStore.selection === null
      ? null
      : (workflowStore.catalog.find((entry) => `${entry.id}@${entry.version}` === workflowStore.selection) ?? null);

  const openHistory = (runId: string): void => {
    void workflowStore.openRun(runId);
  };

  const openWorkflow = (entry: WorkflowCatalogEntryT): void => {
    if (!workflowStore.activeRunning && !workflowStore.activeWaiting) workflowStore.closeRun();
    workflowStore.openSelection(`${entry.id}@${entry.version}`);
  };

  const installPicked = async (kind: "local" | "archive"): Promise<void> => {
    const result = kind === "local" ? await workflowStore.installLocal() : await workflowStore.installArchive();
    if ("cancelled" in result || !result.ok) return;
    const entry = workflowStore.catalog.find(
      (item) => item.id === result.item.id && item.version === result.item.version,
    );
    if (entry !== undefined) openWorkflow(entry);
    else workflowStore.setTab("library");
  };

  const tabs: Array<{ id: RunnerTab; label: string; testId: string }> = [
    { id: "market", label: "Marketplace", testId: "runner-tab-market" },
    { id: "library", label: "Library", testId: "runner-tab-library" },
  ];
  if (workflowStore.activeRunId !== null || selected !== null) {
    tabs.push({ id: "run", label: "Run", testId: "runner-tab-run" });
  }

  return (
    <div data-testid="runner-view" className="flex h-full min-h-0 flex-col bg-background">
      <header className="shrink-0 border-b border-border bg-card/40">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-start justify-between gap-3 px-5 pt-5 pb-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[19px] font-semibold tracking-tight text-foreground">Workflows</h1>
              <Badge
                variant="outline"
                className={cn(
                  "text-[10px] font-medium",
                  client ? "border-accent-ink/30 bg-accent-soft text-accent-ink" : "text-muted-foreground",
                )}
              >
                {client ? "Client mode" : "Developer mode"}
              </Badge>
            </div>
            <p className="mt-1 max-w-2xl text-[12px] leading-relaxed text-muted-foreground">
              {client
                ? "Run installed workflows with your own inputs. Your Library and past runs stay on this machine."
                : "Run installed workflows with your own inputs. Author new ones in Studio → Workflows."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={workflowStore.installing}
              onClick={() => void installPicked("local")}
              data-testid="runner-install-local"
            >
              Install folder…
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={workflowStore.installing}
              onClick={() => void installPicked("archive")}
              data-testid="runner-install-archive"
            >
              Install release…
            </Button>
            {!client && onNavigate !== undefined ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="runner-open-studio"
                onClick={() => onNavigate("studio")}
              >
                Author in Studio
              </Button>
            ) : null}
          </div>
        </div>
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center gap-1 px-5 pb-2 text-[12px]">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              data-testid={item.testId}
              aria-current={tab === item.id ? "page" : undefined}
              onClick={() => workflowStore.setTab(item.id)}
              className={cn(
                "inline-flex items-center rounded-md px-2.5 py-1 text-[12px] transition-colors",
                tab === item.id
                  ? "bg-accent-soft font-medium text-accent-ink"
                  : "text-muted-foreground hover:bg-secondary hover:text-foreground",
              )}
            >
              {item.label}
              {item.id === "run" && workflowStore.activeWaiting ? (
                <span
                  data-testid="runner-needs-you"
                  className="ml-1.5 rounded-full bg-status-orange/15 px-1.5 py-0.5 text-[9.5px] font-medium text-status-orange"
                >
                  Needs you
                </span>
              ) : item.id === "run" && workflowStore.activeRunning ? (
                <span
                  aria-hidden
                  className="ml-1.5 inline-block size-1.5 animate-pulse rounded-full bg-accent-ink align-middle"
                />
              ) : null}
            </button>
          ))}
          <span className="ml-auto text-[11px] text-muted-foreground">
            {workflowStore.loading ? "Loading…" : `${workflowStore.installed.length} installed`}
          </span>
        </div>
      </header>

      {workflowStore.lastError !== "" ? (
        <div className="mx-auto w-full max-w-5xl shrink-0 px-5 pt-3">
          <p
            role="alert"
            data-testid="runner-error"
            className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive"
          >
            {workflowStore.lastError}
          </p>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-auto">
        {tab === "market" ? (
          <MarketplaceView onRunWorkflow={openWorkflow} />
        ) : tab === "library" ? (
          <LibraryView onRunWorkflow={openWorkflow} onOpenRun={openHistory} onNavigate={onNavigate} />
        ) : workflowStore.activeRunId !== null ? (
          <RunDetail
            onBackToLibrary={() => {
              workflowStore.closeRun();
              workflowStore.setTab("library");
            }}
          />
        ) : selected !== null ? (
          <RunWizard
            entry={selected}
            onBack={() => {
              workflowStore.selection = null;
              workflowStore.backFromSelection();
            }}
          />
        ) : (
          <div className="flex h-full items-center justify-center text-[12px] text-muted-foreground">
            Pick a workflow from the Marketplace or Library.
            <button
              type="button"
              className="ml-2 text-accent-ink underline"
              onClick={() => workflowStore.setTab("library")}
            >
              Open library
            </button>
          </div>
        )}
      </div>
    </div>
  );
});
