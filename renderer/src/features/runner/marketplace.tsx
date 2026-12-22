import { useEffect, useState } from "react";
import { observer } from "mobx-react-lite";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { TabId } from "@/components/shell/tab-ids";
import type { WorkflowCatalogEntryT, WorkflowLibraryItemT, WorkflowRunSummaryT } from "@shared/contracts/workflow-ipc";
import type { CapabilitiesT } from "@shared/contracts/workflow";
import { appModeStore } from "@/stores/app-mode-store";
import { workflowStore } from "@/stores/workflow-store";

interface RunnerProps {
  onRunWorkflow: (entry: WorkflowCatalogEntryT) => void;
  onNavigate?: (tab: TabId) => void;
}

interface LibraryProps extends RunnerProps {
  onOpenRun: (runId: string) => void;
}

function permissionLabels(capabilities: CapabilitiesT): string[] {
  const labels: string[] = [];
  const read = capabilities.fs?.read ?? [];
  const write = capabilities.fs?.write ?? [];
  if (read.length > 0) labels.push(`Read files: ${read.join(", ")}`);
  if (write.length > 0) labels.push(`Write files: ${write.join(", ")}`);
  if ((capabilities.net ?? []).length > 0) labels.push(`Network: ${(capabilities.net ?? []).join(", ")}`);
  if ((capabilities.exec ?? []).length > 0) labels.push(`Run: ${(capabilities.exec ?? []).join(", ")}`);
  if ((capabilities.secrets ?? []).length > 0) labels.push(`Secrets: ${(capabilities.secrets ?? []).join(", ")}`);
  if ((capabilities.ui?.windows ?? 0) > 0) labels.push(`UI windows: up to ${capabilities.ui?.windows ?? 0}`);
  if (labels.length === 0) labels.push("No special permissions");
  return labels;
}

function PermissionChips({ entry }: { entry: WorkflowCatalogEntryT }) {
  const labels = permissionLabels(entry.capabilities);
  const extras: string[] = [];
  if (entry.packageTools.length > 0)
    extras.push(`${entry.packageTools.length} package tool${entry.packageTools.length === 1 ? "" : "s"}`);
  if (entry.setup.length > 0) extras.push(`${entry.setup.length} setup command${entry.setup.length === 1 ? "" : "s"}`);
  if (entry.requiresTools.length > 0) extras.push(`needs ${entry.requiresTools.join(", ")}`);
  return (
    <div className="flex flex-wrap gap-1.5" data-testid={`workflow-permissions-${entry.id}`}>
      {[...labels, ...extras].map((label) => (
        <span
          key={label}
          className="rounded-md border border-border bg-secondary/60 px-1.5 py-0.5 text-[10.5px] leading-4 text-muted-foreground"
        >
          {label}
        </span>
      ))}
    </div>
  );
}

function MarketplaceBadges({ entry }: { entry: WorkflowCatalogEntryT }) {
  return (
    <>
      {entry.bundled ? (
        <Badge className="text-[10px]" title="First-party workflow bundled with Ultra">
          Bundled
        </Badge>
      ) : entry.verified ? (
        <Badge className="text-[10px]" title="Signed by a trusted publisher key">
          Trusted publisher
        </Badge>
      ) : entry.installed ? (
        <Badge
          variant="outline"
          className="border-accent-ink/30 bg-accent-soft text-[10px] text-accent-ink"
          title="Local package installed from a folder or release"
        >
          Local package
        </Badge>
      ) : (
        <Badge variant="outline" className="text-[10px]" title="Not verified by a trusted publisher">
          Unverified
        </Badge>
      )}
      {entry.installed ? (
        <Badge variant="secondary" className="text-[10px]">
          Installed
        </Badge>
      ) : null}
    </>
  );
}

