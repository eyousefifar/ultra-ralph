# Runs

Audience: an implementation agent. Read `00-architecture.md`, `02-graph.md`, and `03-studio.md`.

Visual contract: `#review`, `#handoff`, and `#exec-live` / `#term-form` in `design/ui/index.html`. Behavior: `setPhase`, `runRows`, `fixtureRows`, `liveRows`, `renderTimeline`, `renderExecution`, `renderReview` in `design/ui/app.js`. Fixture copy: `ULTRA.handoff` and `ULTRA.phases` in `design/ui/data.js`.

`docs/platform/pty-engine.md` sections 1–3, 5, and 7 bind. Section 4 does not. `docs/platform/terminal-ui.md` binds.

## Contract

Review

- Title `Run review — ${file} · v${authoredVersion}`.
- Mock and Live are an explicit choice. Mock is the default. Live is disabled when no CLI route is configured (`ultra:live-config`).
- Agents in canvas `order`: `Name · file · harness` and the purpose line. Empty canvas: "The canvas has no agents." Confirm is disabled and reads "Add an agent before running."
- Mock copy: "This plays the fixture." Live copy: "This opens the harness terminals. The run does not finish on its own."
- Limits: retry ≤ 2, isolated copy, original project not mutated, a live harness ends when the operator quits it.
- Flow card includes: "Who places a call — the agent, or an orchestrator — is not decided yet."
- Checkbox "review complete — start this run" starts cleared each time review is entered. Confirm label is `Run N agents` (singular at 1). Unchecked confirm stays disabled.
- No token budget, context packs, tool-rights list, compiled-prompt dump, or retained-diff Apply.

Timeline

- One row per agent: name, `file · harness`, sentence. A detail pane shows the sentence and the body.
- Chips use these words: `ok` done, `running` waiting, `failed` failed, `skipped` did not run, `killed` stopped, `queued` has not started.
- Count is "N agents". Never "dropped 0".
- Empty: "No run yet. Press Run…" or, while review is open, "Waiting for review."
- Focus the waiting agent, else the failed one, else the skipped one, else the first.
- Replay picks an agent and restarts the mock from there. Earlier agents keep the fixture handoff. The chosen agent is waiting. Later agents have not started. Replay is disabled for live runs, with the note "A live run has no checkpoint to restart from."
- Checker failed is a mock fixture: Checker failed, Publish skipped and absent from Execution. It is not inferred from a live `/exit`.

Execution

- A tab for every agent that is not `queued` and not `skipped`. Publish on checker-failed has no terminal.
- The input is shown only while the selected agent is waiting.
- Waiting live note: "Quit with /exit to complete this agent." Waiting mock note: "This mock is playing the fixture. /exit completes a live harness." Settled note: "This transcript is kept. The agent is not waiting."
- Typing while waiting appends to that transcript and does not advance the run.
- `/exit` advances only a live waiting agent.

Schedule

- One waiting agent. Canvas `order` is the order. No fan-out and no ready-set.
- Confirm mock: phase `running`, transport `mock`, go to Timeline, play the fixture. Do not spawn a PTY.
- Confirm live: spawn only `order[0]`, go to Execution. The run does not finish on its own.
- `/exit` on the waiting live PTY (clean quit) marks that agent done and spawns the next. Past the end, phase is `finished` and the transcripts stay.
- Stop while live kills the waiting PTY, marks it stopped, and does not start the rest. The button returns to Run.
- Stop while mock shows the cancelled fixture: the waiting agent is stopped, later agents have not started.
- A non-zero exit, or an exit before the harness produced any output, fails that agent. A missing binary fails it with `The route is missing for <agent>. Nothing was written.` The host may retry that agent at most twice. That retry is not a checker loop and it does not skip a downstream agent.
- Nothing writes the run into Memory.

Live handoff, because there is no artifact file:

- Sentence: the last meaningful transcript line after stripping CSI/OSC/DCS and non-newline controls, trimmed, at most 120 characters.
- Body: the cleaned tail, bounded by the ring below.
- A full-screen TUI (alternate buffer or screen clears) has no line transcript. The row says `harness session finished`; Execution keeps the last rendered xterm screen snapshot so a settled tab is not blank after the TUI exits.
- Mock rows use `ULTRA.handoff` and the phase overrides. They do not parse a PTY.

## Current code

The engine in `app/src/shared/run-host/run-engine.ts` scores gates, emits `gate-eval`, re-invokes a critique worker, skips `gates[].blocks`, and refuses replay that would bypass a gate. Live start refuses graphs that have gates (`app/src/run-host/main.ts`). Delete that behavior.

