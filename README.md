# Ultra Ralph

Local-first **typed agent-graph cockpit** — a desktop app for designing, running, and reviewing graphs of coding-agent nodes.

Each node in the graph drives a headless coding-agent CLI (Codex, Claude, Grok, …) over a typed NDJSON contract. The app validates every event against TypeBox schemas, evaluates per-node gates, tracks attempts and reviews, and lets you replay a run on a timeline — all stored locally.

Built with Electron + electron-vite, React 19, MobX, TypeBox, and Radix/Tailwind.

## Features

- **Agent graph canvas** — compose agents into DAGs; per-node inspector, MiniMap, prompt pinning
- **Typed run engine** — a sandboxed `run-host` utility process spawns provider CLIs and ingests schema-validated NDJSON events (stdout deltas, gate results, failures, cancels)
- **Gates & reviews** — per-attempt scoring and gate outcomes; closeout review sheets with inventories
- **Timeline replay** — scrub a finished run node-by-node, with replay eligibility checks
- **Prompt studio & Forge** — author portable prompts, compile them to node payloads, materialize skills
- **Persistence** — local-first stores with project workspaces, quit-time flush, and checkpoints

## Getting started

Requires Node 20+ (Node 24 recommended).

```bash
cd app
npm install
npm run dev
```

Provider CLIs are resolved from the environment — set `ULTRA_LIVE_CLI` or `ULTRA_LIVE_CLI_<AGENT>` to point at an executable; without them, runs fall back to the mock engine (fixtures in `app/fixtures/`).

## Scripts (from `app/`)

| Command | What it does |
|---|---|
| `npm run dev` | electron-vite dev server + app |
| `npm run build` | Build main/preload/renderer + bundle the run-host utility |
| `npm run typecheck` | TypeScript, node + web configs |
| `npm run test:unit` | Vitest unit suites |
| `npm run test:e2e` | Playwright e2e against source build |
| `npm run test:e2e:release` | Playwright against the packaged app |
| `npm run dist` | electron-builder mac arm64 package (output in `app/release/`) |
| `npm run verify` | typecheck + ratchet + unit + build + e2e |

## Layout

```
app/
├── src/main/        # Electron main process (windows, persistence, update feed)
├── src/preload/     # Sandboxed preload bridge
├── src/renderer/    # React UI (features: graph, studio, forge, timeline, memory, system)
├── src/run-host/    # Utility process: CLI drivers, checkpoints, workspace diffs
├── src/shared/      # TypeBox contracts (graph, run, prompt, protocol, skills)
├── e2e/             # Playwright specs + visual baselines
└── fixtures/        # Mock run-event streams for offline development
```

## Packaging & updates

`npm run dist` produces a signed arm64 DMG/zip when signing env vars (`CSC_NAME`, `CSC_LINK`, `APPLE_ID`, …) are present; see `app/scripts/prepare-release.sh` for the release runbook. The auto-update feed is configured in `app/electron-builder.yml` (`publish.url`) and can be overridden at runtime with `ULTRA_UPDATE_FEED`.
