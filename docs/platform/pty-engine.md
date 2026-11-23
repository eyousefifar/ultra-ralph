# PTY Engine for Electron — Research & Decisions

> Status: research/decision doc for the live-terminal execution feature ("agents run visibly in
> the execution tab or a pop-out window"). **The slice (Phases A–C + fakes) is IMPLEMENTED.**
> Sections 1–3, 5, and 7 still bind. Section 4 (sentinel, `ultra-output.md`) does not.
> Completion is an operator quit. See `docs/implementation/04-runs.md`.
> Provenance: distilled 2026-10-04 from a working Tauri/Rust variant of the same feature (see
> `docs/learnings/tauri-variant-retro.md`) plus fresh Electron-specific research. Every decision
> here is restated in this repo's terms (run-host, `ultra:*` IPC, MobX stores).

## 1. TL;DR — the stack

| Layer | Pick | Why |
|---|---|---|
| PTY | **`@lydell/node-pty`** (prebuilt N-API fork of `node-pty`; v1.1.0 stable) | Ships prebuilt **N-API** binaries — no `@electron/rebuild`, works across Node/Electron versions; ConPTY on Windows, forkpty on macOS/Linux. Upstream `node-pty` requires per-Electron-version native rebuilds. |
| Where it runs | **`run-host`** (our existing `utilityProcess`) | The process that owns agent sessions (`pty-registry.ts` / `pty-driver.ts`); isolates the native module from the main process; survives window retarget (relay + event replay already exist). |
| Bundling | esbuild `--external:@lydell/node-pty` in the run-host bundle step + runtime `require`; `electron-builder` `asarUnpack: **/node_modules/@lydell/node-pty/**` (both shipped in `package.json`/`electron-builder.yml`) | Native `.node` binaries cannot be bundled into the CJS archive; they must load from the real filesystem. |
| Transport | Dedicated `ultra:pty:data` `webContents.send` (base64-free: **`Uint8Array` survives structuredClone natively** — verified end to end through utilityProcess port → main IPC → renderer — do NOT base64; that was a Tauri-IPC wart) + `ultra:pty:ack/write/resize/kill` ipcRenderer sends | `webContents.send` is ordered per-channel; matches the existing `ultra:event` firehose pattern. |
| Renderer | **`@xterm/xterm` 6.0.0** + matched addons | See [terminal-ui.md](terminal-ui.md). |
| Backpressure | node-pty `handleFlowControl`-equivalent via XON/XOFF driven by renderer acks | node-pty's `onData` is a plain EventEmitter — no stream backpressure. `pty.write('\x13')` (XOFF) pauses and buffers internally; `pty.write('\x11')` (XON) resumes. Watermarks: pause > 100 KB unacked, resume < 10 KB (VS Code's model; proven in the Tauri variant). |
| Keep-alive | `powerSaveBlocker.start('prevent-app-suspension')` while any session is live; `backgroundThrottling: false` on the window (both shipped) | macOS App Nap suspended WKWebView JS in the Tauri variant and delayed channel deliveries ~60 s in background. Electron's equivalent suspension paths are covered by these two. |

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
- **Records outlive the run**: `killAll()` at run settle reaps the process groups but KEEPS the
  session records, so a window attaching after the run settled still replays the transcript.
  `reset()` drops the records at the next run start (rings are memory).

## 3. Writing to the PTY (dispatch + user keystrokes)

1. **Slice decision: prompts always go via bracketed paste** — argv dispatch would expose the
   prompt in `ps` and risks ARG_MAX with 400k-char compiled prompts. (Revisit argv only if a
   harness proves unable to enable `?2004`.)
2. **Keystroke injection after ready** (`pty-dispatch.ts`): track DECSET `?2004` from the output
   stream (we sit on the master side and see the TUI enable it). When set, wrap the prompt in
   `ESC[200~ … ESC[201~`, send Enter (`\r`) as a **separate** write ~150 ms later (never
   bundled — pasted blocks are buffered until a later key). Without `?2004`, refuse multiline
   prompts (a raw newline would submit line-by-line). Sanitize C0/C1 controls (keep `\n`, `\t`).
3. **Ready-gate on QUIET, not on first output** (learned against the real grok TUI): a TUI's
   first frame comes fast (alt-screen setup) but its editor accepts keys only after boot
   settles — MCP/plugin init can outlive the first frame by seconds, and a paste+Enter into a
   still-initializing editor leaves the prompt UNSUBMITTED. The dispatcher waits for the byte
   stream to go quiet (~1.2 s), capped at ~8 s for harnesses that never stop drawing.
4. **Post-dispatch verification**: byte-growth echo test after the paste; one paste retry, and
   Enter is RE-SENT when nothing reacts (the swallowed-`` case above); then a dispatch error.

## 4. Detection (when is the node done / blocked?) — Phase D, next round

Priority order — structured events first, scraping last (the variant proved scraping-first
effort is wasted where structured channels exist):