Ports, `field-map`, `branch` `when`, fan-in reduce, and "join node-log lines into the next payload" (`completeAgent`, `inputsForNode`) decide a caller. They are removed. Do not replace them with a bus call.

`pty-driver.ts` completes on a clean process exit after output. The sentinel, `ultra-output.md`, and `ultra_report` completion paths are removed. Keep spawn, bracketed paste, the quiet ready-gate, echo check, and kill.

`timeline-view.tsx` and `log-table.tsx` are an event table with `dropped N`. Replace the table. `replay-eligibility.ts` filters gate bypass. Replace it with "any agent, mock only".

`run-review-sheet.tsx` takes budgets, gates, packs, compiled prompts, and a checkpoint note. Replace those props. `run-review-flow.ts` starts live whenever `liveAvailable`. It must start the transport the sheet selected.

`run-store.ts` retains a workspace and applies a diff. Remove `applyWorkspace` and the Apply control. Keep the isolated copy.

## State

```ts
type Phase = 'idle' | 'review' | 'running' | 'checker-failed' | 'cancelled' | 'finished'
type Transport = 'mock' | 'live'
type Live = { order: string[]; at: number | null; done: Record<string, true>; killed: string | null }
```

`at` is the waiting agent. `null` means nobody is waiting.

`setPhase(phase, { keepTransport })` clears replay. Without `keepTransport` it clears transport to mock, the live index, echoes, and timeline focus. The prototype bar does not exist in the app. Phases change only from Run, confirm, `/exit`, Stop, and the mock player reaching a fixture outcome.

Opening review remembers the phase to restore and clears the checkbox only when review was not already open. Leaving Graph hides the sheet and does not clear the checkbox (`01-shell.md`).

Confirm sends `ultra:run-start` with `{ graphPath, approved: true, transport }`. Main refuses `approved !== true`. The renderer does not send a `GraphDef`.

## Backend

`run-host` loads the `CanvasGraph` from the isolated copy.

- Prompt for an agent is the Studio final form of the pinned frozen version (`03-studio.md`). No skill directory is materialized.
- An env CLI route still spawns one PTY in that workspace. The prompt is the final form, delivered by bracketed paste. Do not put the previous agent's transcript in the prompt.
- With no env route, an installed harness binary launches its TUI in the same PTY. The prompt is delivered by bracketed paste; completion is the process exit after output.
- Completion of that paste path is the PTY's exit. Code 0 after the harness produced output completes the agent. Then spawn `order[at + 1]` if any.
- The operator types `/exit` into the waiting terminal. The app does not scan the screen for a sentinel. The harness CLI's own quit is the completion.
- Chat, Studio, and Memory use the headless protocol turns (`droid exec`, `grok agent stdio`, Codex/Claude/Gemini stream clients). Those turns do not create graph PTYs.
- The next agent starts only after the current driver reports the turn finished. Each agent gets its own pinned prompt.
- Stop sends the existing kill (`\x03`, 500 ms, process-group SIGTERM, SIGKILL, 2 s cap) to the waiting session only.
- Retry: on failure, spawn the same agent again, up to 2 retries (3 starts total, the current `MAX_ATTEMPTS` number). Exhausted failure ends the run as `failed` on that agent and `queued` on the rest. It does not skip to the next agent. The review Limits line stays "retry ≤ 2".
- Mock player emits handoff rows on a short timer. It does not open a PTY. Checker-failed is a script in `app/fixtures/`, not a score.

Session model to keep (`pty-registry.ts`):

- Sessions live in `run-host`, keyed by generation token, with a 4 MB ring.
- Attach replays the ring. Only the newest token installs the sink.
- `killAll` at settle reaps process groups and keeps records so a later visit still replays.
- `reset` drops rings at the next run start.
- Bytes on `ultra:pty:data` as `Uint8Array`. Metadata on `ultra:pty`. Do not merge them into `ultra:event`.
- Ack every 16 run-status events. PTY acks stay on the byte channel, every 8 KB.

Isolated workspace (`project-workspace.ts`): working-tree copy, skip `node_modules`, destination must not contain the project, original not mutated. Keep the tests.

Remove `ultra:apply-workspace`, `retain-record.ts`, and `userData/ultra-retain.json`.

Run summaries in prefs (`00-architecture.md`): id, graph path, transport, phase, startedAt, finishedAt, per-agent status and sentence. Cap 20 per graph. Not the transcript ring. Rings die with the process.

## UI

Review sheet fields: transport segment, agent list, mode copy, limits, flow sentence, checkbox, confirm, cancel. Delete every other block in `run-review-sheet.tsx`.

