# 08 — ADR log, rejected alternatives, historical defect mapping

> Decisions are numbered ADR-R1… and are binding for the rewrite until
> superseded by a new entry here. "Rewrite" = new `ultra-shell` /
> `ultra-engine` / `renderer` tree described in `README.md`.

## ADR-R1 — Ditch Electron; use Tauri 2 (Rust) shell + OS webview

- **Status:** Accepted (2026-12-21)
- **Context:** Electron ships a full Chromium + Node stack for a window/menu/
  dialog/updater host. The rewrite already moves the runtime to a standalone
  Bun engine, so the shell only needs to host the React webview and native
  desktop glue. Tauri 2 provides a small Rust binary using WKWebView (macOS),
  WebView2 (Windows), WebKitGTK (Linux), with capabilities/permissions,
  sidecar support, dialog/updater plugins, and smaller bundles.
- **Decision:** `ultra-shell` is a Tauri 2 Rust crate. Renderer stays React 19
  + Vite + Tailwind + existing libraries. The engine is an external sidecar.
- **Consequences:**
  - ✅ Smaller install/startup/memory for the shell; Rust ownership of native
    features; strong capability allowlist; sidecar lifecycle is explicit.
  - ⚠️ WebView fragmentation (WKWebView vs Chromium) — visual/WebGL/IME checks
    needed; `tauri-driver` has no macOS support — E2E strategy changes;
    App Nap/background throttling must be explicitly disabled and tested.
  - ⚠️ macOS signing/notarization must cover the nested engine binary too.
- **Rejected:** Keep Electron (shell no longer justified once engine is
  external; keeps Chromium footprint and Electron update/security churn).

## ADR-R2 — Engine is TypeScript compiled by Bun, not Rust

- **Status:** Accepted
- **Context:** Ultra Ralph has ~31.7k lines of TypeScript domain logic,
  TypeBox contracts, harness adapters, PTY scheduling, workflow runtime, and
  tests. References (Claude Code, OpenCode, omp) show agent engines shipping
  on Bun at scale, with AOT compilation (`bun compile`) cutting memory/CPU
  40% on Claude Code. Bun itself is now written in Rust, giving much of the
  systems-runtime benefit without rewriting the domain.
- **Decision:** `ultra-engine` is TypeScript, bundled/compiled by Bun into a
  standalone binary (`bun build --compile --trim --asset …`), run as two roles
  (`--role run`, `--role memory`). Keep a `PtyDriver` seam so a native
  adapter can substitute if needed.
- **Consequences:**
  - ✅ Reuse existing engine logic, contracts, and tests; one binary; no Node
    dependency; fast iteration; Bun built-ins replace many npm/native deps.
  - ⚠️ AOT constraints: host-platform build per target, type errors fail the
    build, embedded assets/`--asset`, no dynamic-loading/`eval`; CI matrix.
  - ⚠️ Bun runtime evolution/ownership (MIT, Anthropic) — pin versions, keep
    protocol in contracts, verify upgrades.
- **Rejected:** Rewrite engine in Rust (double rewrite cost, loses TypeBox
  code reuse, no measured need once Bun is Rust-backed and AOT-compiled);
  Node runtime (AOT/PTY/built-in ecosystem weaker; still needs Node install
  or pkg bundle).

## ADR-R3 — Keep the React renderer; port only the bridge

- **Status:** Accepted
- **Context:** The renderer is the bulk of product value and UI complexity
  (graph canvas, terminals, editor, memory, chat). Rust UI toolkits (GPUI,
  iced, egui, Slint) would require reimplementing xterm, CodeMirror, xyflow,
  markdown/diff/PDF rendering, accessibility, and the design system.
- **Decision:** Keep React 19 + MobX + xyflow + xterm 6 + CodeMirror 6 +
  Radix/Tailwind v4/UI. Replace `window.ultra` Electron preload with a
  renderer-side bridge whose surface matches the old `PreloadApi` shape, but
  routes shell actions via Tauri `invoke` and domain traffic via loopback
  engine HTTP/WS. Keep Vite for the renderer initially; re-evaluate Bun bundler
  later.
