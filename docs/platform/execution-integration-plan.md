# Execution Integration Plan — live PTY terminals for agent runs

> Roadmap for the feature this research serves: agents run **visibly** — an execution tab and
> pop-out windows in the app, PTY-driven, with the existing typed run engine still owning gates,
> reviews and replay. Scope/decisions in [pty-engine.md](pty-engine.md) and
> [terminal-ui.md](terminal-ui.md); history in
> [../learnings/tauri-variant-retro.md](../learnings/tauri-variant-retro.md).

## Current seams this plugs into

| Seam | File | Role in the feature |
|---|---|---|
| Driver contract | `app/src/shared/run-host/run-engine-types.ts` (`RunDriver`) | Add a `pty-driver` implementing the same interface alongside `cli-driver.ts` — the engine stays unaware of transport. |
| CLI resolution | `app/src/run-host/live-routing.ts` (`ULTRA_LIVE_CLI*`) | Reused verbatim to resolve harness binaries. |
| NDJSON contract | `app/src/shared/contracts/protocol.ts` | Node lifecycle events (gates, results) keep flowing as today; the PTY adds a *parallel* terminal stream + structured hook events (`stop`/`notification`/`agent-turn-complete`/`approval-requested`) mapped onto existing node states. |
| Event firehose | `ultra:event` + `run-host-replay.ts` | Terminal bytes get a dedicated ordered channel (`ultra:pty:data`) with the same replay-on-retarget discipline; control events (state, exit) ride the existing firehose as bare payloads. |
| Process law | `cli-driver.ts` group-kill + ESRCH poll | Reused for PTY sessions with graceful-first (`\x03` → grace → group kill → wait). |
| Run surface | `features/timeline/` (`timeline-view`, `log-table`) | Execution tab siblings them: live terminal per running node, status chips reuse `status-chips.tsx`. |
| Shell chrome | `components/shell/` (52 px TitleBar tabs, IconRail) | Pop-out windows reuse the window label routing idea: `agent-<sessionId>` windows render the same `TerminalView` bound by session. |
| Testing | `e2e/fixtures.ts` (fake CLIs via `ULTRA_LIVE_CLI_*`), vitest co-located suites | Fakes extended to speak PTY (fixture scripts); specs follow `live.spec.ts`'s pattern; buffer assertions via the dev-only term-text hook. |

## Phases

### Phase A — PTY driver core (run-host only, no UI)
- `pty-driver.ts`: session map (spawn via `@lydell/node-pty`, ring buffer, coalesced emits,
  XON/XOFF watermarks, token-guarded attach/detach, graceful kill + group reaping).
- Bracketed-paste dispatch module (`?2004` tracker, separate-Enter, sanitizer) + post-dispatch
  screen verification.
- Fixture scripts (`fixtures/fake-codex.sh`, `fake-grok.sh`, `fake-echo.sh`) + full lifecycle
  unit suites (state machine, dispatch, reaping, truncate-safe event files, replay fidelity).
- **Exit:** lifecycle green in CI < 30 s per fake; real codex/grok manual runs recorded.

### Phase B — IPC + protocol
- `ultra:pty:*` channels (data/ack/write/resize/kill/attach) typed in `preload-api.ts`,
  validated at the main boundary like every other channel; sessions owned by run-host with
  retarget replay.
- Structured hook events mapped onto node states (`waiting_approval`, `waiting_user`,
  `completed`) — engine rules unchanged.
- **Exit:** a headless harness test drives spawn → dispatch → completion through the real IPC
  stack with no renderer.

### Phase C — Execution surface
- `TerminalPool` + `TerminalView` + execution tab (one tab per session) and `agent-<sessionId>`
  pop-out windows; theme mapping from `globals.css` tokens (light/midnight).
- Backpressure acks wired; tab switch = detach/re-attach with ring replay (no loss).
- **Exit:** rapid tab switching and pop-out round-trips lose zero bytes (seq counts); WebGL
  context loss recovers; physical typing verified manually.

### Phase D — Detection + gates integration
- Codex notify wiring (`CODEX_HOME` per node, canonicalized trust) and Grok stability tier
  (`@xterm/headless` grid hashing in run-host); Claude hooks behind the same adapter interface.
- Gates/reviews keep consuming the existing NDJSON contract; completion events from terminals
  feed the same node-completion path (no second source of truth).
- **Exit:** real codex + grok end-to-end: prompt dispatched once → completion detected → gate
  flow unchanged → transcript + workspace retention exactly as today.

## Non-goals for v1
- Windows hardening beyond ConPTY smoke (node-pty Windows is historically rougher).
- Terminal-side replay editing/searching beyond the search addon.
- Pi/Claude adapters beyond the claude-hooks doc (CLIs not installed on the dev machine).
