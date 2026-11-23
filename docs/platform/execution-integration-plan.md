# Execution Integration Plan — live PTY terminals for agent runs

> The PTY stack this plan shipped still stands (`pty-engine.md`, `terminal-ui.md`). Phase D completion (`ultra-output.md`, `@@ULTRA:DONE@@`, live gates) does not. The contract is `docs/implementation/04-runs.md`.

> Roadmap for the feature this research serves: agents run **visibly** — an execution tab and
> pop-out windows in the app, PTY-driven, with the existing typed run engine still owning gates,
> reviews and replay. **Phases A–C are SHIPPED** (see "Slice status" below); Phase D (real
> detection adapters) is the next round. Scope/decisions in [pty-engine.md](pty-engine.md) and
> [terminal-ui.md](terminal-ui.md); history in
> [../learnings/tauri-variant-retro.md](../learnings/tauri-variant-retro.md).

## Slice status — shipped (2026-10-06)

Locked decisions (with the operator):
1. **Interactive IS the live mode.** `mode: 'live'` spawns each agent node's harness inside a
   real PTY (`pty-driver.ts`). No per-run toggle. (The retired NDJSON `cli-driver.ts` — no
   production caller, no real CLI ever spoke the protocol — was deleted in the 2026-10-11
   audit; its process laws live on, unit-tested, in `pty-registry.ts`.)
2. **Gates are refused in live runs** ("interactive live runs do not support gates yet") until
   checker verdicts can be extracted — the review sheet blocks confirm early; mock fixtures keep
   the full gate/refine loop.
3. **Slice completion**: the `@@ULTRA:DONE@@` sentinel (fakes) or a clean process exit after
   output was observed (the operator quits the harness when it is done). Early exit = failure.
4. **Output protocol**: the driver appends a short disclosed suffix asking the harness to write
   its final answer to `ultra-output.md` in its workspace; that file IS the node payload
   (fail-closed when missing). node-log events carry ONLY the payload (the engine joins logs
   into the downstream input — diagnostics ride session state instead).
5. **Sessions outlive the run's windows**: ring replay on every attach; records survive run
   settle (transcript inspection) until the next run resets them.

Where the code landed:
- run-host: `pty-registry.ts` (sessions, ring, XON/XOFF watermarks, graceful-first kill),
  `pty-dispatch.ts` (DECSET `?2004` tracker, sanitizer, ready-gate, echo-verified paste),
  `pty-driver.ts` (RunDriver), wired in `main.ts` (live path + gates refusal).
- contracts/IPC: `contracts/pty.ts` (`ultra:pty` + `ultra:pty:data`, `Uint8Array` chunks, no
  base64), main is a pure relay with a session-roster snapshot for reload replay, preload
  exposes `window.ultra.pty`, keep-alive (`powerSaveBlocker`, `backgroundThrottling: false`).
- renderer: `features/execution/` (`terminal-pool.ts`, `terminal-view.tsx`,
  `execution-view.tsx`), `stores/pty-store.ts` (metadata only — bytes bypass MobX), the
  `execution` tab (tab-ids → shell-layout → rail-glyph → empty-state), review-sheet disclosure
  + gates refusal.
- tests: unit (`pty-registry/pty-dispatch/pty-driver.test.ts`) against REAL PTYs; e2e
  (`e2e/pty.spec.ts`: visibility, prompt echo, [y/n] answered through the terminal, tab
  round-trip ring replay, cancel reaping, gates refusal; `e2e/live.spec.ts` migrated from the
  NDJSON wrappers to PTY fakes). Note: PTY tests must run under REAL Node — Bun (this machine's
  `node` shim) silently delivers no pty data (pty-engine.md §7).

## Current seams this plugs into

| Seam | File | Role in the feature |
|---|---|---|
| Driver contract | `app/src/shared/run-host/run-engine-types.ts` (`RunDriver`) | `pty-driver` implements the same interface alongside `cli-driver.ts` — the engine stays unaware of transport. |
| CLI resolution | `app/src/run-host/live-routing.ts` (`ULTRA_LIVE_CLI*`) | Reused verbatim to resolve harness binaries (now the real interactive CLIs). |
| Event firehose | `ultra:event` + `run-host-replay.ts` | Terminal bytes get a dedicated ordered channel (`ultra:pty:data`) with the same replay-on-retarget discipline; control events (state, exit) ride the `ultra:pty` metadata channel. |
| Process law | `pty-registry.ts` group-kill (`\x03` → grace → SIGTERM → SIGKILL → wait, capped exit wait) | The only process law in the tree since the 2026-10-11 audit removed the unused `cli-driver.ts`. |
| Run surface | `features/timeline/` (`timeline-view`, `log-table`) | Execution tab siblings them: live terminal per running node, session chips mirror `status-chips.tsx` colors. |
| Shell chrome | `components/shell/` (52 px TitleBar tabs, IconRail) | Pop-out windows (next round) reuse the window label routing idea: `agent-<sessionId>` windows render the same `TerminalView` bound by session. |
| Testing | `e2e/fixtures.ts` (fakes via `ULTRA_LIVE_CLI_*`), vitest co-located suites | Fakes speak PTY (`e2e/pty-fakes.ts`, `fixtures/fake-*.sh`); buffer assertions via the dev-only term-text hook. |

