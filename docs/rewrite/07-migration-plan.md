# 07 — Migration plan, spikes, risks, definition of done

> How to get from the current Electron app to `ultra-shell` (Tauri 2) +
> `ultra-engine` (Bun-compiled) + ported React renderer without a big-bang
> breakage. Every phase ends with a runnable app and its own gate.

## 1. Target repository layout

```
ultra-ralph/
├── packages/
│   ├── contracts/          # TypeBox contracts + protocol shapes (shared)
│   │   ├── src/  (graph, run, pty, studio, chat, memory, workflow, package, ui, protocol, bridge-api)
│   │   └── package.json    (types only; imported by engine + renderer)
│   └── ...
├── engine/                 # Bun-compiled engine (role run + role memory)
│   ├── src/main.ts
│   ├── src/protocol/ ... (see 05-bun-engine.md)
│   ├── fixtures/           # embedded via --asset
│   ├── migrations/
│   └── package.json
├── renderer/               # Vite + React 19 renderer (from app/src/renderer)
│   ├── src/ (features, stores, components, bridge/)
│   └── package.json
├── src-tauri/              # Rust/Tauri shell (see 04-tauri-shell.md)
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   ├── capabilities/
│   └── src/
├── scripts/                # build-engine-sidecar, check-node (Playwright), release gates
├── fixtures/               # mock scripts/trees (also copied/embedded for engine)
├── e2e/                    # Playwright browser E2E + WebDriver smoke hooks
└── docs/                   # keep current docs; rewrite docs live in docs/rewrite
```

During migration the existing `app/` tree stays untouched and green; new
code lands in the target folders. A single root `package.json` (Bun workspaces)
or independent packages can manage scripts. Only cut over at Phase 4.

## 2. Spikes (do first; each has a pass/fail)

### S1 — Bun.Terminal PTY parity (highest risk; 1–2 days)
- Build a minimal `Bun.spawn(..., { terminal: { cols, rows, data } })`
  driver implementing `PtyDriver`.
- Port `pty-registry.test.ts`, `pty-dispatch.test.ts`, `pty-driver.test.ts`,
  `pty.spec.ts` fakes to run under real Bun (not Node shim) on macOS arm64
  and Linux x64.
- Measure/enable: early writes, quiet-gate dispatch & Enter retry, bracketed
  paste (`?2004`), coalescer 16 ms/64 KB, ring 4 MB, attach/detach generation
  tokens, kill process group (Ctrl-C→SIGTERM→SIGKILL + wait), 5 MB burst
  backpressure (XOFF >100 KB unacked, XON <10 KB; or documented Bun API
  equivalent), renderer ack path, replay fidelity.
- **Pass:** all current PTY tests + new backpressure/burst test pass with
  real Bun and no data loss/unbounded memory, on both OSes.
- **Fail/partial fallback:** keep `@lydell/node-pty` inside the Bun engine
  (native addon might work under Bun) or keep a tiny Rust PTY role; do not
  block the rest of the rewrite.

### S2 — WebKit/WKWebView renderer parity
- Load the current built renderer in a minimal Tauri 2 window (dev + packaged)
  with a stub bridge. Test: xterm 6 WebGL + DOM fallback, 10k scrollback,
  CodeMirror 6 editing/IME, xyflow pan with 40 nodes (frame timing), Tailwind
  v4/oklch/`@property`, Radix dialogs/cmdk, fonts.
- Test background behavior: minimize/unfocus, emit PTY stream at 1 KB/16 ms,
  verify renderer receives within ~1 s. Verify `backgroundThrottling:
  "disabled"` + `NSProcessInfo.beginActivity` combination.
- **Pass:** all surfaces render/function; perf within budgets or documented
  small delta; background output latency ≤1 s.

### S3 — Loopback WS/HTTP binary transport
- `Bun.serve` on 127.0.0.1:0 with token auth + `/v1/pty` binary frames +
  `/v1/events` text; ping probe from WKWebView: echo binary 64 KB frames and
  JSON events, measure throughput/latency, verify `Uint8Array` arrives intact
  (no base64) and reconnect/replay works.
- **Pass:** 10 MB / 100 MB burst streams with bounded memory, correct bytes,
  auth rejects, reconnect replays; no envelope mismatch (`Value.Check`).