- **Consequences:** Minimal store/component churn; sync preload members that
  cannot stay sync become bootstrap-cached/async edges (documented in
  `06-renderer-port.md`). A renderer change freeze applies during migration
  except bridge/config adaptations.

## ADR-R4 — Engine is a standalone local server; clients connect over loopback HTTP + WS

- **Status:** Accepted
- **Context:** Prior Tauri retro showed binary `Channel` payload surprises and
  channel/firehose fragility; Electron's `webContents.send` worked because
  structuredClone carried `Uint8Array`. The engine must also serve headless
  CLI, CI, optional TUI/editor/remote clients, not just one webview.
- **Decision:** Engine `Bun.serve` on `127.0.0.1:0` with per-process random
  bearer token. Request/response via HTTP `POST /v1/rpc`; server-pushed
  events via text WS `/v1/events`; PTY control text + chunk bytes via binary
  WS `/v1/pty`. First-frame `hello` auth; TypeBox validation both ends;
  optional Unix socket for CLI clients later. Tauri IPC carries only shell
  lifecycle/native actions.
- **Consequences:** Multiple clients and headless mode for free; no Tauri
  channel binary dependence; binary frames avoid base64. Requires explicit
  auth/loopback/CSP hardening and reconnect/replay logic in the bridge
  (ported from `run-host-replay.ts`).
- **Rejected:** Tauri `invoke`/`Channel` for the PTY firehose (fragile high-rate
  transport; caches envelope assumptions); Electron IPC proxies (reintroduces
  shell in data path); SSE for PTY bytes (base64/overhead, no bidirectional
  input).

## ADR-R5 — Bun.Terminal as the PTY backend behind a driver seam

- **Status:** Accepted pending Spike S1 parity
- **Context:** `Bun.Terminal` is built-in across macOS/Linux/Windows (ConPTY).
  Removing `@lydell/node-pty` removes a native N-API dependency and the
  "real Node only" test restriction. Flow control/backpressure semantics must
  match the current ring/XOFF/XON design.
- **Decision:** Implement `BunTerminalDriver`; keep `PtyDriver` interface and
  current registry/dispatch/ring tests unchanged. If S1 fails on
  backpressure/process-group parity, retain node-pty driver or a tiny Rust
  PTY sidecar; do not weaken the flow-control budget.
- **Consequences:** Requires real-Bun verification on macOS/Linux and careful
  kill/ready-gate tests. `pty-registry.test.ts`, `pty-dispatch.test.ts`,
  `pty-e2e` fakes are the acceptance gate.

## ADR-R6 — Structured harness modes first; PTY/TUI stays as an interactive adapter

- **Status:** Accepted
- **Context:** Codex (`app-server` JSON-RPC, thread/turn/item events, approvals)
  and Grok (ACP, headless) expose structured protocols; current Ultra Ralph
  defaults to PTY + exit codes and already carries structured adapter shims.
- **Decision:** Engine adapters prefer structured protocols where a harness
  supports them (Codex app-server, Grok ACP, Claude/Gemini stream-json) and
  derive completion/state/approvals from protocol events + declared
  outputs/checks. PTY/TUI remains for interactive runs and unverified harnesses,
  preserving current live-run semantics (output+exit 0 completes; early/exit≠0
  fails; retries ≤2; stop kills waiting agent only; one agent at a time; no
  transcript piping).
- **Consequences:** Better gates/artifacts/replay; harness adapters have two
  modes and must stay tested with deterministic fakes. No protocol change to
  the "no caller/bus/payload pipe" product rule.

## ADR-R7 — Loopback port + token generated by engine; shell supervises lifecycle

- **Status:** Accepted
- **Context:** Engine must be independent, crash-isolated, and loopback-safe;
  Tauri shell must spawn/observe it without proxying traffic.
