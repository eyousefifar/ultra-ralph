# Rewrite implementation status

> Implemented 2026-12-21. This file records what actually landed from the
> rewrite design in `docs/rewrite/`, how it was verified, and the remaining
> release-only tasks.

## What landed

| Tree | Contents |
| --- | --- |
| `src-tauri/` | Tauri 2 Rust shell: minimal capabilities, custom validated commands, sidecar supervisor for `run`/`memory`, 5 s stdout handshake, log redaction/rotation, crash fence (3 restarts/30 s, 0/250/500 ms backoff cap 2 s), graceful HTTP shutdown + process-group signals, `ultra-state.json` v2 prefs (atomic/coalescing/quit flush), v1 single-graph launch normalization, native dialogs, updater plugin + startup check, single-instance handoff, macOS `NSProcessInfo` activity guard, `backgroundThrottling: "disabled"`, CSP + minimal capability file. |
| `engine/` | Bun-compiled TypeScript engine (`--role run|memory`): loopback HTTP `/v1/rpc` + text WS `/v1/events` + binary WS `/v1/pty`, bearer auth/first-frame hello, TypeBox validation, event replay ring, CORS allowlist for Tauri/loopback origins. Run engine, PTY registry with `Bun.Terminal` driver, harness adapters, safe project fs, Studio/Chat sessions, UI host/broker + stdio MCP bridge, workflow runtime/library/CLI, SQLite run journal, Bun-native feature wrappers (`Archive`, `diff`, `markdown`, `Image`, `WebView`, `cron`, `bun:sqlite`), and the memory role on `bun:sqlite`. |
| `renderer/` | Existing React 19 + MobX UI ported without domain rewrite; new `src/bridge/` implements the old `window.ultra` surface over Tauri invoke/events + loopback engine HTTP/WS; binary PTY frames, reconnect/replay, prefs/context sync, async closing handshake, boot fatal panel. |
| `packages/contracts/` | Shared TypeBox contracts, protocol envelopes, method schemas. |
| `e2e/` | Browser-mode Playwright suite against Vite preview + real engine `run`/`memory` roles with a shell stub; deterministic fakes for live/PTY tests; visual baselines copied from the previous Chromium frames (renamed to `-browser-linux`). |
| `scripts/` | Sidecar build, compiled smoke, boundary audit, typecheck runner, test runner, ratchet, format/lint wiring, release runbook, gate-report, workflow CLI, omp harness shims, VM initramfs script. |

The legacy `app/` Electron tree was removed after cutover; all current
renderer/shared/widget code and fixtures were copied into the new packages
first.

## Verification performed on this host (Linux x86_64, Bun 1.5.0)

- `bun run audit` — boundary audit passes (no Electron / node-pty /
  `node:sqlite`, `bun:sqlite` confined to memory driver + run journal, Tauri
  imports confined to `renderer/src/bridge`).
- `bun run check` — `bun check` clean for contracts, engine, renderer.
- `bun run test` — engine 282 pass / 3 opt-in QEMU skips / 0 fail;
  contracts 120 pass; scripts 7 pass; renderer jsdom 216 pass / 0 fail.
- `bun run test:aot` — engine/contracts AOT test audit passes.
- `bun run ratchet` — 0 `@ts-expect-error`, file-length baseline recorded in
  `ratchets.json`.
- `bun run fmt:check` + `bun run lint` — clean (lint exits 0).
- `bun run build` — Vite renderer + host `ultra-engine` sidecar compile
  (`bun build --compile --trim --asset fixtures --asset engine/migrations`).
- `bun run smoke:sidecar` — compiled binary memory facts/health/shutdown, run
  embedded workflow catalog + embedded-fixture mock run over WS, clean exit.
- `bun run e2e` — 46 passed, 0 failed, 10 visual tests skipped by default
  (`ULTRA_VISUAL=1` runs the 10 frame baselines green).
- `cd src-tauri && cargo test` — 49 passed; `cargo check --release` clean;
  opt-in real sidecar smoke (`ULTRA_TEST_REAL_ENGINE=1`) passes.
- `bun x @tauri-apps/cli build --debug --no-bundle` — debug shell binary builds
  and copies the sidecar beside it (`ultra-shell` + `ultra-engine`).

## Spike outcomes

- **S1 Bun.Terminal PTY parity:** passed. `Bun.spawn({ terminal })` provides
  write/resize/close; process-group kill works; the line discipline honors
  XOFF/XON (`\x13`/`\x11`) for flow control. The existing registry/dispatch/
  driver tests plus a 5 MB burst/backpressure test pass under real Bun.
- **S2 WKWebView parity:** browser Chromium E2E + unit tests pass and the Tauri
  Linux shell compiles/links; WebKitGTK/WKWebView visual/IME/manual checks were
  not runnable headlessly on this host and remain a macOS/Linux desktop smoke
  step.
- **S3 loopback WS/HTTP transport:** passed. Binary PTY frames (no base64),
  auth rejection, envelope validation, replay, and backpressure/ring tests are
  covered by engine, bridge, and E2E suites.
- **S4 Tauri packaging:** Rust tests, release check, debug CLI build, sidecar
  resolution/copy, and real-sidecar handshake/shutdown pass locally. DMG/signing/
  notarization require macOS credentials and are scripted in `scripts/release.sh`.