### S4 — Tauri 2 shell sidecar packaging
- Build `ultra-engine` with `bun build --compile --trim --asset fixtures`;
  configure `externalBin`, `engine_info`, spawn/README handshake, crash fence
  simulation, shutdown, macOS.app + dmg build; sign/notarize dry run; verify
  sidecar signature and that spawning works from a packaged app on arm64.
- **Pass:** packaged app starts engine, handshake, restarts after kill under
  fence, clean quit; `bun compile` size/start measured.
- Also verify: custom title bar drag/overlay on Tauri, dialog command,
  appearance sync, prefs atomic flush, updater manifest check (can be mock).

### S5 — AOT compatibility audit
- Build engine with `bun compile --trim`; run `bun check --aot`,
  `bun test --aot`; verify embedded assets (`/$bunfs` paths), env passing,
  `--asset` layout, no dynamic import surprises (TypeBox, any deps), no
  `eval` usage in engine deps; compare binary size/RSS/startup vs JIT.
- **Pass:** compiled binary passes unit/contract tests and a mock run;
  documented size/startup numbers; list of excluded/incompatible packages is
  empty or has workarounds.

Go/no-go: S1 is the only potential blocker to the Bun PTY role; S2–S5 are
engineering tasks with known fallbacks.

## 3. Phases

### Phase 0 — Workspace & tooling (1–2 days)
- Create `packages/contracts`, `engine/`, `renderer/`, `src-tauri/` skeleton
  (no behavior cutover yet).
- Root Bun workspace; `bun.lock`; `bunfig.toml`; scripts:
  `bun test`, `bun check`, `bun lint`, `bun fmt`, `bun run build:renderer`,
  `bun run build:engine` (compile sidecar).
- Move/copy shared contracts into `packages/contracts`; add protocol
  envelopes (`protocol.ts`) and bridge API re-export.
- Keep `app/` working with Node/npm for now.
- Gate: contracts unit tests pass under both Vitest (existing) and `bun test`;
  `bun check` passes on engine/contracts; CI adds new jobs without removing old.

### Phase 1 — Engine extraction (behind the current Electron app)
Goal: move `run-host` + `memory-host` logic into `engine/` and speak the new
protocol, while the current Electron renderer still works via a thin adapter
(option A: Electron main embeds/forwards to engine over loopback WS just like
the future renderer; option B: renderer uses new bridge immediately inside
Electron). Prefer **B** for renderer/store work, with an Electron bridge that
implements the same transport (`engine_info` returns port/token of local
engine; `state`/`dialog` still Electron IPC) — this validates the bridge API
before Tauri exists.

- Port `shared/contracts` (unchanged names/shapes where possible).
- Port `run-host` pieces: `pty-registry` (+ Bunt.Terminal driver), `pty-dispatch`,
  `pty-driver`, `run-store`/`run-engine` server-side, `run-host-replay`,
  harness adapters, `project-workspace`, `project-files`, `studio-session`,
  `chat-turn`, `model-catalog`, `ui` broker, workflow host.
- Port `memory-host` as `--role memory` using `bun:sqlite`; move schema.
- `protocol/server.ts` loopback HTTP+WS with auth + TypeBox validation;
  `engine_info` in Electron main returns handshake; engine spawned instead of
  `utilityProcess` fork (or first as a child process with Bun binary/TS run).
- Port `renderer/src/bridge` with engine-client + tauri adapter stub; point
  stores at it (stores keep `window.ultra` surface; bridge handles transport).
- Tests: `bun test` for engine unit/contract/PTY; Playwright browser E2E can
  now run against `renderer` + engine without Electron (new e2e fixture).
- Gate: current `npm run verify`-equivalent still passes (Electron tree
  untouched); new engine tests + browser E2E pass; PTY parity on Bun passes
  (per S1 decision).

### Phase 2 — Tauri shell (parallelizable with late Phase 1)
- Create `src-tauri` per `04-tauri-shell.md`: commands, prefs, capabilities,
  supervisor + fence, sidecar build script, App Nap guard, updater wiring.
- Minimal Tauri window loads the renderer; bridge `tauri.ts` (invoke/listen)
  replaces Electron main IPC for shell commands; `engine_info` answers from
  supervisor handshake.