## Phases

### Phase A — PTY driver core (run-host only, no UI) — DONE
- `pty-driver.ts`: session map (spawn via `@lydell/node-pty`, ring buffer, coalesced emits,
  XON/XOFF watermarks, token-guarded attach/detach, graceful kill + group reaping).
- Bracketed-paste dispatch module (`?2004` tracker, separate-Enter, sanitizer) + post-dispatch
  echo verification.
- Fixture scripts (`fixtures/fake-*.sh`) + full lifecycle unit suites (state machine, dispatch,
  reaping, replay fidelity).
- **Exit:** lifecycle green in CI with fakes; real codex/grok manual runs recorded. (Fakes green;
  real-agent manual verification pending — needs `ULTRA_LIVE_CLI_ZCODE=zcode` and a run.)

### Phase B — IPC + protocol — DONE
- `ultra:pty:*` channels (data/ack/write/resize/kill/attach) typed in `preload-api.ts`,
  validated at the main boundary like every other channel; sessions owned by run-host with
  retarget replay (ring replay + a main-side roster snapshot for reload).
- Structured hook events mapped onto node states — deferred with Phase D; the slice maps
  sentinel/exit onto existing node states (`starting`/`running`/`completed`/`failed`/`killed`).
- **Exit:** a headless harness test drives spawn → dispatch → completion through the real IPC
  stack with no renderer. (Covered by the driver unit suites through the real registry.)

### Phase C — Execution surface — DONE
- `TerminalPool` + `TerminalView` + execution tab and session chips; theme mapping from
  `globals.css` tokens (light/midnight, whole-theme swap).
- Backpressure acks wired; tab switch = detach/re-attach with ring replay (no loss).
- Pop-out `agent-<sessionId>` windows: **deferred** (next round; needs per-window sink routing
  in main as its first step).
- **Exit:** rapid tab switching loses zero bytes (seq counts); WebGL context loss recovers;
  physical typing verified manually. (Automated round-trip green; WebGL + physical typing are
  manual checks.)

### Phase D — Detection + gates integration (next round)

Priority order (2026-10-11 audit re-cut: highest automation value per hour first — zcode is
harness we control, so it unblocks completion + waiting_user + payload extraction with zero
scraping; Grok's screen-stability tier is the most expensive and stays last):

1. **zcode** — OSC 9 turn-complete + `waiting_user` dialog detection + session-DB payload
   extraction (research recorded in pty-engine.md §4). First fully automated real node.
2. **Codex** — per-node `CODEX_HOME` with generated `config.toml`, `notify` events,
   canonicalized trust paths.
3. **Claude** — session-scoped `--settings` hooks (`Stop`, `Notification`).
4. **Grok** — `@xterm/headless` grid-hash stability tier (only if still needed).
5. Gemini — unresearched; on request only.

Then:
- `waiting_user` status badges from the adapters; operator-completion demotes to a fallback.
- Gates: verdict extraction (checker verdict line convention) so `node-result` flows and the
  refine loop works interactively; then re-enable gates in live runs. **This is the audit's
  acceptance criterion for Phase D: a real gated multi-node graph runs end-to-end.**
  (Phase E supersedes the verdict-line convention for bus-capable harnesses: checkers report
  `{score}` via `ultra_report.data` — see agent-bus.md E5.)
- Unattended per-node mode promoted from escape hatch to first-class: zcode `-p --json` /
  codex `approval_policy = "never"` — the PTY becomes the *watched* variant of an autonomous
  run, not the only mode.
- **Exit:** real codex + grok + zcode end-to-end: prompt dispatched once → completion detected →
  gate flow unchanged → transcript + workspace retention exactly as today.

### Phase E — Agent bus (MCP interconnection) — E1 SHIPPED, E2–E5 in flight

Agents see each other as MCP tools. The run-host brokers a per-run MCP server into every
bus-enabled harness (`ultra_report` / `ultra_agents` / `ultra_consult`); structured results
gain round-trip validation, agents call each other through brokered, observable, capped
sibling sessions. Full research, verified harness matrix and decisions:
[agent-bus.md](agent-bus.md). Shares the per-node harness-config machinery with Phase D —
one config generator serves both detection events and bus registration.

## Non-goals for v1
- Windows hardening beyond ConPTY smoke (node-pty Windows is historically rougher).
- Terminal-side replay editing/searching beyond the search addon.
- Pi adapter (CLIs not installed on the dev machine).