- **S5 AOT audit:** `bun test --aot`, typecheck with AOT, sidecar compile
  (`~70 MB` trimmed on Linux x86_64), and compiled-binary smoke pass; embedded
  assets resolve from `/$bunfs/root`.

## Deviations / v1 boundaries

- **Memory role** uses the shared HTTP RPC server only (no event WS client is
  needed; UI polls facts/memories/neighborhood).
- **Run journal**: `workflow-runs.sqlite` (WAL) lives in the run role alongside
  the authoritative filesystem manifests; vectors remain confined to the memory
  role.
- **Harness-authored HTML windows** (`ui_open`/`ui_update`/`ui_wait`/
  `ui_screenshot`/`ui_close`) are not available in the v1 shell; the broker
  returns a typed `host_error`. Host-rendered generative UI (`ask_user`,
  `ui_render`, `ui_wait_surface`, `ui_close_surface`) works through the renderer
  overlay. `open_external` from tool requests returns `{denied:true}` until a
  shell confirmation flow is added.
- **Updater:** real `tauri-plugin-updater` wiring; `tauri.conf.json` contains a
  placeholder public key that must be replaced from `tauri signer generate`
  before shipping. Startup check runs in release builds (or debug with
  `ULTRA_UPDATE_FEED`); `ULTRA_UPDATE_FEED` stays debug-only.
- **macOS/Windows packaging** and production signing/notarization/update-feed
  publishing are not run on this Linux host; CI is configured for Linux and
  macOS arm64 verification builds. Packaged smoke scripts for the Tauri binaries
  and Linux `tauri-driver` smoke are follow-ups.
- **Perf spec** (`perf.spec.ts` from the Electron suite) was not ported; its
  measurement points (shell+engine RSS/cold start) need to be redefined for the
  Tauri + sidecar layout. Renderer E2E still enforces functional budgets and
  ratchet/PTY caps.

## Notable bugs fixed during the port/review

- Protocol broadcasts previously reached unauthenticated sockets and re-parsed
  JSON per client; both fixed and regression-tested.
- PTY dispatch/driver abort/timer leaks closed; harness children no longer
  install global `SIGTERM` exit handlers that bypassed engine shutdown.
- Compiled-binary asset resolution (`/$bunfs`) fixed in fixtures/workflow
  catalog/library/archive helpers.
- Bridge boot now assigns `window.ultra` before dynamically importing the React
  app so test bridge/liveConfig are correct; shell-event boot races queued;
  `graph.write`/`run.start` writes ordered; engine disconnect never re-posts a
  run.
- React `GateDecision` no longer calls hooks after an early return (conditional
  hooks fixed by splitting the form component).
- Shell package/workflow folder pickers pass `remember: false` so they never
  overwrite project recents; CSP includes Tauri `ipc:` connect source.

## Hardening pass (post-review)

- Artifact export's relative file-name `defaultPath` is accepted by the real
  Rust picker (previously failed only in the packaged shell, not in stubs).
- Quit now awaits prefs, graph, Studio, and chat writes and requires a
  `shell_close_ready` acknowledgement before engine shutdown (3 s fallback);
  the close gate is armed per handshake and extra close clicks are ignored.
- Engine sidecars watch their parent PID and shut down if the shell is killed;
  a full run of the compiled shell + sidecar exits cleanly with no orphans.
- Workspace isolation rewrites internal absolute symlinks into the copied
  workspace; PTY paste/Enter verification no longer shares one echo mark;
  spawn/ACP helpers settle on close, handle stdin EPIPE, and reap children;
  PTY kill/abort/ack/reset paths are leak- and generation-guarded.
- Rust prefs handle non-ASCII graph names safely, Windows uses direct atomic
  rename, per-spawn token slots keep log redaction intact, and handshake PIDs
  are validated against the spawned child.
- Renderer StrictMode hydration/watcher races, reconnect timer duplication,
  event-socket terminal latching, detach races, PTY write ordering, timeline
  replay selection, prompt-editor programmatic change echo, and clipboard
  prompt pins were fixed.
- Atomic writes use exclusive random temp files; Studio targets/files are
  path-validated; workflow host results are request-correlated; shell/test
  boundaries and opt-in `e2e/z-harness.spec.ts` omp matrix are documented.

## All-screens stabilization pass

- Covers every rail and authoring flow in `e2e/features-all.spec.ts`:
  Graph add-agent, Chat local reply/filter, Timeline/Execution empty states,
  Studio prompt editor + Workflows mode, package open/edit/save/compile/close,
  Memory setup, Runner marketplace, and project switching with Studio/Chat
  cache reset.
- Studio's Workflows mode switch is now available while an agent node exists.
- Remaining audit items addressed: ZIP/archive real-byte extraction caps;
  QEMU sandbox close-during-boot epoch guard; workflow run/library symlink and
  atomic copy checks; memory CLI cancellation/cleanup and neighborhood edge
  cap; startup persistence primed to avoid rewriting files on every launch;
  chat turn generation + Studio rollback snapshots; package/check command
  allowlists and env; model-catalog env/handshake/pagination; UI broker,
  remote/parent bridge and concurrent stdio tool calls; compiler file/byte
  caps; regex-free surface cycle checks; renderer terminal/surface/memory
  performance throttles and request dedupe.