- Port Electron main utilities to Rust:
  - `persistence.ts` + `project-catalog.ts` recent/prefs parts →
    `prefs.rs` (same `ultra-state.json` v2 shape, atomic write, quit flush).
  - `harness-paths.ts` login-shell PATH discovery → supervisor/env or engine
    module; final harness resolution in engine (port TS logic).
  - `appearance`, `setWindowBackground`, dialogs, `openExternal`,
    `showItemInFolder`, single-instance, updater status events.
  - Harness window: Tauri second window/iframe or keep generative UI in the
    main renderer overlay for v1 (decide; protocol/UI broker already in engine).
- Gate: Tauri dev app opens, engine starts and handshakes, Graph loads from
  `.graph`, a mock run plays in Timeline, Studio edits a file, Memory UI
  connects to memory role; packaged arm64 app builds + smoke script passes.

### Phase 3 — Surface cutover & feature parity
Cut over surface by surface in order (lowest to highest risk), each with its
existing E2E subset:

1. Shell/title-bar/theme/prefs/window controls.
2. Graph canvas read/write/undo/clipboard.
3. Runs: mock fixtures → Timeline → review sheet → Execution/PTY → live fake
   harness (real harness adapters on demand).
4. Studio editor + harness session + final form.
5. Chat turn + plan apply.
6. Memory role + provider probe + neighborhood.
7. Package/workflow surfaces (install/start/gate/cancel/artifacts).
8. Updates + packaged smoke / update lifecycle.
9. Generative UI / harness window.

- Keep `data-testid` stable; treat e2e specs as acceptance tests.
- Gate after each surface: browser E2E subset green, perf budgets green
  (startup/RSS/graph pan/PTY), no Electron-specific imports left in renderer
  for that surface.

### Phase 4 — Remove Electron & finalize Bun toolchain
- Delete `app/` Electron shell and utility process code once nothing imports
  it: `src/main`, `src/preload`, `src/run-host`, `src/memory-host` (if fully
  ported), `electron.vite.config.ts`, `electron-builder.yml`, electron deps,
  `@lydell/node-pty`, `electron-updater`, `check-node` shim restriction
  (replaced by Playwright-Node check if still needed).
- Move renderer e2e to root `e2e/`; replace `_electron.launch` fixtures with
  browser-mode fixtures + engine spawn; add Tauri WebDriver smoke on Linux.
- Switch package manager to `bun install`, lockfile `bun.lock`; scripts
  `bun test`, `bun check`, `bun lint`, `bun fmt`, `build:*`.
- CI: macOS arm64 full build+package+smoke; Linux x64 engine tests + Tauri
  WebDriver Xvfb; format/lint/check/test/ratchet.
- Release: bump version in `tauri.conf.json`; update feed manifest; sign
  app + engine sidecar; notarize; publish.

