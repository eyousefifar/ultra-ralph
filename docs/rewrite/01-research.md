# 01 — Research: first principles, reference teardowns, synthesis

> Created 2026-12-21. This is the evidence base for the rewrite decisions.
> It does not defer to the current repo's stack docs; it re-derives the target
> from the work Ultra Ralph actually has to do.

## 1. First-principles decomposition

Strip away screens and stacks. What must exist for a "local-first cockpit for
graphs of coding-agent nodes" to work?

### 1.1 The irreducible jobs

| # | Job | Why it cannot be outsourced |
|---|---|---|
| J1 | **Run external harnesses as local OS processes** | Harnesses are CLIs with their own auth, tools, updates, and TUI/structured modes. Needs PTY, signals/process groups, env, cwd, PATH discovery, crash handling. |
| J2 | **Carry a durable domain model** | graph → node/edge, run → ordered agents, step/session → events/artifacts, Studio drafts/versions, chat plans, memory facts/vectors. Must survive restart, replay, and multiple clients. |
| J3 | **Enforce boundaries and safety** | project path rules, isolated workspace copies, typed contracts, sandboxed UI, no secret leakage across processes, bounded memory/backpressure. |
| J4 | **Let a human compose and observe** | graph canvas, live terminals, markdown editor, chat, memory graph. Dense text + rich interaction + accessibility. |
| J5 | **Persist locally and upgrade** | atomic file writes, prefs, SQLite, signed/auto updates, crash recovery. |

### 1.2 What is *not* irreducible

- The desktop shell brand (Electron vs Tauri vs native).
- The process host language (Node vs Bun vs Rust) *as such*.
- The UI framework (React is replaceable in theory).
- The wire encoding, as long as it is typed and efficient.

### 1.3 Failure classes to design against

Bugs in this product class cluster in four places:

1. **Process/lifecycle races** — early PTY writes lost, stale async dispose
   deleting newer state, attach races, crash loops, orphaned harnesses.
2. **Protocol/shape mismatch** — event envelope field names, binary payload
   encoding surprises, schema drift between processes.
3. **Backpressure/bounds** — unbounded terminal buffers, JSON firehose
   congestion, SQLite write amplification, runaway file reads.
4. **Platform suspension/throttling** — macOS App Nap/WKWebView suspension of
   background JS, webview fragmentation (WKWebView vs WebView2 vs WebKitGTK).

The reference products below all solved these at the **engine boundary**, not
in UI code.

## 2. Reference teardowns

### 2.1 OpenAI Codex (`openai/codex`)

**Observed shape**

- Rust workspace (`codex-rs`, 100+ crates) with `codex-core`, `codex-tui`,
  `codex-app-server`, `app-server-protocol`, transport, clients, sandboxing,
  MCP, plugin/connector crates.
- `codex app-server` is a long-lived child process speaking **bidirectional
  JSON-RPC 2.0 over stdio (JSONL)**. The `"jsonrpc":"2.0"` header is optional
  on the wire. Methods cover:
  - lifecycle: `initialize`
  - threads/turns: `thread/start|resume|fork|archive|list|read|name/set`,
    `turn/start|steer|interrupt`, `review/start`
  - command execution: `command/exec`, `write`, `terminate`, `resize`
  - filesystem: `fs/readFile|writeFile|createDirectory|readDirectory|remove|copy|watch|unwatch`
  - config/models/accounts: `model/list`, `account/login/start|read`, `config/read|batchWrite`
  - tools/plugins: `mcpServer/tool/call`, `skills/list`, `hooks/list`, `plugin/list|install`, `app/list`
- Server notifications are **semantic events**: `thread/started`,
  `turn/started|completed`, `item/started|completed`,
  `item/agentMessage/delta`, `item/reasoning/summaryTextDelta`,
  `command/exec/outputDelta`, `process/outputDelta|exited`, `fs/changed`,
  `turn/diff/updated`, `turn/plan/updated`, rate limits/warnings.
- Approvals are server→client requests (e.g.
  `item/commandExecution/requestApproval`), including human-only checkpoints
  when `requiredHumanApproval` is initialized. Reconnecting clients replay
  unfinished items best-effort on `thread/resume`.
- Persistence lives in `~/.codex` SQLite DBs (`state_*.sqlite`, logs, goals)
  and rollout files — separate from Electron/browser app data.

**Clients**

- `codex-tui` (Ratatui 0.30, crossterm) is a client.
- VS Code extension is a client (the app-server README explicitly calls
  app-server the interface behind rich clients).
