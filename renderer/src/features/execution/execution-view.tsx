import { useEffect, useState } from "react";
import { observer } from "mobx-react-lite";
import { ptyStore, type PtySessionView } from "@/stores/pty-store";
import { runStore } from "@/stores/run-store";
import { getTerminalPool } from "./terminal-pool";
import { TerminalView } from "./terminal-view";

/**
 * Execution. One tab per agent that has started. xterm mounts only for the
 * visible live session — never for a mock row, a queued agent, or a skipped one.
 */

function dataState(status: string): string {
  if (status === "running") return "running";
  if (status === "ok") return "completed";
  if (status === "failed") return "failed";
  if (status === "killed") return "killed";
  return status;
}

function sessionFor(nodeId: string, runId: string | null): PtySessionView | undefined {
  const matches = ptyStore.ordered.filter(
    (session) => session.nodeId === nodeId && (runId === null || session.runId === runId),
  );
  return matches.at(-1);
}

export const ExecutionView = observer(function ExecutionView() {
  ptyStore.init();
  getTerminalPool().init();
  const tabs = runStore.rows.filter((row) => row.status !== "queued" && row.status !== "skipped");
  const waitingId = runStore.rows.find((row) => row.status === "running")?.id ?? null;
  const [picked, setPicked] = useState<string | null>(null);

  useEffect(() => {
    if (waitingId) setPicked(waitingId);
  }, [waitingId]);

  const selectedId = tabs.some((row) => row.id === picked) ? picked : (tabs[0]?.id ?? null);
  const selected = tabs.find((row) => row.id === selectedId);
  const session =
    selected && runStore.transport === "live" ? sessionFor(selected.id, runStore.currentRunId) : undefined;
  const waiting = selected?.status === "running";

  if (!selected) {
    return (
      <div
        data-testid="execution-empty"
        className="flex h-full flex-col items-center justify-center gap-1.5 px-8 text-center"
      >
        <p className="text-[11px] uppercase tracking-[0.06em] text-muted-foreground">Execution</p>
        <h3 className="text-[15px] font-semibold text-foreground">No harness running</h3>
        <p className="max-w-sm text-[13px] text-muted-foreground">
          Start a live run to watch each agent work in its own terminal.
        </p>
      </div>
    );
  }

  const note = waiting
    ? runStore.transport === "live"
      ? "Quit with /exit to complete this agent."
      : "This mock is playing the fixture. /exit completes a live harness."
    : "This transcript is kept. The agent is not waiting.";

  return (
    <div className="flex h-full flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center gap-2">
        {tabs.map((row) => {
          const pty = runStore.transport === "live" ? sessionFor(row.id, runStore.currentRunId) : undefined;
          return (
            <button
              key={row.id}
              type="button"
              data-testid={`session-tab-${row.id}`}
              data-state={dataState(row.status)}
              {...(pty ? { "data-pty": pty.sessionId } : {})}
              onClick={() => setPicked(row.id)}
              className={`rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wide ${row.id === selected.id ? "bg-accent-ink/10" : ""}`}
            >
              {`${row.label} · ${row.agent}`}
            </button>
          );
        })}
      </div>

      <div className="min-h-0 flex-1">
        {session ? (
          waiting ? (
            <TerminalView key={session.sessionId} sessionId={session.sessionId} />
          ) : (
            <pre
              data-testid="term-screen"
              className="h-full overflow-auto whitespace-pre-wrap rounded-lg border bg-background p-3 font-mono text-[12px]"
            >
              {getTerminalPool().snapshotOf(session.sessionId) || selected.body || "The harness session finished."}
            </pre>
          )
        ) : (
          <pre
            data-testid="term-mock"
            className="h-full overflow-auto whitespace-pre-wrap rounded-lg border bg-background p-3 font-mono text-[12px]"
          >
            {[selected.body, runStore.echoes[selected.id]].filter((part) => part && part !== "").join("\n")}
          </pre>
        )}
      </div>

      <p data-testid="term-note" className="text-[11px] text-muted-foreground">
        {note}
      </p>
      {waiting && (
        <form
          data-testid="term-form"
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const input = event.currentTarget.elements.namedItem("line");
            const line = input instanceof HTMLInputElement ? input.value : "";
            if (line === "") return;
            if (runStore.transport === "live" && session) {
              window.ultra?.pty?.write(session.sessionId, new TextEncoder().encode(`${line}\r`));
            } else if (runStore.transport === "mock") {
              runStore.appendEcho(selected.id, line);
            }
            if (input instanceof HTMLInputElement) input.value = "";
          }}
        >
          <input
            data-testid="term-line"
            name="line"
            className="min-w-0 flex-1 rounded border bg-background px-2 py-1 font-mono text-[12px]"
            autoComplete="off"
          />
        </form>
      )}
    </div>
  );
});