### Phase 5 — New workflow-runtime capabilities on Bun built-ins
(Can start after Phase 1 engine exists; doesn't block cutover.)
- `Bun.Archive` package pack/install; `Bun.WebView`+`Bun.Image`+`Bun.diff`
  check runners; `Bun.markdown` rendering; `Bun.cron` schedules; SQLite
  run/artifact journal; headless runner CLI mode (`ultra-engine run <pkg>`).
- Product roadmap per `docs/product/` continues.

## 4. Old → new file mapping

| Current (`app/src/...`) | Rewrite destination |
|---|---|
| `main/index.ts` (windows, IPC, dialogs, theme, updater) | `src-tauri/src/*` + bridge `invoke`s; domain IPC removed |
| `main/persistence.ts`, `project-catalog.ts` (prefs parts) | `src-tauri/src/prefs.rs` (schema v2 same), recent projects in shell |
| `main/project-files.ts`, `studio-file.ts`, `chat-file.ts`, `graph-file*.ts`, `project-catalog.ts` (fs rules) | `engine/src/fs/*` + protocol methods |
| `main/run-host.ts`, `run-host-lifecycle.ts` | `engine/src/run/*`, `src-tauri/src/supervisor/*` |
| `main/memory-host.ts` | `engine/src/memory/main.ts` (`--role memory`) |
| `main/harness-paths.ts` | `engine/src/harness/paths.ts` (+ PATH discovery in shell) |
| `main/workflow/*` | `engine/src/workflow/*` |
| `main/harness-window/*` | engine UI broker + shell window/iframe decision |
| `preload/index.ts`, `preload/harness-window.ts` | `renderer/src/bridge/*`; harness window bridge |
| `run-host/pty-registry.ts`, `pty-driver.ts`, `pty-dispatch.ts` | `engine/src/pty/*` on `Bun.Terminal` (`PtyDriver` boundary) |
| `run-host/studio-session.ts`, `chat-turn.ts`, `model-catalog.ts`, `project-workspace.ts`, `ui/*` | `engine/src/studio|chat|harness|run|ui-host/*` |
| `memory-host/sql.ts`, `store.ts`, `probe.ts`, `cli-chat.ts` | `engine/src/memory/*` on `bun:sqlite` |
| `shared/contracts/*`, `shared/workflow/*`, `shared/run-host/*` | `packages/contracts` (or engine-only modules for non-wire logic) |
| `renderer/src/**` (features, stores, components) | `renderer/src/**` with new `bridge/` |
| `app/e2e/*.spec.ts` | `e2e/*.spec.ts` (Playwright browser mode; Tauri smoke separate) |
| `app/scripts/{check-node,ratchet,workflow,gate-report}.ts` | root `scripts/` run with Bun; workflow CLI becomes engine subcommand |

## 5. Test & CI migration

| Current | New |
|---|---|
| `npm run typecheck` (`tsc --noEmit` ×2) | `bun check` (same project refs) |
| `npm run test:unit` (Vitest, Node) | `bun test` (+ jsdom/happy-dom; `--isolate` where needed); CI also `bun test --aot` for engine |
| `npm run build` (electron-vite + esbuild×4) | `bun run build:renderer` (Vite), `bun run build:engine` (Bun compile bundle/sidecar), `tauri build` |
| `npm run test:e2e` (`_electron` + Xvfb) | Playwright browser E2E against Vite + real engine; Tauri WebDriver smoke on Linux; packaged smoke script on macOS |
| `npm run ratchet` | same ratchet script under Bun; `tsExpectError` 0 |
| `lint`/format (currently none? use Bun) | `bun lint --type-aware`, `bun fmt --check` |
| `check-node.mjs` Bun-shim refusal | only for Playwright/Node tooling if needed; engine/PTY tests run on real Bun |
| `verify` chain | `bun check && bun run ratchet && bun test && bun run build && bun run e2e && bun run smoke:tauri` (platform-aware) |
| Release gate | Tauri build + signing/notarization + sidecar signature + update manifest + size/RSS report |

Rules:
- Fixtures stay deterministic; no live calls in verify; `test:e2e:harness`
  remains opt-in against `omp`.
- Keep perf budgets as failing gates; update measurement points (shell+engine
  RSS, first paint) with recorded baseline file.
- Visual baselines: re-baseline through the approved workflow after Chromium
  Playwright matches the current Electron Chromium look; then add a WebKit
  spot-check record.

## 6. Risk register

| # | Risk | Likelihood | Impact | Mitigation | Verification |
|---|---|---|---|---|---|
| R1 | `Bun.Terminal` lacks pause/resume/shape needed for flow-control parity (XOFF/XON) | Medium | High | Spike S1; if needed keep node-pty driver/adapter or tiny Rust PTY role; never remove the fallback until parity is proven | burst/backpressure + existing PTY suites under Bun |
| R2 | WKWebView renders xterm WebGL / xyflow / CodeMirror differently or blows budgets | Medium | Medium–High | Spike S2; DOM fallback for xterm; test Safari/WebKit specifics (CSS `@property`, oklch, fonts, IME); keep Vite build | perf numbers + UI checklist on macOS arm64 |
| R3 | macOS App Nap/WKWebView throttling silently delays background events (~60 s) again | Medium | High | `backgroundThrottling: "disabled"` + `NSProcessInfo.beginActivity`; minimize-window output test | automated/manual background-output latency assertion |
| R4 | No `tauri-driver` on macOS → E2E coverage gap for native shell | High | Medium | Comprehensive Playwright browser E2E + Rust tests + Linux WebDriver smoke + packaged macOS launch/handshake/fixture smoke + debug self-test bridge | documented coverage map; every shell command unit-tested |
| R5 | AOT compile incompatibilities / asset embedding pitfalls / host-only builds | Medium | Medium | Spike S5 + `bun check --aot`/`bun test --aot`; static imports for assets; per-OS CI runners; no dynamic require/plugins | compiled binary tests + size/start gates |
| R6 | Binary/event transport mismatch or backpressure under WKWebView | Low–Med | High | Use loopback WS binary frames (not Tauri Channel); ping probe first (retro lesson); `Value.Check` guards; bounded queues/ring | S3 ping/burst + replay tests |
| R7 | Sidecar packaging/signing/notarization fails on macOS | Medium | High | Build/sign sidecar explicitly; verify `codesign --verify --deep --strict`; hardened runtime; CI dry run early | packaged smoke on clean machine |
| R8 | Loopback server exposed/leaked token | Low | High | Bind 127.0.0.1; random token; first-frame auth; reject missing token; no token in logs/prefs/URLs; CSP connect-src lock | auth tests + log scan |
| R9 | Bun runtime ownership/direction (Anthropic) or breaking changes (1.5 defaults) | Low–Med | Medium | MIT/open source; protocol isolates UI; pin version; keep engine TS runnable on Node? (optional fallback) | dependency review; version pin/upgrade policy |
| R10 | Regression in crash isolation when merging roles into one binary | Low | Medium | Two OS processes per role; separate ports/tokens; crash-fence tests per role; never restart in-flight run | supervisor tests + kill -9 simulations |
| R11 | Scope creep: rewriting renderer/UX during port | Medium | High | Renderer change freeze during Phase 1–3 (bridge/config only); design changes wait for Phase 5 | review rule per PR |
| R12 | Old Tauri retro defects recur (coalescer starvation, stale dispose race, early writes, envelope mismatch) | Medium | High | Each has explicit mitigation in `05-bun-engine.md`/`06-renderer-port.md`/`08-adr-log.md` + regression tests | targeted tests listed in spike S1/S3 |

## 7. Definition of done (rewrite complete)

- [ ] No Electron/electron-vite/electron-builder/electron-updater/@lydell/node-pty/node:sqlite deps anywhere.
- [ ] `ultra-shell` (Tauri 2) packaged for macOS arm64 (minimum) with signed embedded `ultra-engine`; builds reproducible in CI per target.
- [ ] `ultra-engine --role run|memory` compiled with Bun AOT (`--trim --asset`); starts <500 ms to handshake; crash fence verified.
- [ ] Renderer runs unchanged in functionality on WKWebView (and dev Chromium for CI), `window.ultra` bridge surface covered by tests; no direct Tauri imports outside `bridge/`.
- [ ] All current surfaces + workflow features pass ported Playwright browser E2E + engine unit/contract tests; PTY parity suite passes on real Bun; no live models in verify.
- [ ] Perf budgets met and recorded (cold start, RSS, graph pan, PTY flow); ratchet (`@ts-expect-error` 0, line limits) enforced.
- [ ] Quit flush + updates + sidebar/theme/window controls verified packaged.
- [ ] Docs: current docs updated to point to rewrite; this folder stays as reference/ADR history.
- [ ] Product roadmap features (workflow packages/checks/gates on Bun.WebView/Image/diff/Archive/cron) have at least their engine foundations in place and tested with fixtures.

## 8. Suggested sequencing summary

```
Week 1      S1 (PTY), S3 (transport), S4a (Tauri hello-world + sidecar)
Week 2      S2 (WKWebView UI parity), S5 (AOT audit), Phase 0 tooling
Week 3–4    Phase 1 engine extraction behind Electron bridge (contracts, protocol, run, memory)
Week 4–5    Phase 2 Tauri shell (supervisor, prefs, dialogs, updater, packaging)
Week 5–7    Phase 3 surface cutover + ported E2E (graph → runs/PTY → studio → chat → memory → workflow)
Week 7–8    Phase 4 delete Electron, CI/release finalize; Phase 5 Bun built-in checks/packages
```

(Estimates assume one experienced engineer; parallelize renderer E2E porting
and workflow check runners if more people are available. Do not start Phase 3
surface cutover before S1/S2/S4 outcomes are known.)