- **Decision:** Engine prints one `ULTRA_ENGINE_READY` JSON line (port, token,
  protocol, pid) on stdout; Rust shell parses with timeout, stores token only
  in memory, answers `engine_info`. Crash fence mirrors current 3/30 s with
  backoff 0/250/500 ms cap 2 s; in-flight runs never auto-reposted.
  Shutdown is authenticated `POST /v1/shutdown` (graceful) then SIGTERM→SIGKILL
  with process-group/`--no-orphans` safety.
- **Consequences:** No token on disk/logs/URLs; renderer gets it over Tauri
  invoke on demand; WebView CSP only allows loopback connect-src. If port bind
  fails, engine handshake fails/timeout and the fence applies.

## ADR-R8 — App Nap/background-throttling defense in both layers

- **Status:** Accepted
- **Context:** Previous Tauri/Rust variant lost ~60 s of background output
  under macOS App Nap (WKWebView JS suspended). Electron solved it with
  `backgroundThrottling: false` + `powerSaveBlocker`. Ignoring this breaks every
  background-output/CI assertion.
- **Decision:** Tauri window config `backgroundThrottling: "disabled"`; Rust
  `NSProcessInfo.beginActivity` with `UserInitiated |
  IdleSystemSleepDisabled` held while engine children/sessions are alive (or
  app lifetime initially); equivalent Windows execution-state guard if needed.
  Add background-output latency assertion to E2E/perf.
- **Consequences:** Must verify Tauri/WebKit mapping on target macOS in Spike
  S2; macOS app may prevent idle sleep during active runs (intended, mirrors
  current powerSaveBlocker).

## ADR-R9 — Prefs stay shell-owned; project/domain files stay engine-owned

- **Status:** Accepted
- **Decision:** Shell owns `ultra-state.json` v2 at app config dir (same shape;
  recentProjects ≤8, open, memory provider prefs, run summaries ≤20, atomic
  writes/coalescing/quit flush). Engine owns `.graph`/`.studio.json`/
  `.chat.json` and workflow/run artifacts under the opened project/app data.
  Theme remains renderer `localStorage` key `ultra.theme`. Quit flush uses a
  `shell:closing` close-request handshake (no sync IPC).
- **Consequences:** One writer per file preserved; renderer bridge splits
  state (`invoke prefs_*`) from domain (`rpc`). Path safety rules all live in
  engine; shell only picks directories.

## ADR-R10 — Update mechanism is Tauri updater + signed sidecar packaging

- **Status:** Accepted
- **Decision:** Tauri updater plugin with pubkey and signed manifests replaces
  `electron-updater` (feed override for tests becomes a shell-level env in
  unpackaged/debug builds). macOS bundle signs/notarizes both `.app` and nested
  `ultra-engine` sidecar; update status events feed the existing title-bar UI
  states. `tauri build` targets macOS arm64 first, then others per CI runners.

## Historical Tauri-variant defects → rewrite mitigations

From `docs/learnings/tauri-variant-retro.md` (a deleted earlier Tauri 2 + Rust
`portable-pty` attempt). Each defect gets an explicit owner and test now:

