import { useEffect, useState } from "react";
import { observer } from "mobx-react-lite";
import { Button } from "@/components/ui/button";
import { PackageStore, packageStore } from "@/stores/package-store";
import { workflowStore } from "@/stores/workflow-store";
import type { TabId } from "@/components/shell/tab-ids";
import { CompilerProblems } from "./compiler-problems";
import { PackageEditor } from "./package-editor";
import { PackageTree } from "./package-tree";

export interface PackageViewProps {
  /** Injectable for tests; production uses the singleton. */
  store?: PackageStore;
  /** Shell navigation; optional so PackageView can be unit-tested alone. */
  onNavigate?: (tab: TabId) => void;
}

type InstallState =
  | { status: "idle" }
  | { status: "installing" }
  | { status: "installed"; name: string; id: string; version: string }
  | { status: "already"; reason: string }
  | { status: "error"; message: string };

/** Package authoring: open a workflow package, browse its files, compile, then
 *  add it to the consumer workflow Library. Mounted by StudioView. */
export const PackageView = observer(function PackageView({ store = packageStore, onNavigate }: PackageViewProps) {
  const [installState, setInstallState] = useState<InstallState>({ status: "idle" });
  const compiledKey =
    store.root !== null && store.lock !== null && store.issues.length === 0
      ? `${store.root}|${store.lock.id}@${store.lock.version}|${store.lock.irHash}`
      : "";

  useEffect(() => {
    setInstallState({ status: "idle" });
  }, [compiledKey]);

  if (!store.root) {
    return (
      <div
        data-testid="package-view"
        className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center"
      >
        <div className="flex max-w-md flex-col gap-1">
          <p className="text-[13px] font-medium text-foreground">No package open. Open a folder with workflow.json.</p>
          <p className="text-[11.5px] leading-relaxed text-muted-foreground">
            A workflow package holds workflow.json and its prompt steps. Open one, compile it, then add it to Workflows
            where it can be run.
          </p>
        </div>
        <Button
          type="button"
          data-testid="package-open"
          size="sm"
          disabled={store.loading}
          onClick={() => void store.open()}
        >
          Open package
        </Button>
        {store.lastError ? (
          <p data-testid="package-error" role="alert" className="max-w-md text-[11px] text-destructive">
            {store.lastError}
          </p>
        ) : null}
      </div>
    );
  }

  const canInstall = store.lock !== null && store.issues.length === 0;
  const installing = installState.status === "installing";
  const installBanner =
    installState.status === "error"
      ? installState.message
      : installState.status === "already"
        ? installState.reason
        : "";
  const packageError = store.lastError !== "" ? store.lastError : installBanner;

  const install = async (): Promise<void> => {
    if (!store.root) return;
    setInstallState({ status: "installing" });
    const result = await workflowStore.installLocalAt(store.root);
    if ("cancelled" in result) {
      setInstallState({ status: "idle" });
      return;
    }
    if (result.ok) {
      setInstallState({
        status: "installed",
        name: result.item.name,
        id: result.item.id,
        version: result.item.version,
      });
      return;
    }
    if (/already installed/i.test(result.reason)) {
      setInstallState({ status: "already", reason: result.reason });
      return;
    }
    setInstallState({ status: "error", message: result.reason });
  };

  const openInWorkflows = (): void => {
    workflowStore.setTab("library");
    onNavigate?.("runner");
  };

  return (
    <div data-testid="package-view" className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-card/40 px-3 py-2 text-[12px]">
        <span className="font-semibold text-foreground">{store.name}</span>
        <span
          data-testid="package-root"
          className="min-w-0 max-w-[36%] truncate font-mono text-[11px] text-muted-foreground"
          title={store.root}
        >
          {store.root}
        </span>
        {store.lock ? (
          <span
            data-testid="package-lock"
            className="truncate rounded-md border border-accent-ink/25 bg-accent-soft px-1.5 py-0.5 font-mono text-[10.5px] text-accent-ink"
          >
            {store.lock.id}@{store.lock.version} · {store.lock.irHash}
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          <Button
            type="button"
            data-testid="package-open"
            variant="outline"
            size="sm"
            disabled={store.loading}
            onClick={() => void store.open()}
          >
            Open package
          </Button>
          <Button
            type="button"
            data-testid="package-compile"
            size="sm"
            disabled={store.compiling || store.loading}
            onClick={() => void store.compile()}
          >
            {store.compiling ? "Compiling…" : "Compile"}
          </Button>
          <Button
            type="button"
            data-testid="package-close"
            variant="ghost"
            size="sm"
            onClick={() => void store.close()}
          >
            Close
          </Button>
        </div>
      </header>
      {packageError !== "" ? (
        <p
          data-testid="package-error"
          role={installState.status === "already" ? "status" : "alert"}
          className={
            installState.status === "already"
              ? "border-b border-status-orange/30 bg-status-orange/10 px-3 py-1.5 text-[11.5px] text-foreground"
              : "border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-[11.5px] text-destructive"
          }
        >
          {packageError}
        </p>
      ) : null}

      {canInstall ? (
        <section
          data-testid="package-install-card"
          className="shrink-0 border-b border-border bg-accent-soft/35 px-3 py-3"
        >
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">
              {installState.status === "installed" ? (
                <div role="status" data-testid="package-install-success">
                  <h2 className="text-[12.5px] font-semibold text-foreground">
                    Added {installState.name} to Workflows
                  </h2>
                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted-foreground">
                    {installState.id}@{installState.version} is in your Library. Open Workflows to run it with your own
                    inputs.
                  </p>
                </div>
              ) : installState.status === "already" ? (
                <div role="status" data-testid="package-install-already">
                  <h2 className="text-[12.5px] font-semibold text-foreground">Already in Workflows</h2>
                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted-foreground">
                    This package is already in your Library. Open Workflows to run it with your own inputs.
                  </p>
                </div>
              ) : (
                <div>
                  <h2 className="text-[12.5px] font-semibold text-foreground">Add this workflow to Workflows</h2>
                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted-foreground">
                    This package is compiled locally. Add it to Workflows so it appears in the consumer Library and can
                    be run.
                  </p>
                </div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {installState.status === "installed" || installState.status === "already" ? (
                <Button type="button" size="sm" data-testid="package-open-workflows" onClick={openInWorkflows}>
                  Open in Workflows
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  data-testid="package-install"
                  disabled={installing}
                  onClick={() => void install()}
                >
                  {installing ? "Adding…" : "Add to Workflows"}
                </Button>
              )}
            </div>
          </div>
        </section>
      ) : (
        <div
          data-testid="package-install-hint"
          className="shrink-0 border-b border-border bg-secondary/35 px-3 py-2 text-[11.5px] leading-relaxed text-muted-foreground"
        >
          {store.compiling
            ? "Compiling this package…"
            : "Compile this package to enable Add to Workflows. A compiled package can be installed into the consumer Library and run there."}
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <aside className="w-64 shrink-0 border-r border-border">
          <PackageTree store={store} />
        </aside>
        <section className="flex min-w-0 flex-1 flex-col">
          <PackageEditor
            path={store.selectedPath}
            text={store.text}
            dirty={store.dirty}
            onChange={(text) => store.edit(text)}
            onSave={() => void store.save()}
          />
        </section>
      </div>
      <CompilerProblems issues={store.issues} onSelect={(path) => void store.select(path)} />
    </div>
  );
});
