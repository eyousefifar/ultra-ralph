# Ultra Ralph

**A local-first cockpit for graphs of coding-agent nodes and installable workflow packages.** Compose agents on a canvas, approve the run, answer gates, and get checked outputs without opening a terminal.

Ultra Ralph is a **human-in-the-loop cockpit**, not an autonomous orchestrator. Edges register agents in one flow; they do not pipe one agent's output into the next.

Built with a tiny **Tauri 2 (Rust) shell**, a **Bun-compiled TypeScript engine** (`ultra-engine --role run|memory`), and the existing **React 19 / MobX renderer** (Radix/Tailwind, `@xyflow/react`, CodeMirror 6, xterm.js 6) hosted in the system webview. Loopback HTTP + binary WebSocket is the data plane; Tauri IPC carries only shell/native actions.

## Architecture

```
ultra-shell (Tauri 2, Rust)
  window, native dialogs/theme/opener, updater, single-instance, prefs
  supervisor for two sidecar processes; crash fence; macOS App Nap guard
        │ Tauri invoke/events (small control JSON)
ultra-renderer (React 19 + MobX, no Node/fs)  ── window.ultra bridge
        │ 127.0.0.1:<port> bearer token
        │ HTTP /v1/rpc  ·  text WS /v1/events  ·  binary WS /v1/pty
ultra-engine (one Bun-compiled binary, two processes)
  --role run    : run state machine, PTYs (Bun.Terminal), harness adapters,
                  Studio/Chat, workflow runtime, checks, safe project fs, UI broker
  --role memory : bun:sqlite memory store, provider probes, CLI ask (vectors never leave)
```

- **Shell source:** `src-tauri/` (see [`src-tauri/README.md`](src-tauri/README.md)).
- **Engine source:** `engine/` (contracts shared in `packages/contracts/`).
- **Renderer source:** `renderer/` (MobX stores, bridge in `renderer/src/bridge/`).
- **Design/ADR reference:** [`docs/rewrite/`](docs/rewrite/README.md) and [`docs/rewrite/IMPLEMENTATION.md`](docs/rewrite/IMPLEMENTATION.md).
- **Legacy implementation notes:** [`docs/implementation/`](docs/implementation/00-architecture.md) describe the pre-rewrite Electron design; where stack decisions conflict, `docs/rewrite/` is authoritative.

## Features

- **Client and Developer modes** — a visible mode switch in the shell. Client mode keeps the consumer surfaces (Workflows, Timeline, Chat); Developer mode adds the agent graph, Studio, Execution, and Memory.
- **Marketplace and Runner** — install a bundled workflow (or local folder / signed `.ultra` release), fill inputs, follow the step checklist, approve or revise gates, preview artifacts, and reopen run history. Studio-authored workflow packages can be installed straight into the Library with **Add to Workflows**. The Runner never exposes the canvas, PTY, or harness plumbing.
- **Workflow packages** — `workflow.json` manifests with typed inputs/outputs, agent/tool/gate steps, checks, capabilities, budgets, setup consent, and signed releases (`bun run workflow -- ...`).
- **Gates** — durable pause/checkpoint/resume, form fields, route-back revise loops, audit artifacts and server-side validation.
- **Generative UI tools** — per-run MCP bridge for `ask_user`, declarative UI surfaces, and harness tools; interactive surface requests route to the renderer through the engine UI broker.
- **Agent graph canvas** — compose agents, per-node inspector, MiniMap, prompt pinning, undo/clipboard.
- **Live PTY execution** — each graph agent's harness CLI runs in a real PTY owned by the engine (`Bun.Terminal`, 4 MB ring, flow control, generation tokens). One agent at a time in canvas order; nothing pipes transcripts; Stop kills only the waiting agent.
- **Mock runs** — deterministic fixtures play a run without any harness.
- **Studio** — markdown editor plus harness session: versions, `## Reads` links, final-form compile, publish.
- **Chat** — one harness turn returns a JSON plan that adds agents/documents to the graph.
- **Memory** — local provider setup, authored facts/memories, neighborhood graph backed by `bun:sqlite` in its own crash-isolated engine role.
- **Persistence** — project `.graph`, `.studio.json`, `.chat.json`; shell-owned `ultra-state.json` v2 prefs with atomic writes and quit-time flush.

## Getting started

