# Ultra Ralph — Rewrite Reference (Tauri shell + Bun engine + React webview)

> Status: **implemented**. Created 2026-12-21; see [`IMPLEMENTATION.md`](IMPLEMENTATION.md)
> for what landed, verified results, spike outcomes, and v1 boundaries.
> This folder is the single source of truth for the rewrite. It intentionally
> supersedes conflicting *stack* decisions in `docs/implementation/` and
> `docs/product/` **for the rewrite target only**. The current Electron app and
> its docs remain valid until the rewrite lands.

## 1. The decision in one paragraph

Ditch the Electron shell. Ship:

1. **A tiny Rust/Tauri 2 shell** (`ultra-shell`) that owns the window, native
   menus/dialogs/tray/updater, the macOS App Nap keep-alive, and supervises the
   engine process.
2. **A Bun-compiled standalone engine binary** (`ultra-engine`, built with
   `bun build --compile` / `bun compile --trim`) that owns the PTY sessions,
   harness adapters, graph/run state machine, Studio/Chat sessions, workflow
   runtime, SQLite memory, filesystem safety rules, and the local protocol
   server (`Bun.serve`).
3. **The existing React 19 renderer** ported from Electron's sandboxed preload
   to a thin renderer bridge (Tauri `invoke` for native/shell actions + a
   localhost WebSocket/HTTP data plane to the engine for the firehose).

Everything else — graph canvas, terminal UI, Studio editor, Chat, Memory,
workflow packages, fixtures, ratchets, perf budgets — is preserved and ported,
not redesigned from scratch.

## 2. Why (summary; full reasoning in `01-research.md`)

- **First principles:** Ultra Ralph's irreducible work is process/PTY control,
  a durable graph→run→step→event model, and a human cockpit. Electron is not
  the moat; the engine and its protocol are.
- **What the best implementations do:** OpenAI Codex (Rust engine + JSON-RPC
  `app-server`, thin TUI/editor/Electron clients), Grok Build (Rust runtime +
  Ratatui TUI + headless + ACP), ChatGPT/Codex desktop (Electron + React +
  bundled `codex` runtime), OpenCode (Bun server engine + separate clients),
  Claude Code (single-file Bun executable, AOT compile cut memory/CPU 40%),
  omp/oh-my-pi (Bun-compiled binary — the harness Ultra Ralph already tests).
- **Bun 1.4/1.5** is now a Rust-backed all-in-one runtime/toolkit with
  built-in PTY (`Bun.Terminal`), HTTP/2/3 + WebSocket server (`Bun.serve`),
  SQLite with UDFs, `Bun.WebView`, `Bun.Image`, `Bun.markdown`, `Bun.diff`,
  `Bun.Archive`, `Bun.cron`, ahead-of-time `bun compile`, a type checker,
  linter, formatter, and Vitest-compatible `bun test`.
- **Tauri 2** replaces the Electron *shell* with a ~10 MB Rust binary and a
  system webview, shrinking install size/startup while keeping the React UI
  ecosystem (the renderer is ~90% of the UI complexity and is worth keeping).

## 3. Target architecture at a glance

```
┌──────────────────────────────────────────────────────────────────────┐
│ ultra-shell  (Tauri 2, Rust, tiny)                                   │
│  • WKWebView / WebView2 / WebKitGTK hosts the React renderer        │
│  • native: window, menu, tray, dialogs, theme, single-instance,     │
│    updater, open-external, quit flush, macOS App Nap activity       │
│  • spawns + supervises ultra-engine (externalBin sidecar)            │
│  • exposes a tiny allowlisted set of Tauri commands/events          │
└───────────────┬──────────────────────────────────────────────────────┘
                │ Tauri invoke/event (control plane, tiny payloads)
┌───────────────▼──────────────────────────────────────────────────────┐
│ React 19 renderer (webview, no Node, no fs)                          │
│  MobX stores • xyflow canvas • xterm.js • CodeMirror • Tailwind     │
│  bridge: window.ultra (same surface as old preload, new transport)   │
└───────────────┬──────────────────────────────────────────────────────┘
                │ loopback WebSocket (binary) + HTTP (JSON-RPC-ish)
                │ bearer token, 127.0.0.1:ephemeral-port
┌───────────────▼──────────────────────────────────────────────────────┐
│ ultra-engine  (Bun-compiled binary, one artifact, two roles)         │
│  role run   : Bun.serve protocol, PTY (Bun.Terminal), harness       │
│               adapters, run engine, Studio/Chat, workflow runtime,   │
│               check runners (WebView/Image/diff), safe project fs    │
│  role memory: bun:sqlite memory store, provider probes, CLI ask     │
│  crash-fenced and independently supervised (one binary, two procs)  │
└──────────────────────────────────────────────────────────────────────┘
```

