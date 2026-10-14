# Interactive PTY Execution — live, visible, interactive harness runs

## Goal

Live graph runs stop being headless NDJSON spawns. `mode: 'live'` now spawns each agent node's harness CLI **inside a PTY** (`@lydell/node-pty` in the existing run-host utilityProcess). The node's compiled prompt is dispatched to the running harness via bracketed paste; the user watches it live in a new **Execution tab** (xterm.js 6) and **types directly into the terminal** to answer harness questions/approvals. The engine, gates machinery, replay, and firehose stay untouched — the PTY driver is just another `RunDriver`.

## Locked decisions

1. **Interactive = THE live mode** (user decision). No per-run toggle; `cli-driver.ts` stays in repo (unit-tested reference for the process law) but has no production caller.
2. **Gates deferred in live mode**: run-host preflight refuses a live graph whose `gates[]` is non-empty ("gates not yet supported in interactive runs"). Mock/fixture mode keeps gates + refine loop fully working.
3. **Completion (this slice)**: sentinel line for fakes; for real harnesses, **clean process exit after output was observed** = node ok (user quits the harness, e.g. zcode `/exit`, when it's done). Early exit before any output = failure. Execution tab shows the hint while running.
4. **Payload convention**: the driver appends a short disclosed **output-protocol suffix** to every dispatched prompt: "when done, write your final answer to `ultra-output.md` in the workspace". At completion the driver reads that file → emits it as `node-log` payload lines (engine's `completeAgent` consumes `logs.join('')`). Missing file at completion → node failed (fail-closed). Suffix disclosed in the review sheet.
5. Sessions live in run-host (survive window retarget), ring buffer ≈4 MB, generation-token attach/detach.

## Phase A — run-host PTY core (no UI)

New in `app/src/run-host/` (each file ≤400 lines, ratchet):
- `pty-registry.ts` — session map `{sessionId, nodeId, agent, pty, token, ring[], state, sink}`; spawn via `@lydell/node-pty` in the node workspace; coalesced emits (~16 ms timer independent of reads — retro lesson); XON/XOFF watermarks (pause >100 KB unacked, resume <10 KB); token-guarded attach/detach; ring replay on attach; graceful-first kill: `\x03` → 500 ms → process-group kill + ESRCH poll (reuse `cli-driver.ts` law); `killAll()` at run settle.
- `pty-dispatch.ts` — DECSET `?2004` tracker over the byte stream; C0/C1 sanitizer (keep `\n`); ready-gate writes on first observed output (macOS early-write loss); bracketed paste `ESC[200~…ESC[201~` with Enter as separate write ~150 ms later; refuse multiline without `?2004` (surface "paste manually" state, copy prompt to clipboard); post-dispatch echo verification, retry once.
- `pty-driver.ts` — the `RunDriver`: resolve route `ULTRA_LIVE_CLI_<AGENT>` → `ULTRA_LIVE_CLI` (same env vars, now real harness binaries); workspace via existing `nodeWorkspace` + skill materialization; sentinel + exit-completion detection; output-file payload extraction; emits `node-status` (queued/running/ok/failed), `node-log` (payload), resolves `runNode` on completion; per-node wall-clock timeout (default 30 min, `ULTRA_PTY_NODE_TIMEOUT_MS`); abort → graceful kill.
- Sentinel protocol shared with fakes: line `@@ULTRA:DONE@@` → completion; `@@ULTRA:ASK@@` marker rows for e2e.

## Phase B — contracts + IPC

- `app/src/shared/contracts/pty.ts` (TypeBox): host messages `pty-session` (started/state/exited, incl. exit code) and `pty-data` (`{sessionId, seq, chunk: Uint8Array}`); renderer requests attach/detach/write/resize/ack/kill. Wire into the `HostMessage`/`ControlRequest` unions; validated at every boundary per repo law. **No base64** — `Uint8Array` crosses structuredClone natively.
- `app/src/main/run-host.ts`: pure relay for `ultra:pty:*` (data flows run-host → main → relay window; control flows back via postMessage). Attach is fire-and-forget: run-host answers with `pty-session` attached + replays ring through the data channel (seq-ordered) — no sync reply needed.
- `app/src/shared/preload-api.ts`: `PtyChannel` (`onData`, `onSession`, `attach/detach/write/resize/ack/kill`), exposed as `window.ultra.pty` in `src/preload/index.ts`.
- Keep-alive: `powerSaveBlocker` in main while sessions exist; `backgroundThrottling: false` on the window (`src/main/index.ts`).

## Phase C — Execution surface

- Deps (exact pins from docs/platform/terminal-ui.md): `@xterm/xterm@6.0.0`, addon-fit 0.11.0, addon-webgl 0.19.0 (lazy, visible-only, context-loss→DOM fallback), addon-serialize 0.14.0, addon-unicode11 0.9.0, addon-search 0.16.0, addon-web-links 0.12.0.
- New `app/src/renderer/src/features/execution/`:
  - `terminal-pool.ts` — plain TS; `Terminal` never in React state; write-queue drain with 8 KB acks; identity+generation guards (StrictMode-safe); theme mapped from `globals.css` tokens only (light/midnight swap); lazy open for hidden containers.
  - `terminal-view.tsx` — attach/detach lifecycle; ResizeObserver → 32 ms debounce → fit → `pty.resize`; `data-testid`s everywhere; dev-only `window.__ultra.termText(id)` behind `ULTRA_TEST`.
  - `pty-store.ts` (MobX) — session metadata/state only (binary bytes go pool-direct, never through MobX).
  - `execution-view.tsx` — session list (reuses `status-chips.tsx` colors + node labels) + active terminal; "quit the harness (e.g. /exit) to complete this node" hint; kill/cancel button.
- Tab wiring: `tab-ids.ts` (`execution` entry), `shell-layout.tsx` branch, `rail-glyph.tsx` exhaustive switch, `empty-state.tsx` copy. Titlebar/rail/palette pick it up automatically.
- Review sheet: add the output-protocol disclosure line; no mode toggle.
- Pop-out `agent-<sessionId>` windows: **deferred** to the next round (per-window sink routing noted as its first step).

## Fakes + tests

- `app/fixtures/fake-*.sh` (from docs §6): `fake-echo.sh` (banner + `?2004` + echoes prompt), `fake-worker.sh` (spinner → writes `ultra-output.md` → sentinel → exit 0), `fake-asker.sh` (blocks on `[y/n]` from stdin until answered). CI never talks to real agents.
- Unit (vitest, co-located): registry lifecycle (coalescer, watermarks, ring replay fidelity, token races, kill/reap), dispatch (2004 gating, sanitizer, separate-Enter, echo verify), driver (sentinel/exit/failure paths, payload read, timeout, abort).
- E2E: new `pty.spec.ts` (follows `live.spec.ts` pattern, fakes via `ULTRA_LIVE_CLI_*`): run → banner visible → prompt echo in buffer → answer `[y/n]` via `term.input()` dev hook → node ok → downstream runs → `run-finished`; tab-switch round-trip loses zero bytes (seq counts); cancel kills the tree. Migrate/supersede `live.spec.ts`. Gates-refusal preflight spec. Buffer assertions via `term.buffer.active.getLine(y)` only.

## Build + packaging

- `app/package.json`: add `@lydell/node-pty` + `@xterm/*` to dependencies; build script gains `--external:@lydell/node-pty` on the esbuild run-host line.
- `app/electron-builder.yml`: `files` += `node_modules/@lydell/node-pty/**`; `asarUnpack` same (native `.node` must load from real filesystem).

## Docs

- Update `docs/platform/execution-integration-plan.md` (slice scope, decisions 1–5).
- Extend `docs/platform/pty-engine.md` detection table with zcode-cli findings: pi-tui enables `?2004`; OSC 9/BEL turn-complete (set `ui.notifications.condition=always` in an isolated `ZCODE_DATA_BASE_DIR`); permission dialogs detectable by title (`Permission · `, `Ready to implement?`, `Question`, answered with digits/Esc); final message from session SQLite (`message` table) or Stop hook `last_assistant_message` (hooks live at fixed `~/.zcode/cli/setting.json`, disabled by default); headless `-p --json` escape hatch for future unattended nodes.

## Verify

`npm run verify` green (typecheck → ratchet → unit → build → e2e). Manual script: real zcode TUI in the Execution tab — boots (color-scheme probe + focus-report queries tolerated), prompt pastes intact (multiline + emoji), permission dialog answered by typing, `/exit` completes the node, workspace diff retained.

## Out of scope (next round)

Real detection adapters (codex notify + canonicalized trust; claude `--settings` hooks; zcode OSC9+DB; grok/gemini screen-stability via `@xterm/headless` grid hashing), `waiting_user` status badges, pop-out windows, gates in live mode (verdict-line convention), Windows hardening beyond ConPTY smoke.