Requirements: **Bun 1.5+**, Rust/cargo, and the system webview toolchain (on Linux: `libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev`; macOS: Xcode command line tools). Playwright Chromium is needed for browser E2E.

```bash
bun install
bun run build              # Vite renderer + compiled Bun engine sidecar
bun run build:engine       # src-tauri/binaries/ultra-engine-<host-triple>
bun run dev                # tauri dev
bun run build:app          # tauri release bundle (host platform)
```

Harness binaries are resolved by the engine in this order:

1. `ULTRA_LIVE_CLI` / `ULTRA_LIVE_CLI_<AGENT>` (explicit override)
2. Login-shell `PATH` (the shell merges it before spawning the engine)
3. `PATH`
4. Common locations (`/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, `~/.cargo/bin`, `~/.bun/bin`)

Without a resolved binary, Live is disabled and the review sheet explains which harness is missing; mock runs still work.

## Scripts

| Command | What it does |
| --- | --- |
| `bun run dev` | Tauri dev shell + Vite dev renderer |
| `bun run dev:renderer` | Renderer-only Vite dev server |
| `bun run build` | Build renderer and host engine sidecar |
| `bun run build:app` | Build everything and run `tauri build` |
| `bun run check` | Type-check contracts, engine, renderer (`bun check`) |
| `bun run audit` | Boundary audit (no Electron/node-pty/node:sqlite/unsafe Tauri imports) |
| `bun run ratchet` | File-length and `@ts-expect-error` ratchet |
| `bun run lint` / `bun run fmt:check` | Built-in Bun linter (type-aware) / formatter check |
| `bun run test` | Engine + contracts tests, then renderer DOM tests (jsdom) |
| `bun run test:aot` | Engine/contract tests under Bun AOT |
| `bun run test:e2e` | Browser E2E: Playwright Chromium against Vite preview + real engine roles |
| `bun run test:e2e:visual` | Frame visual baselines (`ULTRA_VISUAL=1`) |
| `bun run test:e2e:harness` | Opt-in live omp/GLM matrix through the real harness adapters |
| `bun run smoke:sidecar` | Compiled sidecar both roles + embedded mock run smoke |
| `bun run verify` | audit + check + ratchet + test + build + sidecar smoke + E2E |
| `bun run workflow -- <cmd>` | Workflow CLI: compile/run/test/keygen/pack/verify/publish/yank |
| `bun run verify:release` / `verify:providers` | Honest gate reports |
| `cd src-tauri && cargo test` | Rust shell unit + supervisor integration tests |

Default `verify`/E2E make **no live model calls**. Real harness checks against a configured `omp` subscription remain opt-in (`scripts/omp-harness/`).

## Harness support

| Agent kind | Binary | Structured path | Interactive path |
| --- | --- | --- | --- |
| `grok` | `grok` | ACP (`agent … stdio`) + Grok plan | PTY TUI |
| `omp` | `omp` | ACP (`omp acp`) + `omp models --json` | PTY TUI |
| `zcode` | `droid` | headless/events + ZCode provider catalog | PTY TUI |
| `codex` | `codex` | app-server JSON-RPC + `model/list` | PTY TUI |
| `claude` | `claude` | stream-json adapter + curated model catalog | PTY |
| `gemini` | `gemini` | stream-json adapter + curated model catalog | PTY |

Live run law: one agent at a time in canvas order; completion is the harness exit (exit 0 after output completes, early/non-zero fails, host retries ≤2); Stop kills only the waiting agent; no agent-to-agent transcript piping.

## Layout

```
engine/            Bun-compiled engine (protocol server, PTY, run, harness, fs, studio, chat, workflow, memory, ui-host, features)
renderer/          React 19 + MobX UI, Vite build, loopback bridge
packages/contracts Shared TypeBox contracts + protocol envelopes
src-tauri/         Tauri 2 Rust shell, supervisor, prefs, capabilities, updater
e2e/               Playwright browser E2E fixtures + specs + visual baselines
fixtures/          Deterministic mock scripts and bundled workflow packages
scripts/           sidecar build, smoke tests, audit/check/test/ratchet/format/release, workflow CLI
docs/rewrite/      Architecture, migration plan, research, ADR log (implementation reference)
docs/implementation/ Historical pre-rewrite architecture notes
```