Timeline: a list of buttons plus a detail pane. Not a virtualized event table. Five rows do not need virtualization. Status chips are the words above.

Execution:

- `execution-view.tsx` lists agents from `runRows()`, not every PTY that ever existed.
- Mount one `TerminalView` for the visible live tab. Hidden settled tabs are buttons. Opening one attaches and replays the ring.
- Do not construct xterm for `queued` or `skipped` agents, or for a mock fixture. Mock transcripts are text.
- The form's submit writes to the PTY only when that tab is the waiting live agent. `/exit` is just that write. The driver observes process exit. Do not special-case the four characters in the renderer beyond focusing the next tab after the status event.
- `getTerminalPool()` initializes when `ExecutionView` mounts. The byte channel subscription starts there; the run-host ring replays anything recorded before the tab opened. Do not initialize xterm for a surface that is not mounted.

Mock confirm navigates to Timeline. Live confirm navigates to Execution. Navigation is the shell callback from `01-shell.md`, not a second router.

## Libraries

Keep `@lydell/node-pty`, `@xterm/xterm` 6, `@xterm/addon-fit`, `webgl`, `unicode11`, `serialize`, `web-links`. Versions stay pinned together.

Do not add a terminal library. Do not add a log virtualizer for the handoff list. `@tanstack/react-virtual` stays in the repo for Memory and is not required here.

## Performance

- One `Terminal` per open live session, never in React state. StrictMode-safe dispose stays.
- WebGL only on the visible terminal, at most 3 context-loss retries, then DOM.
- Scrollback 10_000. Do not `term.write` unbounded. xterm throws near a 50 MB watermark.
- Fit debounce 32 ms.
- The old 256-line log window and `dropped` counter were for the NDJSON firehose. The handoff list does not need them. PTY byte acks stay.
- `backgroundThrottling: false` and the power blocker stay, or a hidden window stalls acks and the PTY sits at XOFF.

## Fixtures and tests

Replace gate and usage scripts with handoff rows (sentence, body, status):

- `app/fixtures/graph-run.json` becomes the happy mock: Source done, then each next agent waiting, then all done.
- `checker-failed.json` is the checker-failed fixture: Publish `skipped`.
- `finished.json` is the finished fixture.
- `fanout-run.json` and burst usage fixtures leave. A slow one-agent fixture may stay.

Delete or rewrite the suites that assert gates, ports, fan-out, usage pills, sentinel completion, or Apply:

- `run-engine.gates.test.ts`, `run-engine.gates.regressions.test.ts`, `run-engine.critique.test.ts`, `run-engine.reduce.test.ts`, `run-engine.fanout.test.ts`, `run-engine.branch.test.ts`, `run-engine.payload.test.ts`, `run-engine.schema.test.ts`, `graph-gates.test.ts`
- `run-engine.external.test.ts` (bus emit)
- `mock-player.test.ts`, `run-store.ingest.test.ts`, `run-store.replay.test.ts`
- `run-review-support.test.ts`, `run-review-sheet.test.tsx`
- `log-table.test.tsx`, `timeline-view.test.tsx`, `replay-eligibility.test.ts`
- `pty-driver.test.ts` sentinel and `ultra-output.md` cases. Keep spawn, paste, kill, ring.
- `workspace-diff.test.ts`. Keep `project-workspace.test.ts`.
- `app/e2e/gate.spec.ts`
- `app/e2e/mock-run.spec.ts` — Timeline rows, checker-failed hides Publish, replay is mock-only
- `app/e2e/pty.spec.ts` — keep visibility, echo, tab round-trip, cancel reap. Add `/exit` advances one agent and does not fail Checker. Stop kills only the waiting agent. Skipped agents never get an xterm.
- `app/e2e/z-run.spec.ts` may keep a real TUI quit. It must not assert `ultra-output.md`.

`README.md` "Live mode — current limits" describes the protocol this PR removes. Update that section in the same PR so the next agent does not follow it.

This PR also removes `GraphDef` ports, reduce, gates, and edge kinds from `app/src/shared/contracts/graph.ts`, and the tests that build them. The canvas file from `02-graph.md` is the only graph schema.

## Do not

- Do not write `ultra-output.md` or scan for `@@ULTRA:DONE@@`.
- Do not pipe one agent's transcript into the next prompt.
- Do not add a caller, a bus tool, or a payload pipe between agents.
- Do not record the run as a memory fact.
- Do not auto-fail Checker on `/exit`.
- Do not offer replay on a live run.
- Do not mount xterm for a mock row or a skipped agent.
