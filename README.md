<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/light.svg">
    <img alt="Ultra Ralph — A human-in-the-loop cockpit for graphs of coding agents." src="docs/assets/readme/dark.svg" width="100%">
  </picture>
</p>

**A local-first cockpit for graphs of coding-agent nodes.** You compose agents on a canvas, approve a run, watch each harness work in a real terminal, and complete the node by quitting the harness.

Ultra Ralph is a **human-in-the-loop cockpit**, not an autonomous orchestrator. Edges register agents in one flow; they do not pipe one agent's output into the next. You stay the one who decides.

Built with Electron + electron-vite, React 19, MobX, TypeBox, Radix/Tailwind, `@xyflow/react`, CodeMirror 6, and `@xterm/xterm`.

## Features

- **Agent graph canvas** — compose agents into a graph; per-node inspector, MiniMap, prompt pinning, undo, and clipboard.
- **Live PTY execution** — each graph agent runs its harness CLI inside a real PTY in the Execution tab. Answer prompts directly; quit the harness to complete the node.
- **Mock runs** — deterministic fixtures play a run without any harness, for development and review.
- **Studio** — markdown editor plus a harness session: versions, `## Reads` links, final-form compile, publish.
- **Chat** — one harness turn returns a JSON plan that adds agents and documents to the graph.
- **Memory** — local provider setup, authored facts and memories, and a neighborhood graph backed by `node:sqlite`.
- **Persistence** — project `.graph`, `.studio.json`, and `.chat.json` files; atomic writes; userData prefs; quit-time flush.

## A live run

- One agent runs at a time, in canvas order. The review sheet says so before every run.
- **Completion is the harness exit.** Exit 0 after output completes that agent and starts the next. Exit before any output, or a non-zero exit, fails it. The host may retry at most twice. Nothing scans the screen for a sentinel.
- **Stop kills only the waiting agent.** Agents not yet started stay queued.
- **Replay is mock-only.** A live run has no checkpoint to restart from.
- **No agent-to-agent handoff.** The graph schedules agents; it does not pipe output between them.

## Supported harnesses

| Agent kind | Binary | Status |
| --- | --- | --- |
| `zcode` | `droid` | First-class (verified) |
| `grok` | `grok` | First-class (verified; ACP adapter verified against omp/GLM) |
| `claude` | `claude` | Stream-json adapter verified against omp/GLM; no real Claude binary run |
| `codex` | `codex` | Experimental — partial app-server client; adapter verified against omp/GLM |
| `gemini` | `gemini` | Stream-json adapter verified against omp/GLM; no real Gemini binary run |

Experimental harnesses are available but should be treated as unverified against the vendor CLI. `npm run test:e2e:harness` runs the adapter matrix against the GLM subscription in `omp` (`scripts/omp-harness/`); it calls real models and is not part of `verify`. Live graph runs open the harness TUI in the Execution tab. Chat, Studio, and Memory use headless turns because they have no terminal.

## Getting started

Requires **Node 20+** (Node 24 recommended) — real Node, not a Bun shim. On machines where `~/.bun/bin/node` shadows Homebrew's Node, PTY tests deliver no data under Bun; the test scripts refuse the shim up front (`scripts/check-node.mjs`, override with `ULTRA_ALLOW_BUN=1`).

```bash
cd app
npm ci
npm run dev
```

Harness binaries are resolved in this order:

1. `ULTRA_LIVE_CLI` / `ULTRA_LIVE_CLI_<AGENT>` (explicit override)
2. A path saved in the app's harness settings
3. The login-shell `PATH` (macOS GUI apps do not inherit it automatically)
4. Common locations such as `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, `~/.cargo/bin`, and `~/.bun/bin`

Without a resolved binary, Live is disabled and the review sheet explains which harness is missing. Mock runs work without any harness.

## Scripts (run from `app/`)

| Command | What it does |
| --- | --- |
| `npm run dev` | electron-vite dev server + app |
| `npm run build` | Build main/preload/renderer and bundle run-host, memory-host, UI bridge, workflow CLI |
| `npm run typecheck` | TypeScript (node + web configs) |
| `npm run test:unit` | Vitest unit suites |
| `npm run test:e2e` | Build, then headless Playwright e2e against the source build (Xvfb; no desktop windows) |
| `npm run test:e2e:packaged` | Playwright smoke against a packaged app |
| `npm run test:e2e:harness` | On-demand adapter matrix against omp/GLM (calls real models) |
| `npm run workflow -- compile <dir>` | Compile a workflow package; `--write-lock` writes `workflow.lock.json` |
| `npm run workflow -- run <dir>` | Run a package headlessly with the deterministic fake executor |
| `npm run verify` | typecheck + ratchet + unit + build + e2e (real Node required; runs in CI) |
| `npm run verify:release` | Release gate report |
| `npm run dist` | electron-builder arm64 package (output in `app/release/`) |

`test:e2e` and `verify` never reuse the operator's display. On Linux the runner starts its own Xvfb, fetching the `xvfb` package into `app/.cache/xvfb` if needed. Set `ULTRA_ALLOW_VISIBLE=1` only when you want windows on screen.

## Layout

```
app/
├── src/main/        # Electron main process (windows, persistence, harness discovery, update feed)
├── src/preload/     # Sandboxed preload bridge
├── src/renderer/    # React UI (chat, graph, timeline, execution, studio, memory)
├── src/run-host/    # Utility process: PTY sessions, harness turns, workspace copies
├── src/memory-host/ # Utility process: SQLite, provider probes, CLI ask
├── src/shared/      # TypeBox contracts and shared logic
├── e2e/             # Playwright specs + visual baselines
└── fixtures/        # Mock run scripts (packaged as resources)
design/ui/           # Signed-off UI reference
docs/implementation/ # Architecture and implementation notes
docs/product/        # Workflow packages, runtime, Studio/Runner, marketplace thesis
```

Read [`docs/implementation/00-architecture.md`](docs/implementation/00-architecture.md) before changing a surface, and [`docs/product/00-thesis.md`](docs/product/00-thesis.md) for product direction.

## Packaging and updates

`npm run dist` produces an arm64 DMG/zip when signing env vars (`CSC_NAME`, `CSC_LINK`, `APPLE_ID`, …) are present; see `app/scripts/prepare-release.sh` for the release runbook. Mock fixtures are packaged under `resources/fixtures/`. The auto-update feed is configured in `app/electron-builder.yml` and can be overridden at runtime with `ULTRA_UPDATE_FEED`.

## License

MIT. See [`LICENSE`](LICENSE).