## 4. Decisions at a glance

| Area | Decision |
|---|---|
| Desktop shell | **Tauri 2 (Rust)**, minimal capabilities, custom Rust commands instead of broad plugins |
| UI | **React 19 renderer kept**, built with Vite (or Bun bundler once verified), loaded as static `frontendDist` |
| Engine | **TypeScript, bundled/compiled with Bun** (`bun build --compile --trim --asset …`) |
| Engine role split | One binary, `ultra-engine --role run` and `--role memory` spawned as separate processes |
| UI ↔ engine data plane | **Loopback WebSocket + HTTP** with per-launch bearer token (not Tauri IPC for PTY/run firehose) |
| Shell ↔ engine control | Rust sidecar supervisor: spawn, handshake, health, crash fence, graceful shutdown |
| App prefs | Tauri app config dir, `ultra-state.json` v2 (same shape), atomic writes + quit flush |
| Project state | `.graph`, `.studio.json`, `.chat.json` unchanged; engine owns safe-path filesystem rules |
| Memory | `bun:sqlite` (WAL, UDFs/hooks as needed) inside `--role memory` |
| PTY | `Bun.Terminal` via `Bun.spawn({ terminal })` — gated by a parity spike; fallback adapter interface |
| Structured harness first | Codex `app-server` JSON-RPC, Grok ACP, Claude/Gemini stream-json; PTY/TUI as interactive surface |
| Workflow checks | `Bun.WebView` + `Bun.Image` + `Bun.diff` + `Bun.markdown` + `Bun.Archive` + `Bun.cron` |
| Packaging | Tauri `externalBin` sidecar per target triple; build per platform in CI (AOT is host-only) |
| E2E | Renderer browser E2E (Playwright against Vite + engine) + Linux Tauri WebDriver smoke + Rust unit tests + packaged smoke |
| Testing/tooling | `bun test` (Vitest-compatible), `bun check`, `bun lint`, `bun fmt`, `bun install` |

## 5. Document index

Read in order:

1. [`01-research.md`](01-research.md) — first-principles decomposition; teardowns
   of Codex, Grok Build, ChatGPT/Codex desktop, OpenCode, omp, Claude Code;
   synthesis and what to copy/not copy.
2. [`02-bun-platform.md`](02-bun-platform.md) — complete Bun 1.4/1.5 feature
   inventory mapped to Ultra Ralph uses, plus compile/AOT constraints.
3. [`03-architecture.md`](03-architecture.md) — full target architecture:
   processes, protocol, state ownership, security, performance budgets,
   failure/restart semantics.
4. [`04-tauri-shell.md`](04-tauri-shell.md) — Rust/Tauri shell in deep detail:
   crate layout, `tauri.conf.json`, capabilities, sidecar supervisor, native
   features, App Nap, updater, packaging, shell tests.
5. [`05-bun-engine.md`](05-bun-engine.md) — engine in deep detail: package
   layout, protocol server, PTY registry/dispatch with Bun, harness adapters,
   run engine, Studio/Chat, memory, workflow runtime, compile pipeline.
6. [`06-renderer-port.md`](06-renderer-port.md) — React port: bridge contract,
   preload→bridge mapping, xterm/CodeMirror/xyflow on WKWebView, state flow,
   perf rules, test hooks.
7. [`07-migration-plan.md`](07-migration-plan.md) — phased migration with
   spikes, old→new file mapping, test/CI migration, risk register, definition
   of done.
8. [`08-adr-log.md`](08-adr-log.md) — decision records, rejected alternatives
   (Electron stay, GPUI, Rust engine, Tauri IPC firehose), and the historical
   Tauri-variant defects with their mitigations.

## 6. Non-negotiable invariants carried forward

These come from the current repo and must survive the rewrite:

- Local-first: projects are plain files in the user's folder; no account required.
- Sandboxed renderer: no Node/fs/PTY/fetch-to-anything in the UI layer.
- Typed contracts at every boundary (TypeBox in TS; minimal serde types in Rust).
- Path safety: relative paths, no `..`, lstat each component, refuse symlinks,
  realpath stays under project root, markdown ≤ 100,000 bytes, listings ≤ 200.
- Isolated workspace copy for graph runs (skip `node_modules`, destination not
  nested in project); Studio writes the original project; one Studio session per
  open draft, never killed by a graph run.
- One agent at a time in canvas order; nothing pipes an agent transcript into
  another agent; stop kills only the waiting agent; run state is authoritative
  in the engine.
- Performance budgets: cold start < 3,000 ms; main-process RSS < 300 MB;
  40-node graph pan p95 frame < 33 ms; PTY ring 4 MB, coalesce 16 ms, flush
  64 KB, XOFF > 100 KB unacked, XON < 10 KB, renderer ack every 8 KB; scrollback
  10,000; chunk max 256 KB; write max 64 KB; WebGL visible terminal only,
  3 retries then DOM; line ratchet default 400; `@ts-expect-error` count 0.
- Test discipline: fixtures-as-specs, deterministic fakes for every harness,
  no live model calls in `verify`.

## 7. What changes vs the current Electron docs

| Current doc statement | Rewrite rule |
|---|---|
| `docs/implementation/00-architecture.md`: "Shell: Electron… Do not Tauri" | Rewrite shell is **Tauri 2 (Rust)**; Electron removed. |
| Four processes: Electron main + run-host + memory-host + renderer | Renderer + Tauri shell + engine role `run` + engine role `memory` (same count, different split). |
| `TextDecoder`/`Uint8Array` via Electron structuredClone | Binary PTY chunks over loopback **WebSocket binary frames** (no base64) or Tauri channel only if verified; see `03-architecture.md` §5. |
| `@lydell/node-pty` + XOFF/XON flow control | `Bun.Terminal` adapter behind the same registry semantics; parity spike required (`07-migration-plan.md` §2). |
| `node:sqlite` in memory-host | `bun:sqlite` in engine role memory. |
| Electron `powerSaveBlocker` + `backgroundThrottling: false` | Tauri `backgroundThrottling: "disabled"` + macOS `NSProcessInfo.beginActivity` guard in Rust (`04-tauri-shell.md` §7). |
| `electron-builder` DMG/zip, `electron-updater` | Tauri bundles (app/dmg/nsis/deb/AppImage) + Tauri updater plugin. |
| Playwright `_electron.launch` | Playwright browser E2E against Vite renderer + engine; Tauri WebDriver on Linux/Windows; Rust shell tests; packaged smoke. macOS `tauri-driver` gap is explicit. |

## 8. Source material used

- Bun: [Bun 1.5](https://bun.com/blog/bun-v1.5), [Bun 1.4](https://bun.com/blog/bun-v1.4),
  [1.3.x–1.4.5 release series](https://bun.com/blog), [Bun is joining Anthropic](https://bun.com/blog/bun-joins-anthropic),
  [Rewriting Bun in Rust](https://bun.com/blog/bun-in-rust), [docs](https://bun.com/docs).
- OpenAI Codex: [repo](https://github.com/openai/codex), [app-server README](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md),
  [Kitze's Codex desktop breakdown](https://kitze.io/posts/codex-electron-app-technical-breakdown).
- Grok Build: [xai-org/grok-build](https://github.com/xai-org/grok-build).
- OpenCode: [anomalyco/opencode `AGENTS.md`](https://github.com/anomalyco/opencode/blob/dev/AGENTS.md),
  architecture teardowns (Bun engine server, HTTP/SSE/OpenAPI, SQLite, separate TUI client).
- oh-my-pi / omp: [can1357/oh-my-pi](https://github.com/can1357/oh-my-pi) (Bun-compiled binary;
  this repo's `app/scripts/omp-harness/` already tests against it).
- Tauri 2: [sidecar docs](https://v2.tauri.app/develop/sidecar), [config reference](https://v2.tauri.app/reference/config).
- Repo history: `docs/implementation/*`, `docs/platform/pty-engine.md`,
  `docs/platform/terminal-ui.md`, `docs/learnings/tauri-variant-retro.md`.
