import { observer } from "mobx-react-lite";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Combobox } from "@/components/ui/combobox";
import { cn } from "@/lib/utils";
import { runStore } from "@/stores/run-store";
import { statusWord } from "@/stores/run-rows";

// One row per agent. Not an event table. Replay is mock only.
export const TimelineView = observer(function TimelineView() {
  const rows = runStore.rows;
  const focus = rows.find((row) => row.id === runStore.focusId) ?? rows[0];
  const live = runStore.transport === "live";
  const [replayChoice, setReplayChoice] = useState<string | null>(null);
  const replayValue = replayChoice ?? runStore.replayFrom ?? focus?.id ?? "";
  const replayName = rows.find((row) => row.id === (replayChoice ?? runStore.replayFrom))?.label;
  const showReplay = rows.length > 0 && runStore.phase !== "review";

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="text-[16px] font-semibold tracking-tight text-foreground">Timeline</h2>
          <p className="mt-0.5 text-[11.5px] text-muted-foreground">Each agent's handoff in order.</p>
        </div>
        {rows.length > 0 && (
          <span data-testid="tl-count" className="text-[12px] text-muted-foreground">
            {`${rows.length} ${rows.length === 1 ? "agent" : "agents"}`}
          </span>
        )}
      </div>

      {rows.length === 0 ? (
        <p
          data-testid="tl-empty"
          className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-[13px] text-muted-foreground"
        >
          {runStore.reviewOpen ? "Waiting for review." : "No run yet. Press Run…"}
        </p>
      ) : (
        <div className="flex min-h-0 flex-1 gap-4">
          <div data-testid="timeline-rows" className="flex min-w-0 flex-1 flex-col gap-2 overflow-auto">
            {rows.map((row) => {
              const active = row.id === focus?.id;
              return (
                <button
                  key={row.id}
                  type="button"
                  data-testid={`handoff-row-${row.id}`}
                  aria-current={active ? "true" : undefined}
                  onClick={() => runStore.setFocus(row.id)}
                  className={cn(
                    "rounded-xl border px-3 py-2.5 text-left shadow-card transition-colors",
                    active
                      ? "border-accent-ink/45 bg-accent-soft/40"
                      : "border-border bg-card hover:border-ring/35 hover:bg-secondary/40",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13px] font-medium text-foreground">{row.label}</span>
                    <span
                      data-testid={`chip-${row.id}`}
                      data-status={row.status}
                      className={cn(
                        "shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium",
                        row.status === "ok"
                          ? "border-status-green/40 bg-status-green/10 text-status-green"
                          : row.status === "failed"
                            ? "border-destructive/40 bg-destructive/10 text-destructive"
                            : row.status === "running"
                              ? "border-accent-ink/40 bg-accent-soft text-accent-ink"
                              : "border-border bg-secondary/40 text-muted-foreground",
                      )}
                    >
                      {statusWord(row.status)}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[10.5px] text-muted-foreground">
                    {row.md} · {row.agent}
                  </div>
                  <div className="mt-1 truncate text-[12px] text-foreground/85">{row.sentence}</div>
                </button>
              );
            })}
          </div>
          {focus && (
            <div className="w-[min(360px,40%)] overflow-auto rounded-xl border border-border bg-card p-3 shadow-card">
              <div className="flex items-center gap-2">
                <h3 className="truncate text-[12.5px] font-semibold text-foreground">{focus.label}</h3>
                <Badge variant="outline" className="text-[10px] font-normal">
                  {focus.agent}
                </Badge>
              </div>
              <p data-testid="tl-detail-sentence" className="mt-2 text-[13px] font-medium text-foreground">
                {focus.sentence}
              </p>
              <pre
                data-testid="tl-detail-body"
                className="mt-2 whitespace-pre-wrap rounded-lg border border-border bg-code p-2.5 font-mono text-[11.5px] leading-relaxed text-muted-foreground"
              >
                {focus.body}
              </pre>
            </div>
          )}
        </div>
      )}

      {showReplay && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <label className="text-[12px] font-medium text-foreground" htmlFor="replay-from">
            Replay from
          </label>
          <Combobox
            id="replay-from"
            data-testid="replay-from"
            aria-label="Replay from"
            value={replayValue}
            onChange={(next) => {
              setReplayChoice(next);
              runStore.setFocus(next);
            }}
            options={rows.map((row) => ({
              value: row.id,
              label: row.label,
              description: `${row.md} · ${row.agent}`,
            }))}
            disabled={live}
            placeholder="Choose an agent…"
            compact
            className="w-56"
          />
          <button
            type="button"
            data-testid="replay-go"
            disabled={live}
            className="rounded-full border border-border bg-card px-3 py-1 text-[12px] font-medium text-foreground transition-colors hover:bg-secondary disabled:opacity-40"
            onClick={() => runStore.replay(replayValue || focus?.id || "")}
          >
            Replay
          </button>
          <p data-testid="replay-note" className="text-[11.5px] text-muted-foreground">
            {live
              ? "A live run has no checkpoint to restart from."
              : replayName
                ? `Replaying from ${replayName}. Agents after ${replayName} have not started.`
                : "Mock fixture only. A live run has no checkpoint to restart from."}
          </p>
        </div>
      )}
    </div>
  );
});