| # | Historical defect | Rewrite mitigation | Where |
|---|---|---|---|
| 1 | **Coalescer starvation** — flush timer only evaluated after blocking read returned, starving single bursts | Engine PTY coalescer timer runs independently (`setInterval`/timer flush every 16 ms or at 64 KB); never gated on read callbacks. Regression test: emit one isolated burst, assert flush within ~16 ms | `05-bun-engine.md` §4; `pty-registry.test` |
| 2 | **Early writes discarded** — writes before child attached to slave vanished (macOS) | Ready-gate every dispatch/user write on first observed output (bounded wait for silent programs), then quiet-gate for dispatch; never write pre-attach | `05-bun-engine.md` §4 |
| 3 | **Stale async dispose race** — late cleanup deleted newer pool/sink; concurrent attach out-of-order | Generation tokens on attach/detach (engine registry + renderer `TerminalPool`); only newest token installs/removes; serialize attach/detach per session | `03-architecture.md` §5; `05-bun-engine.md` §4; `06-renderer-port.md` §3 |
| 4 | **Channel payload format** — `InvokeResponseBody::Raw` lost on Tauri channel; `Vec<u8>` replayed as JSON number arrays | Do not use Tauri channels for PTY/stream; binary WebSocket frames with explicit framing; verify with 2-line ping/burst probe before building on it | ADR-R4; `07-migration-plan.md` S3 |
| 5 | **macOS App Nap** — unfocused WKWebView suspended JS; channel deliveries ~60 s late | `backgroundThrottling: "disabled"` + `NSProcessInfo.beginActivity` guard; background-output latency test | ADR-R8; `04-tauri-shell.md` §7 |
| 6 | **Event envelope mismatch** — relay emitted `{event: …}` while store discriminated bare `type`; updates silently no-op'd | Single contracts package + one `dispatch.ts`; bare typed payload shapes preserved; `Value.Check` guards in bridge/dev/tests; ping/hello probe before debugging higher layers | `03-architecture.md` §3; `06-renderer-port.md` §1 |

Process lessons from that retro are also adopted: fixtures-as-specs for every
harness; canonicalized trust paths; dispatch echo verification with Enter
retry; assert built artifacts contain new strings before debugging; real Node
(not Bun shim) for Playwright until verified; keep the slice sequencing so each
phase stands alone.

## Additional rejected alternatives

| Alternative | Why rejected |
|---|---|
| **GPUI / iced / egui / Slint** GUI rewrite | Wrong layer; reimplement editor/terminal/canvas/accessibility; no reference product uses them for this class of UI; existing perf budgets met by web stack |
| **Tauri shell hosting all Electron utility processes unchanged** | Fails the engine-first goal; keeps Node runtime and Electron-coupled boundaries; no headless/multi-client protocol |
| **Tauri `invoke`/channel for all IPC (no WS server)** | Fragile high-volume binary transport; no headless/CLI reuse; prior negative retro finding |
| **Single Bun engine process for run + memory** | Loses crash isolation between PTY/harness crashes and SQLite/provider store; current app explicitly protects that boundary; cost of two processes is small (one binary, two spawns) |
| **Keep `node-pty` by default** | Native addon rebuild/bundling pain; Bun.Terminal built-in; only retained as a spike fallback |
| **Cross-compile AOT binaries from one runner** | Bun 1.5 `bun compile` is host-platform only; build on per-target CI runners (documented) |
| **`--no-compile-runtime` shared runtime for shipping** | Version skew/ops complexity; only considered for dev/footprint experiments |
| **Replacing Vite immediately with `bun build` for renderer** | Not required for the rewrite win; do as separate spike after Phase 2 to avoid too many variables at once |
| **Unified portless Tauri-only design without loopback server** | Same as invoke-all rejection; blocks Runner/TUI/remote surface plans |
| **Dynamic plugin loading/eval in compiled engine** | AOT restrictions and security; embed code or declare statically |

## Open decisions to close during implementation

1. Is `Bun.Terminal` backpressure controllable via API, XOFF bytes, or does it
   need a native fallback? (Spike S1)
2. Exact Tauri 2 API names/features: `resolve_external_bin`, window
   `backgroundThrottling` key, `NSProcessInfo` binding crate/features; confirm
   against installed docs crate at implementation time. (Spike S4)
3. Harness window: second Tauri webview window vs sandboxed iframe in main for
   v1; capability set for each. (Phase 2)
4. Whether `memory` role keeps its own WS event channel or only HTTP RPC (it
   has few server-pushed events today). (Phase 1)
5. Whether workflow run journal lives in `memory.sqlite` or separate
   `runs.sqlite`. (Phase 1/5)
6. Minimum macOS version after WebKit CSS/JS feature verification (12 vs 13+).
   (Spike S2)
7. Updater endpoint/key ownership and CI release runner topology. (Phase 4)
