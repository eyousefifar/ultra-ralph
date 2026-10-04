# PTY Engine for Electron — Research & Decisions

> Status: research/decision doc for the live-terminal execution feature ("agents run visibly in
> the execution tab or a pop-out window").
> Provenance: distilled 2026-10-04 from a working Tauri/Rust variant of the same feature (see
> `docs/learnings/tauri-variant-retro.md`) plus fresh Electron-specific research. Every decision
> here is restated in this repo's terms (run-host, `ultra:*` IPC, MobX stores).

## 1. TL;DR — the stack

| Layer | Pick | Why |
|---|---|---|
| PTY | **`@lydell/node-pty`** (prebuilt N-API fork of `node-pty`; v1.1.0 stable) | Ships prebuilt **N-API** binaries — no `@electron/rebuild`, works across Node/Electron versions; ConPTY on Windows, forkpty on macOS/Linux. Upstream `node-pty` requires per-Electron-version native rebuilds. |
| Where it runs | **`run-host`** (our existing `utilityProcess`) | Same process that already spawns agent CLIs (`cli-driver.ts`) and owns the NDJSON contract; isolates the native module from the main process; survives window retarget (relay + event replay already exist). |
| Bundling | esbuild `--external:@lydell/node-pty` in the run-host bundle step + runtime `require`; `electron-builder` `asarUnpack: **/node_modules/@lydell/node-pty/**` | Native `.node` binaries cannot be bundled into the CJS archive; they must load from the real filesystem. |
| Transport | Dedicated `ultra:pty:data` `webContents.send` (base64-free: **`Uint8Array` survives structuredClone natively** — do NOT base64; that was a Tauri-IPC wart, Electron IPC has no such problem) + `ultra:pty:ack` / `ultra:pty:write` / `ultra:pty:resize` / `ultra:pty:kill` ipcRenderer sends | `webContents.send` is ordered per-channel; matches the existing `ultra:event` firehose pattern. |
| Renderer | **`@xterm/xterm` 6.0.0** + matched addons | See [terminal-ui.md](terminal-ui.md). |
| Backpressure | node-pty `handleFlowControl: true` + XON/XOFF driven by renderer acks | node-pty's `onData` is a plain EventEmitter — no stream backpressure. `pty.write('\x13')` (XOFF) pauses and buffers internally; `pty.write('\x11')` (XON) resumes. Watermarks: pause > 100 KB unacked, resume < 10 KB (VS Code's model; proven in the Tauri variant). |
| Keep-alive | `powerSaveBlocker.start('prevent-app-suspension')` while any session is attached; `backgroundThrottling: false` on the window | macOS App Nap suspended WKWebView JS in the Tauri variant and delayed channel deliveries ~60 s in background. Electron's equivalent suspension paths are covered by these two. |

## 2. Process & session model

- **Sessions live in run-host, never in a window.** A session (`{sessionId, nodeId?, harness,
  pty, token, ring, recorder}`) keeps running with zero windows attached. Views attach with a
  **fresh generation token**; `detach` passes the token back, and run-host only removes the sink
  if the token is still current (kills the StrictMode/rapid-tab-switch stale-dispose race).
- **Ring buffer per session** (≈4 MB cap) of seq-numbered chunks. Attach replays the ring before
  live chunks flow; a dead/retargeted window loses nothing (same discipline as
  `run-host-replay.ts` does for `ultra:event`).
- **Concurrent attaches**: only the newest token may install — a stale attach command completing
  late must not overwrite the live sink (this exact race blanked terminals in the variant).

## 3. Writing to the PTY (dispatch + user keystrokes)

1. **Initial prompt via argv** when the harness supports it (`claude "<prompt>"`, `codex
   "<prompt>"`, `grok "<prompt>"`) — build args as an array, no shell, no quoting bugs.
2. **Keystroke injection after ready**: bracketed-paste dispatch. Track DECSET `?2004` from the
   output stream (we sit on the master side and see the TUI enable it). When set, wrap the prompt
   in `ESC[200~ … ESC[201~`, send Enter (`\r`) as a **separate** write ~150 ms later (never
   bundled — pasted blocks are buffered until a later key). Without `?2004`, refuse multiline
   prompts (a raw newline would submit line-by-line). Sanitize C0/C1 controls (keep `\n` only).
