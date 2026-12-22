import { observer } from "mobx-react-lite";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { graphStore } from "@/stores/graph-store";
import { projectStore } from "@/stores/project-store";
import { runStore } from "@/stores/run-store";
import { hostStatus } from "@/stores/host-status";

// Blocking pre-run review. One agent at a time. The run starts only after the checkbox.

export const RunReviewSheet = observer(function RunReviewSheet({
  onConfirm,
  onCancel,
}: {
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const nodes = graphStore.nodesList;
  const file = projectStore.graphFile ?? graphStore.name;
  const liveOk = runStore.liveAvailable;
  const transport = runStore.reviewTransport;
  const approved = runStore.approved;
  const empty = nodes.length === 0;
  const confirmDisabled = empty || !approved || (transport === "live" && !liveOk);
  const confirmLabel = empty
    ? "Add an agent before running"
    : nodes.length === 1
      ? "Run 1 agent"
      : `Run ${nodes.length} agents`;
  const missing =
    transport === "live"
      ? nodes.filter((node) => {
          const status = hostStatus.harnessStatus[node.agent];
          return status !== undefined && !status.found;
        })
      : [];

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (document.querySelector('[data-testid="command-palette-input"]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onCancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onCancel]);

  return (
    <div data-testid="run-review" className="absolute inset-0 z-40 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/40" aria-hidden />
      <div
        role="dialog"
        aria-labelledby="run-review-title"
        className="relative z-10 flex max-h-[min(640px,90vh)] w-[min(560px,92vw)] flex-col gap-3 overflow-auto rounded-xl border bg-card p-4 text-card-foreground shadow-lg"
      >
        <h2 id="run-review-title" className="text-[15px] font-semibold">
          {`Run review — ${file} · v${graphStore.authoredVersion}`}
        </h2>

        <div className="flex gap-2">
          <button
            type="button"
            data-testid="transport-mock"
            aria-pressed={transport === "mock"}
            className="rounded-full border px-3 py-1 text-[12px]"
            onClick={() => runStore.setReviewTransport("mock")}
          >
            Mock
          </button>
          <button
            type="button"
            data-testid="transport-live"
            aria-pressed={transport === "live"}
            disabled={!liveOk}
            className="rounded-full border px-3 py-1 text-[12px] disabled:opacity-40"
            onClick={() => runStore.setReviewTransport("live")}
          >
            Live
          </button>
        </div>

        <div className="rounded-lg border p-3">
          <div className="mb-1 text-[11px] uppercase tracking-[0.06em] text-muted-foreground">Agents</div>
          {empty ? (
            <p>The canvas has no agents.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {nodes.map((node) => (
                <li key={node.id}>
                  <div className="text-[13px]">{`${node.label} · ${node.md} · ${node.agent}`}</div>
                  {node.purpose !== "" && <div className="text-[12px] text-muted-foreground">{node.purpose}</div>}
                </li>
              ))}
            </ul>
          )}
        </div>

        <p className="text-[13px]">
          {transport === "live"
            ? "This opens the harness terminals. The run does not finish on its own."
            : "This plays the fixture."}
        </p>

        {!liveOk && (
          <p data-testid="review-live-unavailable" className="text-[12px] text-muted-foreground">
            Live is unavailable: install a supported harness CLI or set `ULTRA_LIVE_CLI`.
          </p>
        )}

        {missing.length > 0 && (
          <p
            data-testid="review-missing-harness"
            className="rounded-lg border border-status-orange/50 p-3 text-[12px] text-status-orange"
          >
            {`Missing harness: ${[...new Set(missing.map((node) => `${node.agent} (${hostStatus.harnessStatus[node.agent]?.binary ?? node.agent})`))].join(", ")}. The run fails when it reaches that agent.`}
          </p>
        )}

        <div className="rounded-lg border p-3 text-[13px]">
          <div className="mb-1 text-[11px] uppercase tracking-[0.06em] text-muted-foreground">Limits</div>
          <ul className="list-disc pl-4">
            <li>retry ≤ 2</li>
            <li>isolated copy</li>
            <li>original project not mutated</li>
            <li>a live harness ends when the operator quits it</li>
          </ul>
        </div>

        <p className="rounded-lg border p-3 text-[13px]">
          Who places a call — the agent, or an orchestrator — is not decided yet.
        </p>

        <label className="flex items-center gap-2 text-[13px]">
          <input
            data-testid="run-review-approve"
            type="checkbox"
            checked={approved}
            onChange={(event) => runStore.setApproved(event.target.checked)}
          />
          review complete — start this run
        </label>

        <div className="flex items-center justify-end gap-2">
          {!empty && !approved && (
            <span className="mr-auto text-[12px] text-muted-foreground">approve the reviewed run to enable Run.</span>
          )}
          <Button type="button" variant="secondary" data-testid="run-review-cancel" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" data-testid="run-review-confirm" disabled={confirmDisabled} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
});