- Codex Desktop is an **Electron 42 + React 19 + Vite** app that bundles its
  own `codex` binary and **supervises its own `codex app-server` child**
  instead of using the shell's `codex` on `$PATH`. It uses TanStack Query for
  server/async state, a signal/atom layer for UI state, Tailwind-v4 style
  utilities + tokens + CSS Modules, ProseMirror, Markdown/Highlighter, Mermaid,
  KaTeX, PDF.js, xterm-ish terminal, and strict CSP + contextIsolation preload
  with sender checks. Renderer↔main is a narrow message bus; main owns the
  native side and app-server lifecycle. Main also keeps bundled `node-pty`,
  `better-sqlite3`, and native helpers for its host duties.
- Remote mode uses `app-server --listen unix://…` / `proxy` with socket
  machinery; local desktop defaults to its own child.

**Lessons for Ultra Ralph**

1. The engine as a standalone, protocol-speaking process is the product moat.
2. "thread / turn / item" is a clean generic vocabulary; Ultra's equivalent is
   graph / run / step(session) / events+artifacts. Keep it explicit.
3. Streaming semantic events, not raw stdout, is what makes rich UI possible
   (and what checks/gates/replay need).
4. Electron survives at the top only as a shell around a bundled runtime.
   The shell/runtime split — not the Electron choice — is the transferable part.
5. Do not copy the scale (100+ crates, plugin marketplace, computer-use
   helpers). Copy the boundary discipline.

### 2.2 Grok Build (`xai-org/grok-build`)

**Observed shape**

- Rust workspace synced from the xAI monorepo. Crate layout:
  - `xai-grok-pager` — TUI (scrollback, prompt, modals, rendering);
    `xai-grok-pager-bin` is the composition root.
  - `xai-grok-shell` — agent runtime + **leader / stdio / headless entry points**.
  - `xai-grok-tools` — tool implementations (terminal, file edit, search…).
  - `xai-grok-workspace` — host filesystem, VCS, execution, checkpoints.
  - Other codegen crates: ACP (`xai-acp-lib`), config, MCP, hooks, skills,
    memory, markdown/mermaid, sandbox, session events/search, sqlite journal,
    plugin marketplace, permission rules, etc.
- Dependencies: `ratatui 0.29` + `crossterm 0.28`, `portable-pty 0.9`,
  `tokio`, sqlite journal, local ratatui inline/textarea forks,
  `xai-grok-pager-pty-harness` for PTY-driven TUI testing.
- Distribution: **one binary** serving three surfaces —
  1. full-screen interactive TUI,
  2. headless mode for scripting/CI,
  3. embedded in editors via **Agent Client Protocol (ACP)**.
- No GPUI; no Tauri; no Electron GUI.

**Lessons for Ultra Ralph**

1. One runtime binary, many surfaces (TUI, headless, editor, desktop client)
   is the same pattern as Codex without the Electron layer.