3. **Ready-gate everything**: never write while the agent is streaming. Tier-1 adapters gate on
   structured events; tier-4 (screen) adapters gate on render-stability.
4. **Post-dispatch verification**: snapshot the screen before/after; the prompt echo must appear,
   else retry once, then surface `waiting_user`.

## 4. Detection (when is the node done / blocked?)

Priority order — structured events first, scraping last (the variant proved scraping-first
effort is wasted where structured channels exist):

| Harness | Mechanism |
|---|---|
| Codex | Per-node `CODEX_HOME` with generated `config.toml`: `notify = [helper, events-file]` → `agent-turn-complete` / `approval-requested` appended as JSONL; copy `auth.json` from `~/.codex`; **canonicalize** the workspace path for the `[projects."…"] trust_level = "trusted"` entry (macOS `/var` → `/private/var` broke it until canonicalized). Isolate with `approval_policy = "never"` for unattended nodes. |
| Claude Code | Session-scoped `--settings <file>` hooks: `Stop` → completed, `Notification` → waiting_user/approval; hook helper appends stdin JSON to the node's `events.jsonl`. |
| Grok (TUI, no structured channel) | **Screen stability**: emulate the grid from the recorded bytes (`vt100`-equivalent in JS: feed the ring through a headless terminal — `@xterm/headless` — hash text + cursor), unchanged ≥ 2.5 s after work began ⇒ completed; waiting strings matched on the **cursor line only** ⇒ waiting_user. |
| Fallback | Process exit is **never** completion; early exit before a structured completion = failure. |

Watch the events file with offset tracking (truncate-safe, partial-line buffer) — a 150 ms poll
beat FSEvents in the variant's tests.

## 5. Kill & reaping

Our process-group law already exists in `cli-driver.ts` (`detached` + `process.kill(-pid)` +
ESRCH poll). PTY sessions follow it, with one addition: **graceful-first** — write `\x03`
(SIGINT via line discipline), 500 ms grace, then kill the group, then always `wait` (no zombies).
Ctrl+C alone often terminates the child; "no such process" from the killer is success.

## 6. Testing strategy (fixtures-as-specs)

- Each adapter ships a deterministic fake (`fixtures/fake-<harness>.sh`): enables `?2004` +
  alt-screen, plays spinner frames, optionally blocks on a `[y/n]` prompt, appends notify-style
  JSON to `$EVENTS_FILE`. CI never talks to real agents.
- Core lifecycle tests run the fakes through real PTYs and assert on: state transitions
  (exhaustive, incl. "no successor starts while waiting"), dispatch lands intact (multiline +
  emoji via bracketed paste), truncate/recreate-safe event files, timeout → failure + reaped
  children, replay byte-fidelity.
- Buffer-heuristic tests replay recorded `terminal.log` bytes through `@xterm/headless` in Node.
- Real-agent runs are manual verification only, recorded in the verification log.

## 7. Lessons that cost hours (do not re-learn them)

- **Coalescer starvation**: a "flush every 16 ms" loop that only checks the window after a
  blocking `read()` returns will starve single bursts forever. Timer must fire independently of
  reads (`setTimeout`/`recv_timeout`-equivalent).
- **Early writes are lost**: bytes written to the master before the child attaches to the slave
  are silently discarded (observed on macOS). Ready-gate writes on first observed output.
- **Verify the transport with a ping probe** before blaming higher layers: in the variant, a
  2-line `Channel` echo test separated "transport dead" from "PTY dead" in one run.
- **Stale async cleanup** in React (StrictMode double-mount, fast tab switches) deletes newer
  state — identity guards + generation tokens, everywhere.
- **Stale bundles**: Electron/electron-vite serves the last built renderer; when only renderer
  code changed, force a clean build in E2E scripts or you test a ghost.
- **App Nap / throttling**: background delivery delayed ~60 s until suspension was disabled.