| Harness | Mechanism |
|---|---|
| Codex | Per-node `CODEX_HOME` with generated `config.toml`: `notify = [helper, events-file]` → `agent-turn-complete` / `approval-requested` appended as JSONL; copy `auth.json` from `~/.codex`; **canonicalize** the workspace path for the `[projects."…"] trust_level = "trusted"` entry (macOS `/var` → `/private/var` broke it until canonicalized). Isolate with `approval_policy = "never"` for unattended nodes. |
| Claude Code | Session-scoped `--settings <file>` hooks: `Stop` → completed, `Notification` → waiting_user/approval; hook helper appends stdin JSON to the node's `events.jsonl`. |
| zcode (local CLI, `~/Codes/zcode-cli`) | Several verified channels (researched 2026-10-06): (a) TUI emits **OSC 9 / BEL on turn complete** (`\x1b]9;ZCode · …\x07`; set `ui.notifications {condition: "always"}` in an isolated `ZCODE_DATA_BASE_DIR` copy of `~/.zcode/cli/setting.json` — default is unfocused-only, and focus state is unknown under a PTY); (b) pi-tui **enables bracketed paste** (`\x1b[?2004h`) — the dispatch path just works; (c) waiting states are screen-detectable by dialog titles: `Permission · <Tool>`, `Ready to implement?`, `Question` (answered with digit keys / Esc); (d) the final message is in the session SQLite DB (`$ZCODE_DATA_BASE_DIR/.zcode/cli/db/db.sqlite`, table `message`, last assistant row) — no scraping needed; (e) a `Stop` hook with `last_assistant_message` exists but hooks are disabled by default and the settings mirror sits at a fixed `~/.zcode/cli/setting.json` path; (f) headless `zcode -p "<prompt>" --json` exits when done with `.response` — the future escape hatch for unattended nodes. |
| Grok (TUI, no structured channel) | **Screen stability**: emulate the grid from the recorded bytes (`@xterm/headless` — hash text + cursor), unchanged ≥ 2.5 s after work began ⇒ completed; waiting strings matched on the **cursor line only** ⇒ waiting_user. |
| Gemini | Unresearched — try headless flags first, fall back to the screen tier. |
| Fallback | Process exit is **never** completion on its own; in the shipped slice, a clean exit AFTER output was observed is the operator-driven completion (see integration plan), and early exit = failure. |

Watch the events file with offset tracking (truncate-safe, partial-line buffer) — a 150 ms poll
beat FSEvents in the variant's tests.

## 5. Kill & reaping

Our process-group law (child spawned as a session leader: `process.kill(-pid)` +
ESRCH tolerance) lives in `pty-registry.ts`. It is **graceful-first** — write `\x03`
(SIGINT via line discipline), 500 ms grace, then SIGTERM to the group, then SIGKILL, then always
wait (capped) for the exit event (no zombies). Ctrl+C alone often terminates the child; "no such
process" from the killer is success. (The retired NDJSON `cli-driver.ts` that predated it was
removed in the 2026-10-11 audit — dead code with no production caller.)

## 6. Testing strategy (fixtures-as-specs)

- Each adapter ships a deterministic fake (`fixtures/fake-<harness>.sh` / generated at
  `e2e/pty-fakes.ts` for the app-level suites): enables `?2004` + plays spinner frames,
  optionally blocks on a `[y/n]` prompt, writes the output-protocol payload, appends
  notify-style JSON to `$EVENTS_FILE` (Phase D). CI never talks to real agents.
- Core lifecycle tests run the fakes through real PTYs and assert on: state transitions
  (exhaustive, incl. "no successor starts while waiting"), dispatch lands intact (multiline +
  emoji via bracketed paste), truncate/recreate-safe event files, timeout → failure + reaped
  children, replay byte-fidelity. **Shipped**: `pty-registry.test.ts`, `pty-dispatch.test.ts`,
  `pty-driver.test.ts`, `e2e/pty.spec.ts`.
- Buffer-heuristic tests replay recorded `terminal.log` bytes through `@xterm/headless` in Node
  (Phase D).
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
- **Enter is not delivered**: grok's TUI silently ate the submit key while its MCP subsystem
  was still initializing (screen already drawn!). Ready-gate on stream quiet + verify the
  harness REACTED to Enter (output growth) and re-send — see §3.
- **Bun is not Node (this machine)**: `~/.bun/bin/node` shadows Homebrew's real Node; under Bun,
  `@lydell/node-pty` spawns fine but delivers NO data events. Run vitest/Playwright with
  `/opt/homebrew/bin/node` (or put it first on PATH) whenever a test touches the PTY. The
  `test:*` scripts now refuse the shim up front (`scripts/check-node.mjs`;
  `ULTRA_ALLOW_BUN=1` overrides).
- **Subscribe before the first session exists**: the renderer's pty store and byte pool must
  init at shell mount — the first `pty-session`/ring replay of a run otherwise lands before the
  Execution tab has ever mounted and is lost.