2. A dedicated PTY harness crate for testing your own TUI/PTY behavior is
   worth copying (Ultra's fakes + PTY e2e already do this).
3. Per-crate ownership maps cleanly to modules inside a Bun engine: protocol,
   PTY/workspace, tools/adapters, SQLite journal, markdown, checks.
4. `portable-pty`/`Bun.Terminal`/`node-pty` are interchangeable adapters if
   the registry/flow-control semantics above them are correct.

### 2.3 ChatGPT desktop / Codex desktop app

**Observed shape (Kitze breakdown, build 26.519.22136)**

- Electron 42, React 19 renderer compiled with Vite, Forge-based package
  metadata, bundled runtime binaries (`codex`, `node`, `node_repl`, `rg`),
  plugins (browser, chrome, computer-use, latex), native `.node` modules.
- Process tree: `Codex` main → `codex app-server` child; tool runtimes can
  spawn their own `codex app-server --listen stdio://`.
- Renderer: TanStack Query keyed on app-server methods with
  `query-cache-invalidate` broadcasts; custom signals/atoms for UI state;
  persisted atom state synced through main; shared object snapshot; preload
  bridge with `sendMessageFromView`/`message-for-view`; fetch-like abstraction
  mapping `vscode://codex/<method>` to app-server.
- Security: contextIsolation, allowlisted preload, sender validation in main,
  restrictive CSP (default-src none; script self + specific wasm/eval; frames
  self/blob/OpenAI sandbox; connect self + OpenAI endpoints).
- Updates/telemetry: Sparkle on macOS + Sentry.
- OpenAI acquired/moved the desktop experience to this app: **Electron was
  chosen over native Swift** for the rich desktop surface.

**Lessons for Ultra Ralph**

1. The desktop client is not the runtime; it supervises a bundled runtime
   binary. Your `ultra-shell` should do the same with `ultra-engine`.
2. The renderer data layer wants: typed request/response cache + streamed
   invalidation/events. Ultra already has MobX stores; keep the per-domain
   store model and feed it from typed protocol events instead of inventing
   TanStack Query.
3. Strict CSP and a narrow preload/bridge are kept — do not widen them when
   moving to Tauri.
4. Native modules in the shell are normal; don't try to put everything in the
   webview. But prefer Rust/Python-free built-ins for shell duties.

### 2.4 OpenCode (`anomalyco/opencode` / `sst/opencode`)

**Observed shape**

- A TypeScript/Bun monorepo: `packages/opencode` (server/engine),
  `packages/tui` (SolidJS + `@opentui`), `packages/sdk`, `packages/client`,
  `packages/plugin`, `packages/desktop` (a separate Rust/Rune desktop
  workspace), `packages/ai` + `packages/ai-rs`, plus a Rust CLI client
  (`packages/cli-rs`).
- Runtime is **Bun**, not Node: `Bun.file`, Bun bundler, Bun runtime for
  plugins, `bun-pty` for PTYs, SQLite for sessions.
- **Client/server split**: the engine is a background local server
  (default `127.0.0.1:4096`) exposing an **OpenAPI 3.1 HTTP API + SSE**
  event stream; the TUI process is a *separate* client that runs no
  application logic itself. Web/Electron/editor (ACP)/bots are clients of the
  same server. Session storage: SQLite.
- Engine dependencies are layered: Schema → Core and Protocol → Server;
  clients may depend on Schema+Protocol but never Core/Server.
- Plugin/skill/session generation is Bun-driven; build scripts run with `bun`.

**Lessons for Ultra Ralph**

1. Direct precedent for the exact rewrite shape: **Bun engine server +
   separate UI clients**.
2. Keep the engine dependency direction strict; the renderer must import only
   contracts, never engine internals.
3. HTTP/SSE works well for semantic events; for binary PTY chunks, add a
   WebSocket channel with binary frames (Ultra's PTY volume is higher than
   OpenCode's text streams).
4. OpenCode's desktop moved to a separate Rust UI experiment, showing both
   that the engine-first split survives UI churn and that the UI stack is
   replaceable. Ultra chooses Tauri + React rather than a custom Rune/WebGPU
   desktop, to preserve the existing renderer and ecosystem.

### 2.5 oh-my-pi (`omp`, `can1357/oh-my-pi`)

**Observed shape**

- Coding agent with Rust native package (`packages/natives`) compiled to
  `@oh-my-pi/pi-natives`, plus a TypeScript agent.
- Distributed as a **Bun-compiled standalone binary** (`bun build --compile`),
  with precompiled bytecode, host-arch-specific builds and SHA-256 verified
  installs. `import.meta.dir` resolves under `/$bunfs/root/` in compiled mode.
- Ultra Ralph's own `app/scripts/omp-harness/` already uses `omp` (and `omp`'s
  GLM subscription) to exercise every harness adapter — so the rewrite tests
  against a Bun-native harness.

**Lessons for Ultra Ralph**

1. Bun-compiled binaries are mainstream for shipping agent CLIs, including
   ones this project already depends on for tests.
2. Bundling/asset path pitfalls (`/$bunfs`, `--asset`, precompiled bytecode)
   are known and documented — see `02-bun-platform.md` §3 and
   `05-bun-engine.md` §2.
3. Compiled natives can stay a Rust sidecar if ever needed; Bun FFI/N-API
   exist, but Ultra should avoid native addons via built-ins first.

### 2.6 Claude Code (Anthropic)

- Ships to millions of users as a **Bun single-file executable** (no install
  step/startup lag), per Bun's homepage.
- Moved from Bun JIT to `bun compile` AOT in v2.1.339: **−40% memory, −40%
  CPU, +20% startup, −22% binary size**; startup up to 4.7× faster than JIT.
- Bun joined Anthropic in Dec 2025; Bun is positioned as infrastructure for
  Claude Code, Claude Agent SDK, and future agent products.

**Lessons for Ultra Ralph**

1. AOT-compiled Bun is production-proven for a long-running agent process.
2. Engine battery/startup savings are real; the engine binary is the right
   place to spend them.
3. Strategic alignment: the runtime you compile your engine with is the same
   one the dominant harness ecosystem is built on.

### 2.7 Bun platform itself (details in `02-bun-platform.md`)

- Rewritten in Rust in Bun 1.4; 1.5 replaced 16 C/C++ libs with Rust.
- Built-in `Bun.Terminal` PTY, `Bun.WebView` headless browser,
  `Bun.Image`, `Bun.markdown`, `Bun.diff`, `Bun.Archive`, `Bun.cron`,
  `Bun.serve` (HTTP/2, HTTP/3 experimental, WebSockets with backpressure),
  `bun:sqlite`/`Bun.SQL`, `Bun.redis`, `Bun.s3`, `Bun.$`.
- `bun compile` AOT, `bun check`, `bun lint`, `bun fmt`, `bun test` (Vitest
  compatible), `bun install` (text lockfile).

## 3. Synthesis: what the winners share

| Property | Codex | Grok Build | OpenCode | Claude Code (runtime) | Ultra Ralph target |
|---|---|---|---|---|---|
| Engine independent of UI | Rust app-server | Rust shell/TUI split | Bun server | Bun executable | **Bun engine binary** |
| Multiple surfaces per engine | TUI, VS Code, desktop, SDK | TUI, headless, ACP | TUI, desktop, web, editors | CLI/SDK | Electron→**Tauri**, CLI/headless, optional TUI/ACP |
| Typed protocol boundary | JSON-RPC app-server | ACP + CLI | OpenAPI+SSE | internal | **typed WS/HTTP protocol + TypeBox** |
| Semantic event model | thread/turn/item | session events | message parts/tool events | — | **run/step/session/event/artifact** |
| Structured harness modes first | yes | yes | yes | yes | **yes; PTY/TUI is an adapter** |
| SQLite local persistence | yes | yes | yes | yes | **yes (`bun:sqlite`)** |
| Safety/approvals in engine | sandbox/approval APIs | permission rules/sandbox | permissions | permissions | **path rules, workspace copy, gates/checks** |
| Runtime for engine | Rust | Rust | TypeScript on Bun | TypeScript compiled by Bun | **TypeScript compiled by Bun** |

**Conclusion**

- The portable, high-value layer is a **standalone engine with a typed event
  protocol** and **structured harness adapters**.
- No reference uses a GPU-first Rust UI toolkit (GPUI) for this class of app;
  rich desktop surfaces are Electron/React or Tauri-compatible web UIs, and
  terminal surfaces are Ratatui.
- TypeScript-on-Bun is now a proven engine runtime for agents (Claude Code,
  OpenCode, omp) with AOT compilation closing most of the startup/memory gap
  to Rust while reusing Ultra's 31k lines of TS domain logic and TypeBox
  contracts.
- Tauri 2 is the reasonable shell rewrite: a small Rust process that hosts the
  existing React renderer in the OS webview and supervises the Bun engine
  sidecar. The old "Do not Tauri" decision was made against *moving the whole
  app to Tauri while keeping Electron's utility-process assumptions* and
  against a large Tauri+Rust rewrite; the new design keeps the engine
  UI-independent, which is exactly what the previous Tauri variant lacked.

## 4. What to copy vs. explicitly not copy

**Copy**

- Engine binary + protocol + semantic events (Codex, OpenCode, Grok).
- Thin clients; renderer sees contracts only (OpenCode layering).
- Bundled/supervised sidecar binary from the shell, not PATH lookup (Codex).
- Strict CSP/capabilities and narrow bridge (Codex desktop, current Electron app).
- Structured-first harness adapters; PTY as one mode (Codex/Grok/OpenCode).
- Fixtures-as-specs + deterministic fakes (Grok pty harness, current repo).
- Bun AOT compilation and tooling consolidation (Claude Code, omp).

**Do not copy**

- Codex's 100+ crate scale / plugin/computer-use sprawl for v1.
- Grok's mono-repo sync process and custom TUI forks; Ultra is a GUI cockpit.
- OpenCode's default port model without auth hardening (Ultra must require a
  per-launch token; code generation/client IDs never grant access).
- Electron's Chromium weight or `node-pty` native-addon rebuild pain.
- Tauri `Channel` for high-volume PTY bytes without a ping/throughput probe.
- GPUI/iced/egui/Slint for the UI: you'd reimplement CodeMirror, xterm,
  xyflow, accessibility, and PDF/artifact rendering for no measured gain.

## 5. Open questions for the rewrite (tracked in `07-migration-plan.md`)

1. Does `Bun.Terminal` sustain the PTY parity suite (ring, coalesce, replay,
   XOFF/XON, dispatch, child reaping) on macOS arm64 and Linux x64?
2. Does WKWebView hold xterm WebGL, CodeMirror 6, and xyflow within the
   existing frame budgets, including background/minimized runs?
3. What is the exact E2E story on macOS without `tauri-driver`? (Playwright
   browser renderer suite + Rust tests + Linux WebDriver + packaged smoke.)
4. Package size and startup after `bun compile --trim` + Tauri bundle.
5. Do any engine dependencies break under AOT/bun-compile (dynamic requires,
   native addons, source-map tooling)?
6. Signing/notarization pipeline for Tauri app + embedded Bun sidecar on macOS
   and Windows.
