import { useEffect, useRef, useState } from "react";
import { observer } from "mobx-react-lite";
import { Button } from "@/components/ui/button";
import { QuestionForm, SurfaceRenderer } from "@/features/generative";
import type { UiSurfaceSpecT } from "@shared/contracts/generative-ui";
import type { WorkflowArtifactContentT } from "@shared/contracts/workflow-ipc";
import { generativeUiStore } from "@/stores/generative-ui-store";
import { workflowStore } from "@/stores/workflow-store";

function collectArtifacts(spec: UiSurfaceSpecT): string[] {
  const names = new Set<string>();
  const take = (value: unknown): void => {
    if (typeof value === "string" && value.length > 0) names.add(value);
  };
  for (const element of Object.values(spec.elements)) {
    const props = element.props;
    if (props === undefined) continue;
    take(props.artifact);
    take(props.before);
    take(props.after);
    if (Array.isArray(props.images)) {
      for (const item of props.images) {
        if (item !== null && typeof item === "object") {
          take((item as Record<string, unknown>).artifact);
        }
      }
    }
    if (Array.isArray(props.items)) {
      for (const item of props.items) {
        if (item !== null && typeof item === "object") {
          take((item as Record<string, unknown>).artifact);
        }
      }
    }
  }
  return [...names];
}

function resolvedArtifact(
  content: WorkflowArtifactContentT | "loading" | { error: string } | undefined,
): { mediaType: string; text?: string; base64?: string } | undefined {
  if (content === undefined || content === "loading") return undefined;
  if ("error" in content) return undefined;
  return {
    mediaType: content.mediaType,
    ...(content.text === undefined ? {} : { text: content.text }),
    ...(content.base64 === undefined ? {} : { base64: content.base64 }),
  };
}

/** App-wide host overlay for ask_user questions and declarative UI surfaces
 *  requested by a running harness. Requests arrive over preload; answers go back
 *  to main/run-host, never directly to a harness. */
export const GenerativeUiOverlay = observer(function GenerativeUiOverlay() {
  const [selectedSurface, setSelectedSurface] = useState(0);
  const [prefetched, setPrefetched] = useState(false);

  useEffect(() => {
    generativeUiStore.attach();
  }, []);

  const ask = generativeUiStore.activeAsk;
  const surfaces = generativeUiStore.activeSurfaces;
  const active = surfaces.length === 0 ? null : (surfaces[Math.min(selectedSurface, surfaces.length - 1)] ?? null);

  const askDialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (ask === null) return;
    previousFocusRef.current =
      typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const timer = setTimeout(() => {
      const focusable = askDialogRef.current?.querySelector<HTMLElement>(
        "input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled])",
      );
      focusable?.focus();
    }, 0);
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        generativeUiStore.dismissAsk();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
      const previous = previousFocusRef.current;
      if (previous !== null && previous.isConnected) previous.focus();
    };
  }, [ask?.reqId]);

  useEffect(() => {
    if (ask !== null || active === null) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        generativeUiStore.dismissSurface(active.surfaceId);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ask, active?.surfaceId]);

  useEffect(() => {
    if (surfaces.length === 0) {
      setSelectedSurface(0);
      return;
    }
    setSelectedSurface((current) => Math.min(current, surfaces.length - 1));
  }, [surfaces.length]);

  useEffect(() => {
    if (active === null || workflowStore.activeRunId === null) {
      setPrefetched(true);
      return;
    }
    let live = true;
    setPrefetched(false);
    const runId = workflowStore.activeRunId;
    const names = collectArtifacts(active.spec);
    void Promise.all(names.map((name) => workflowStore.loadArtifact(runId, name)))
      .then(() => {
        if (live) setPrefetched(true);
      })
      .catch(() => {
        if (live) setPrefetched(true);
      });
    return () => {
      live = false;
    };
  }, [active?.surfaceId, active?.revision, active?.spec, workflowStore.activeRunId]);

  const resolveArtifact = (name: string) => {
    const runId = workflowStore.activeRunId;
    if (runId === null) return undefined;
    return resolvedArtifact(workflowStore.artifact(runId, name));
  };

  return (
    <>
      {ask !== null ? (
        <div
          ref={askDialogRef}
          data-testid="ui-ask-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={ask.input.title}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6 backdrop-blur-[2px]"
        >
          <div className="max-h-[88vh] w-full max-w-[620px] overflow-auto">
            <QuestionForm
              key={ask.reqId}
              fields={ask.input.fields}
              title={ask.input.title}
              description={ask.input.description}
              submitLabel="Send answers"
              cancelLabel="Dismiss"
              onSubmit={(values) => generativeUiStore.submitAsk(values)}
              onCancel={() => generativeUiStore.dismissAsk()}
            />
          </div>
        </div>
      ) : null}

      {active !== null ? (
        <aside
          data-testid="ui-surface-overlay"
          aria-label={active.spec.title}
          className="fixed top-[64px] right-4 bottom-4 z-40 flex w-[min(480px,calc(100vw-32px))] flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
        >
          <header className="flex shrink-0 items-center gap-2 border-b border-border bg-card px-3 py-2.5">
            <h2 className="min-w-0 flex-1 truncate text-[12.5px] font-semibold">{active.spec.title}</h2>
            {surfaces.length > 1 ? (
              <div className="flex items-center gap-1" role="tablist" aria-label="Open UI surfaces">
                {surfaces.map((surface, index) => (
                  <button
                    key={surface.surfaceId}
                    type="button"
                    role="tab"
                    aria-label={surface.spec.title}
                    aria-selected={surface.surfaceId === active.surfaceId}
                    onClick={() => setSelectedSurface(index)}
                    className={`rounded px-1.5 py-0.5 text-[10.5px] ${surface.surfaceId === active.surfaceId ? "bg-accent-soft text-accent-ink" : "text-muted-foreground hover:bg-secondary"}`}
                  >
                    {index + 1}
                  </button>
                ))}
              </div>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label="Close UI panel"
              data-testid="ui-surface-close"
              onClick={() => generativeUiStore.dismissSurface(active.surfaceId)}
            >
              Close
            </Button>
          </header>
          <div className="min-h-0 flex-1 overflow-auto p-3">
            {prefetched ? (
              <SurfaceRenderer
                key={`${active.surfaceId}:${active.revision}`}
                spec={active.spec}
                surfaceId={active.surfaceId}
                onAction={(action, values) => generativeUiStore.dispatchSurfaceAction(active.surfaceId, action, values)}
                resolveArtifact={resolveArtifact}
                showHeader={false}
              />
            ) : (
              <div
                role="status"
                className="flex items-center justify-center gap-2 py-8 text-[12px] text-muted-foreground"
              >
                Loading interface…
              </div>
            )}
          </div>
          <footer className="shrink-0 border-t border-border px-3 py-2 text-[10.5px] text-muted-foreground">
            This interface was generated for the current run. Closing it returns control to the workflow.
          </footer>
        </aside>
      ) : null}
    </>
  );
});