export const MarketplaceView = observer(function MarketplaceView({ onRunWorkflow }: RunnerProps) {
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!workflowStore.loading && workflowStore.catalog.length === 0) void workflowStore.load();
  }, []);

  const needle = query.trim().toLowerCase();
  const entries = workflowStore.catalog.filter((entry) => {
    if (needle === "") return true;
    return `${entry.name} ${entry.description} ${entry.id} ${entry.domain} ${entry.publisher}`
      .toLowerCase()
      .includes(needle);
  });

  const install = async (entry: WorkflowCatalogEntryT): Promise<void> => {
    const result = await workflowStore.installCatalog(entry.id, entry.version);
    if ("ok" in result && result.ok) onRunWorkflow(entry);
  };

  return (
    <div data-testid="runner-marketplace" className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-5 py-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-[14px] font-semibold text-foreground">Marketplace</h2>
          <p className="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">
            Install a checked workflow, then run it with your own inputs. Packages declare every permission and tool
            they use.
          </p>
        </div>
        <Input
          aria-label="Search workflows"
          placeholder="Search workflows…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="h-8 w-56 text-[12px]"
          data-testid="runner-search"
        />
      </div>

      {entries.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-5 py-10 text-center text-[12px] text-muted-foreground">
          <span>
            {workflowStore.loading
              ? "Loading marketplace…"
              : workflowStore.lastError !== ""
                ? "The marketplace could not be loaded."
                : needle !== ""
                  ? "No workflows match this search."
                  : "No workflows are available yet."}
          </span>
          {!workflowStore.loading && workflowStore.lastError !== "" ? (
            <Button type="button" size="sm" variant="outline" onClick={() => void workflowStore.load()}>
              Retry
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {entries.map((entry) => (
            <article
              key={`${entry.id}@${entry.version}`}
              data-testid={`workflow-card-${entry.id}`}
              className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 text-card-foreground shadow-card transition-colors hover:border-ring/35"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h3 className="truncate text-[13.5px] font-semibold text-foreground">{entry.name}</h3>
                    <Badge variant="outline" className="text-[10px] font-normal">
                      {entry.domain}
                    </Badge>
                    <MarketplaceBadges entry={entry} />
                  </div>
                  <p className="mt-1 flex flex-wrap items-center gap-x-1.5 font-mono text-[10.5px] text-muted-foreground">
                    <span>{entry.id}</span>
                    <span aria-hidden>·</span>
                    <span>v{entry.version}</span>
                    <span aria-hidden>·</span>
                    <span>{entry.publisher}</span>
                  </p>
                </div>
                <div className="flex shrink-0 gap-1.5">
                  {entry.installed ? (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => onRunWorkflow(entry)}
                      data-testid={`workflow-run-${entry.id}`}
                      aria-label={`Run ${entry.name}`}
                    >
                      Run
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      disabled={workflowStore.installing}
                      onClick={() => void install(entry)}
                      data-testid={`workflow-install-${entry.id}`}
                      aria-label={`Install ${entry.name}`}
                    >
                      Install &amp; run
                    </Button>
                  )}
                </div>
              </div>
              <p className="text-[12px] leading-relaxed text-muted-foreground">{entry.description}</p>
              <PermissionChips entry={entry} />
              {entry.steps.length > 0 ? (
                <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-secondary/35 p-2.5">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                    <span>
                      {entry.steps.length} step{entry.steps.length === 1 ? "" : "s"}
                    </span>
                    <span>
                      {entry.inputs.length} input{entry.inputs.length === 1 ? "" : "s"}
                    </span>
                    <span>
                      {entry.outputs.length} output{entry.outputs.length === 1 ? "" : "s"}
                    </span>
                    <span>
                      {entry.requiresHarnesses.length > 0
                        ? `Harness: ${entry.requiresHarnesses.join(", ")}`
                        : "No model required"}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {entry.steps.slice(0, 4).map((step) => (
                      <span
                        key={step.id}
                        className="rounded-md border border-border bg-card px-1.5 py-0.5 text-[10.5px] text-muted-foreground"
                        title={step.type}
                      >
                        {step.title}
                      </span>
                    ))}
                    {entry.steps.length > 4 ? (
                      <span className="px-1 py-0.5 text-[10.5px] text-muted-foreground">
                        +{entry.steps.length - 4} more
                      </span>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </div>
  );
});

function RunHistory({ runs, onOpen }: { runs: WorkflowRunSummaryT[]; onOpen: (runId: string) => void }) {
  if (runs.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-[12px] text-muted-foreground">
        No runs yet. Run an installed workflow and its history will appear here.
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-1.5" data-testid="runner-history">
      {runs.map((run) => (
        <li key={run.runId}>
          <button
            type="button"
            onClick={() => onOpen(run.runId)}
            data-testid={`history-run-${run.runId}`}
            className="flex w-full items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-left text-[12px] shadow-card transition-colors hover:bg-accent"
          >
            <span className="min-w-0 flex-1 truncate text-[12px] text-foreground">
              {workflowStore.catalog.find(
                (entry) => entry.id === run.workflow.id && entry.version === run.workflow.version,
              )?.name ?? run.workflow.id}
              <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">v{run.workflow.version}</span>
            </span>
            {run.errorCode !== undefined ? (
              <span className="font-mono text-[10px] text-destructive">{run.errorCode}</span>
            ) : null}
            <Badge
              variant="outline"
              className={cn(
                "text-[10px]",
                run.status === "done"
                  ? "border-status-green/40 bg-status-green/10 text-status-green"
                  : run.status === "failed" || run.status === "cancelled"
                    ? "border-destructive/40 bg-destructive/10 text-destructive"
                    : run.status === "waiting"
                      ? "border-status-orange/40 bg-status-orange/10 text-status-orange"
                      : "text-muted-foreground",
              )}
            >
              {run.status === "done"
                ? "Completed"
                : run.status === "waiting"
                  ? "Needs you"
                  : run.status === "cancelled"
                    ? "Stopped"
                    : run.status === "running"
                      ? "Running"
                      : run.status}
            </Badge>
            <span className="text-[10.5px] text-muted-foreground">{new Date(run.createdAt).toLocaleString()}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function LibrarySourceBadge({ item }: { item: WorkflowLibraryItemT }) {
  if (item.source === "catalog") {
    return (
      <Badge
        data-testid={`library-source-${item.id}`}
        className="text-[10px]"
        title="First-party workflow bundled with Ultra"
      >
        Bundled
      </Badge>
    );
  }
  if (item.source === "local") {
    return (
      <Badge
        data-testid={`library-source-${item.id}`}
        variant="outline"
        className="border-accent-ink/30 bg-accent-soft text-[10px] text-accent-ink"
        title="Installed from a local folder"
      >
        Local package
      </Badge>
    );
  }
  if (item.verified) {
    return (
      <Badge
        data-testid={`library-source-${item.id}`}
        className="text-[10px]"
        title="Signed by a trusted publisher key"
      >
        Trusted publisher
      </Badge>
    );
  }
  return (
    <Badge
      data-testid={`library-source-${item.id}`}
      variant="outline"
      className="text-[10px]"
      title="Signed by an untrusted publisher key"
    >
      Release
    </Badge>
  );
}

function LibraryCard({
  item,
  entry,
  onRunWorkflow,
}: {
  item: WorkflowLibraryItemT;
  entry: WorkflowCatalogEntryT | null;
  onRunWorkflow: (entry: WorkflowCatalogEntryT) => void;
}) {
  const local = item.source === "local";
  return (
    <article
      data-testid={`library-item-${item.id}`}
      className={cn(
        "flex flex-col gap-2.5 rounded-xl border bg-card p-4 shadow-card",
        local ? "border-accent-ink/30 border-l-[3px] border-l-accent-ink/70" : "border-border",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="truncate text-[13.5px] font-semibold text-foreground">{item.name}</h3>
            <LibrarySourceBadge item={item} />
            {local ? (
              <Badge variant="secondary" className="text-[10px]" title="Installed from your own package folder">
                Your workflow
              </Badge>
            ) : null}
          </div>
          <p className="mt-1 flex flex-wrap items-center gap-x-1.5 font-mono text-[10.5px] text-muted-foreground">
            <span>{item.id}</span>
            <span aria-hidden>·</span>
            <span>v{item.version}</span>
            <span aria-hidden>·</span>
            <span>{item.publisher}</span>
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {entry !== null ? (
            <Button
              type="button"
              size="sm"
              onClick={() => onRunWorkflow(entry)}
              data-testid={`library-run-${item.id}`}
              aria-label={`Run ${item.name}`}
            >
              Run
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={workflowStore.installing}
            onClick={() => void workflowStore.uninstall(item.id, item.version)}
            data-testid={`library-uninstall-${item.id}`}
            aria-label={`Uninstall ${item.name}`}
          >
            Uninstall
          </Button>
        </div>
      </div>
      <p className="text-[12px] leading-relaxed text-muted-foreground">{item.description}</p>
      {entry !== null ? <PermissionChips entry={entry} /> : null}
    </article>
  );
}

export const LibraryView = observer(function LibraryView({ onRunWorkflow, onOpenRun, onNavigate }: LibraryProps) {
  useEffect(() => {
    if (!workflowStore.loading && workflowStore.catalog.length === 0) void workflowStore.load();
  }, []);

  const entryFor = (item: WorkflowLibraryItemT): WorkflowCatalogEntryT | null =>
    workflowStore.catalog.find((entry) => entry.id === item.id && entry.version === item.version) ?? null;

  const localItems = workflowStore.installed.filter((item) => item.source === "local");
  const otherItems = workflowStore.installed.filter((item) => item.source !== "local");
  const client = appModeStore.mode === "client";

  return (
    <div data-testid="runner-library" className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-5 py-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-[14px] font-semibold text-foreground">Your library</h2>
          <p className="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">
            Installed workflows and past runs stay on this machine.
          </p>
        </div>
        {workflowStore.installed.length > 0 ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => workflowStore.setTab("market")}
            data-testid="library-browse-market"
          >
            Browse Marketplace
          </Button>
        ) : null}
      </div>

      {workflowStore.installed.length === 0 ? (
        <div
          data-testid="library-empty"
          className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-5 py-10 text-center text-[12px] text-muted-foreground"
        >
          <span>
            {workflowStore.loading
              ? "Loading library…"
              : client
                ? "Nothing installed yet. Pick a workflow from the Marketplace."
                : "Nothing installed yet. Pick a workflow from the Marketplace, or add a package from Studio → Workflows."}
          </span>
          {!workflowStore.loading ? (
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => workflowStore.setTab("market")}
                data-testid="library-empty-market"
              >
                Browse Marketplace
              </Button>
              {!client && onNavigate !== undefined ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => onNavigate("studio")}
                  data-testid="library-empty-studio"
                >
                  Open Studio
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {localItems.length > 0 ? (
        <section className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-[12.5px] font-semibold text-foreground">Your workflows</h2>
            <span className="text-[11px] text-muted-foreground">{localItems.length}</span>
          </div>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {localItems.map((item) => (
              <LibraryCard
                key={`${item.id}@${item.version}`}
                item={item}
                entry={entryFor(item)}
                onRunWorkflow={onRunWorkflow}
              />
            ))}
          </div>
        </section>
      ) : null}

      {otherItems.length > 0 ? (
        <section className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-[12.5px] font-semibold text-foreground">Bundled &amp; releases</h2>
            <span className="text-[11px] text-muted-foreground">{otherItems.length}</span>
          </div>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {otherItems.map((item) => (
              <LibraryCard
                key={`${item.id}@${item.version}`}
                item={item}
                entry={entryFor(item)}
                onRunWorkflow={onRunWorkflow}
              />
            ))}
          </div>
        </section>
      ) : null}

      <section className="flex flex-col gap-2">
        <h2 className="text-[12.5px] font-semibold text-foreground">Recent runs</h2>
        <RunHistory runs={workflowStore.recentRuns} onOpen={onOpenRun} />
      </section>
    </div>
  );
});
