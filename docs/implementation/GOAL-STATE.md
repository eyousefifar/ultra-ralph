# Implementation goal state

Chat memory is stale. This file is the progress record. Rewrite it after every slice transition. Do not delete a section.

```yaml
slice: stabilize
status: pass
implementer_id: parent
reviewer_id:
updated: 2026-12-09
```

## Stabilization pass — 2026-12-09

The cockpit decision is locked: human-in-the-loop, visible PTYs for graph runs,
no bus, no gates in live runs, no autonomous handoff. The dead bus and its
contracts/bridge/tests were removed. The README now describes the shipped
product.

Verification (parent, from `app/`):

| Command | Exit |
| --- | --- |
| `npm run typecheck` | 0 |
| `npm run ratchet` | 0 — 259 files, 0 ts-expect-error |
| `npm run test:unit` | 0 — 64 suites, 289 passed |
| `npm run build` | 0 |
| `npm run test:e2e` | 0 — 41 passed, 11 skipped (visual gate is opt-in; packaged smoke skips without a build) |

Changes in this pass:

- Graph live runs always use a PTY. Env routes still win; installed harnesses
  launch their TUI. Headless turns remain for Chat/Studio/Memory.
- Mock fixtures are packaged as `resources/fixtures/` and resolved without
  `process.cwd()`.
- Harness discovery broadens PATH from the login shell and common install
  locations; tests stay hermetic (`ULTRA_TEST=1` skips broadening).
- Claude read turns no longer bypass permissions; Claude prompts go through
  stdin. Codex/Gemini are blocked for read-only Chat until verified.
- Run is disabled on an empty canvas; the palette can still open the review
  sheet to show the empty state.
- Update lifecycle now offers Download and Restart-to-install.
- Heavy surfaces (xterm, CodeMirror, memory canvas) are lazy-loaded.
- Visual frame baselines are opt-in (`npm run test:e2e:visual`). Linux
  baselines were regenerated from the current UI; macOS baselines are
  platform-specific and must be generated on a Mac.


## Evidence

Record `pending`, `running`, or `pass`. On `pass`, paste the command and the exit code from the parent's own run.

| Slice | Status | Command | Exit |
| --- | --- | --- | --- |
| shell | pass | `cd app && npm run typecheck && npm run test:unit` | 0 |
| graph | pass | `cd app && npm run typecheck && npm run test:unit` | 0 |
| studio | pass | `cd app && npm run typecheck && npm run test:unit` | 0 |
| runs | pass | `cd app && npm run typecheck && npm run test:unit` | 0 |
| memory | pass | `cd app && npm run typecheck && npm run test:unit` | 0 |
| finish | pass | `cd app && npm run verify` | 0 |
| chat | pass | `cd app && npm run typecheck && npm run test:unit` | 0 |
| stabilize | pass | `cd app && npm run verify` | 0 |

## Blocker

none

## Todos

- [x] shell: Forge and System unmounted. Rail, title bar, palette, and run control match `01-shell.md`. Review stays mounted and hides off Graph.
- [x] shell: shell and palette tests retargeted. Parent re-ran typecheck and unit tests. Evidence row is pass.
- [x] graph: `CanvasGraph` v2 loads and saves in the project. xyflow matches `02-graph.md`. No pan-on-drag. No reconnect.
- [x] graph: inspector sentence, undo, clipboard, marquee, group delete. Parent re-ran typecheck and unit tests. Evidence row is pass.
- [x] studio: Forge compile path removed. CodeMirror, Reads, files IPC, and final form match `03-studio.md`.
- [x] studio: harness CLI writes only the target file. Frozen versions are not sent. Parent re-ran typecheck and unit tests. Evidence row is pass.
- [x] runs: review, handoff timeline, and execution match `04-runs.md`. One agent at a time. `/exit` and Stop behave as specified.
- [x] runs: ports, gates, `ultra-output.md`, and `@@ULTRA:DONE@@` are gone. README live-limits updated. Parent re-ran typecheck and unit tests. Evidence row is pass.
- [x] memory: mock memory screen replaced. `memory-host`, probe, virtual lists, and 36-node graph match `05-memory.md`.
- [x] memory: parent re-ran typecheck and unit tests. Evidence row is pass.
- [x] finish: parent ran `cd app && npm run verify` and the exit code is 0.
- [x] finish: `git diff -- design/ui` is empty. Read-only reviewer passed. Evidence row is pass.
- [x] chat: Electron Chat surface matches `06-chat.md`. Harness turn applies a JSON plan. Parent re-ran typecheck and unit tests. Evidence row is pass.

## Log

- State created. No slice started.
- 2026-11-15: HEAD `969b7cf543eddb2d3781a3a2f7e09c7f57060b38`. Node v26.12.1 at `/opt/homebrew/bin/node` (not Bun).
- 2026-11-15: Shell evidence pass. Log `{SCRATCH}/shell-unit.log`. Reviewer `01a1df25-e8cf-7112-9c6e-ec0c58c36b78` said pass.
- 2026-11-15: Graph evidence pass. Log `{SCRATCH}/graph-unit.log`. Reviewer `01a1df67-cd01-7492-b63f-29c79b98733d` said pass.
- 2026-11-15: Studio evidence pass. Log `{SCRATCH}/studio-unit.log`. Reviewer `01a1dfb1-0a76-7491-a169-07d4c188599c` said pass.
- 2026-11-15: Runs evidence pass. Implementer `01a1dfb6-d210-71a2-b520-de808c9f7685`, resumed as `01a1dffe-f617-7542-b08e-49a264b7cd1b`. Reviewer `01a1e001-ddeb-7e61-952b-aaa6433cde55` said pass. Parent `cd app && npm run typecheck && npm run test:unit` exit 0. Log `{SCRATCH}/runs-unit.log`. Node v26.12.1. `process.versions.bun` is `undefined`. `git diff -- design/ui` empty. HEAD unchanged.
- 2026-11-15: Memory evidence pass. Implementer `01a1e008-5a1a-7901-b0ad-c6990aea369b`. Reviewer `01a1e030-cb10-7973-8fae-faf9daa0f0e5` said pass and did not edit files. Parent `cd app && npm run typecheck && npm run test:unit` exit 0. Log `{SCRATCH}/memory-unit.log`. Node v26.12.1 at `/opt/homebrew/bin/node`. `process.versions.bun` is `undefined`. 291 passed, 2 skipped. `git diff -- design/ui` empty. HEAD unchanged.
- 2026-11-15: Finish first parent `cd app && npm run verify` exit 1 (source e2e). Implementer `01a1e047-d9ea-7c10-b475-d8416e18ca58` fixed those tests in the shared workspace.
- 2026-11-15: Finish parent `cd app && npm run verify` exit 0 was rejected. Prefs stayed version 1. Reviewer `01a1e05f-19ec-70a2-8502-b70fe3d2d23b` said pass on that tree and did not edit files. That pass does not cover this gap.
- 2026-11-15: Resumed finish implementer as `01a1e075-1044-7101-8941-c92427a72c74`. Id recorded before the parent waits. No second writer. That agent finished. Its test claim is not evidence.
- 2026-11-15: Reviewer `01a1e080-5fc5-7cd0-9cc4-40396696865f` said fail. Parent `cd app && npm run verify` exit 0. Log `{SCRATCH}/finish-verify.log`. Node v26.12.1. bun undefined. 45 e2e passed. Not a finish pass.
- 2026-11-15: Resumed the same finish implementer as `01a1e089-afa6-74b3-aa61-8224485c24ab` for the no-graph launch gap. That agent finished. Its test claim is not evidence.
- 2026-11-15: Reviewer `01a1e091-84eb-7bf1-b9da-034f2ac9454d` spawned read-only. Id recorded before the parent waits. Parent re-run of `cd app && npm run verify` started.
- 2026-11-18: First chat implementer `01a1ee48-0e9c-7c60-92e1-33d244dc5f08` was cancelled after only reading. Resumed as `01a1ee64-89a7-7ea1-8ec3-635542c65dfe` and cancelled the same way. The parent wrote the slice.
- 2026-11-18: Chat evidence pass. Parent `cd app && npm run typecheck && npm run test:unit` exit 0. 317 passed, 2 skipped. `git diff -- design/ui` is empty. Playwright `e2e/chat.spec.ts` passed on the scaffold, undo, and “Run it” path. No commit. No push.
- 2026-11-15: Finish evidence pass after the prefs fix. Reviewer `01a1e091-84eb-7bf1-b9da-034f2ac9454d` is not the implementer, did not edit files, and said pass. Parent `cd app && npm run verify` exit 0. Log `{SCRATCH}/finish-verify.log`. Node v26.12.1 at `/opt/homebrew/bin/node`. `process.versions.bun` is `undefined`. Ratchet ok, 232 files. Unit test files 61 passed, 1 skipped. Source Playwright 45 passed. `git diff -- design/ui` is empty (0 bytes). HEAD `969b7cf543eddb2d3781a3a2f7e09c7f57060b38` unchanged. No commit. No push.
- 2026-11-15: `git diff --stat -- app docs/implementation README.md` (docs/implementation is untracked, so this stat is the tracked app and README changes):

```
 README.md                                          |  26 +-
 app/e2e/chrome.spec.ts                             | 101 +---
 app/e2e/forge.spec.ts                              | 182 ------
 app/e2e/frames.spec.ts                             |  25 +-
 .../cupertino-light-forge-darwin.png               | Bin 103297 -> 0 bytes
 .../cupertino-light-forge-source-darwin.png        | Bin 104587 -> 0 bytes
 .../cupertino-light-graph-canvas-darwin.png        | Bin 30320 -> 0 bytes
 .../cupertino-light-graph-canvas-source-darwin.png | Bin 32497 -> 29228 bytes
 .../cupertino-light-library-attach-darwin.png      | Bin 73436 -> 0 bytes
 ...upertino-light-library-attach-source-darwin.png | Bin 75100 -> 0 bytes
 .../cupertino-light-memory-context-darwin.png      | Bin 130949 -> 0 bytes
 ...upertino-light-memory-context-source-darwin.png | Bin 132258 -> 129899 bytes
 .../cupertino-light-prompt-studio-darwin.png       | Bin 105636 -> 0 bytes
 ...cupertino-light-prompt-studio-source-darwin.png | Bin 107111 -> 104556 bytes
 .../cupertino-light-run-review-darwin.png          | Bin 123571 -> 0 bytes
 .../cupertino-light-run-review-source-darwin.png   | Bin 151058 -> 86856 bytes
 .../cupertino-light-run-timeline-darwin.png        | Bin 30295 -> 0 bytes
 .../cupertino-light-run-timeline-source-darwin.png | Bin 32008 -> 29018 bytes
 .../cupertino-light-system-shape-darwin.png        | Bin 115548 -> 0 bytes
 .../cupertino-light-system-shape-source-darwin.png | Bin 117042 -> 0 bytes
 .../midnight-dark-forge-darwin.png                 | Bin 106775 -> 0 bytes
 .../midnight-dark-forge-source-darwin.png          | Bin 108121 -> 0 bytes
 .../midnight-dark-graph-canvas-darwin.png          | Bin 30770 -> 0 bytes
 .../midnight-dark-graph-canvas-source-darwin.png   | Bin 33150 -> 29505 bytes
 .../midnight-dark-library-attach-darwin.png        | Bin 75878 -> 0 bytes
 .../midnight-dark-library-attach-source-darwin.png | Bin 77878 -> 0 bytes
 .../midnight-dark-memory-context-darwin.png        | Bin 135167 -> 0 bytes
 .../midnight-dark-memory-context-source-darwin.png | Bin 136718 -> 133859 bytes
 .../midnight-dark-prompt-studio-darwin.png         | Bin 108993 -> 0 bytes
 .../midnight-dark-prompt-studio-source-darwin.png  | Bin 110561 -> 107793 bytes
 .../midnight-dark-run-review-darwin.png            | Bin 123954 -> 0 bytes
 .../midnight-dark-run-review-source-darwin.png     | Bin 151751 -> 150434 bytes
 .../midnight-dark-run-timeline-darwin.png          | Bin 31228 -> 0 bytes
 .../midnight-dark-run-timeline-source-darwin.png   | Bin 33062 -> 29708 bytes
 .../midnight-dark-system-shape-darwin.png          | Bin 119826 -> 0 bytes
 .../midnight-dark-system-shape-source-darwin.png   | Bin 121917 -> 0 bytes
 app/e2e/gate.spec.ts                               | 124 ----
 app/e2e/graph.spec.ts                              |  61 +-
 app/e2e/live.spec.ts                               | 250 ++++----
 app/e2e/memory.spec.ts                             |  63 +-
 app/e2e/mock-run.spec.ts                           | 228 +++----
 app/e2e/packaged-perf.spec.ts                      |   2 +-
 app/e2e/palette.spec.ts                            |  13 +-
 app/e2e/perf.spec.ts                               |   2 +-
 app/e2e/persistence.spec.ts                        | 269 +++------
 app/e2e/pty-fakes.ts                               |  62 +-
 app/e2e/pty.spec.ts                                | 223 +++----
 app/e2e/shell.spec.ts                              |  21 +-
 app/e2e/studio.spec.ts                             |  89 +--
 app/e2e/z-run.spec.ts                              |  86 +--
 app/electron.vite.config.ts                        |  18 +-
 app/fixtures/fake-asker.sh                         |  16 +-
 app/fixtures/fake-echo.sh                          |  10 +-
 app/fixtures/fake-worker.sh                        |  15 +-
 app/fixtures/gate-block.json                       | 162 +----
 app/fixtures/gate-pass.json                        | 194 +-----
 app/fixtures/graph-run.json                        |  52 +-
 app/fixtures/slow-run.json                         |  23 +-
 app/package.json                                   |   2 +-
 app/ratchets.json                                  |   8 +-
 app/src/main/index.ts                              | 105 ++--
 app/src/main/persistence.test.ts                   |  83 ++-
 app/src/main/persistence.ts                        | 128 ++--
 app/src/main/run-host-replay.test.ts               |   6 +-
 app/src/main/run-host.ts                           | 161 ++---
 app/src/preload/index.ts                           |  55 +-
 .../src/components/canvas/edge-label.test.tsx      |  14 -
 .../renderer/src/components/canvas/edge-label.tsx  |  14 -
 .../src/components/canvas/gate-edge.test.ts        |  54 --
 .../renderer/src/components/canvas/gate-edge.ts    |  50 --
 .../src/components/canvas/graph-canvas.test.tsx    |  16 +-
 .../src/components/canvas/graph-canvas.tsx         | 255 +++++---
 .../src/components/canvas/inspector-panel.test.tsx | 163 ++---
 .../src/components/canvas/inspector-panel.tsx      | 192 +++---
 .../src/components/canvas/node-card.test.tsx       |  20 +-
 .../renderer/src/components/canvas/node-card.tsx   |  66 ++-
 .../src/components/meter/token-meter.test.tsx      |  18 -
 .../renderer/src/components/meter/token-meter.tsx  |  25 -
 .../src/components/prompt/merge-diff.test.tsx      |  13 -
 .../renderer/src/components/prompt/merge-diff.tsx  |  31 -
 .../src/components/prompt/prompt-editor.test.tsx   |  14 +
 .../src/components/prompt/prompt-editor.tsx        |  33 +-
 .../src/components/prompt/studio-extensions.ts     |  69 +--
 .../src/components/shell/command-palette.test.tsx  |  46 ++
 .../src/components/shell/command-palette.tsx       |  64 +-
 .../src/components/shell/empty-state.test.tsx      |   2 +-
 .../renderer/src/components/shell/empty-state.tsx  |   2 -
 .../src/components/shell/icon-rail.test.tsx        |  37 +-
 .../renderer/src/components/shell/icon-rail.tsx    |  19 +-
 .../renderer/src/components/shell/rail-glyph.tsx   |  18 +-
 .../renderer/src/components/shell/shell-layout.tsx |  70 +--
 app/src/renderer/src/components/shell/tab-ids.ts   |   6 -
 .../src/components/shell/theme-control.tsx         |  19 +-
 .../src/components/shell/title-bar.test.tsx        | 167 ++++--
 .../renderer/src/components/shell/title-bar.tsx    | 173 ++----
 app/src/renderer/src/components/ui/command.tsx     |   7 +-
 .../src/features/execution/execution-view.tsx      | 152 ++---
 .../src/features/forge/forge-pipeline.test.tsx     |  15 -
 .../renderer/src/features/forge/forge-pipeline.tsx | 125 ----
 app/src/renderer/src/features/forge/forge-view.tsx | 216 -------
 .../src/features/forge/library-surface.tsx         | 218 -------
 app/src/renderer/src/features/graph/graph-view.tsx |  66 +--
 .../src/features/graph/run-review-sheet.test.tsx   | 306 ++--------
 .../src/features/graph/run-review-sheet.tsx        | 308 ++++------
 .../renderer/src/features/memory/memory-view.tsx   | 344 ++++++-----
 .../renderer/src/features/studio/studio-view.tsx   | 298 +++-------
 .../src/features/system/system-view.test.tsx       |  61 --
 .../renderer/src/features/system/system-view.tsx   | 161 -----
 .../src/features/timeline/log-table.test.tsx       |  27 -
 .../renderer/src/features/timeline/log-table.tsx   |  77 ---
 .../features/timeline/replay-eligibility.test.ts   |  19 -
 .../src/features/timeline/replay-eligibility.ts    |  25 -
 .../src/features/timeline/timeline-view.test.tsx   | 331 ++---------
 .../src/features/timeline/timeline-view.tsx        | 239 +++-----
 app/src/renderer/src/stores/forge-store.test.ts    | 249 --------
 app/src/renderer/src/stores/forge-store.ts         | 317 ----------
 app/src/renderer/src/stores/graph-store.test.ts    | 572 ++++++------------
 app/src/renderer/src/stores/graph-store.ts         | 589 +++++++-----------
 .../src/stores/live-graph.contracts.test.ts        |  38 +-
 app/src/renderer/src/stores/live-graph.test.ts     | 624 +------------------
 app/src/renderer/src/stores/live-graph.ts          | 211 +------
 app/src/renderer/src/stores/memory-store.ts        | 110 ----
 app/src/renderer/src/stores/persistence.test.ts    | 247 +++-----
 app/src/renderer/src/stores/persistence.ts         | 218 ++++---
 app/src/renderer/src/stores/project-store.ts       |  86 ++-
 app/src/renderer/src/stores/prompt-store.test.ts   | 332 ++---------
 app/src/renderer/src/stores/prompt-store.ts        | 309 +++-------
 app/src/renderer/src/stores/run-review-flow.ts     | 135 +++--
 .../renderer/src/stores/run-review-support.test.ts | 180 ------
 app/src/renderer/src/stores/run-review-support.ts  | 123 ----
 app/src/renderer/src/stores/run-store.bridge.ts    |  63 +-
 .../renderer/src/stores/run-store.cancel.test.ts   |   4 +-
 .../renderer/src/stores/run-store.ingest.test.ts   | 398 -------------
 .../renderer/src/stores/run-store.replay.test.ts   |  73 ---
 app/src/renderer/src/stores/run-store.ts           | 471 ++++-----------
 app/src/renderer/src/styles/globals.css            | 197 ++++++
 app/src/run-host/bus/live-verify.test.ts           |  11 +-
 app/src/run-host/bus/live.ts                       |  16 +-
 app/src/run-host/checkpoints.test.ts               |  34 --
 app/src/run-host/checkpoints.ts                    |  29 -
 app/src/run-host/main.ts                           | 280 +--------
 app/src/run-host/pty-driver.test.ts                | 113 +---
 app/src/run-host/pty-driver.ts                     | 236 ++------
 app/src/run-host/retain-record.test.ts             |  64 --
 app/src/run-host/retain-record.ts                  |  63 --
 app/src/run-host/workspace-diff.test.ts            | 183 ------
 app/src/run-host/workspace-diff.ts                 | 172 ------
 app/src/shared/contracts/contracts.test.ts         | 357 ++---------
 app/src/shared/contracts/graph.ts                  | 159 +++--
 app/src/shared/contracts/prompt.ts                 |  15 +-
 app/src/shared/contracts/protocol.ts               |  93 +--
 app/src/shared/contracts/run.ts                    | 128 ++--
 app/src/shared/contracts/skills.ts                 |  39 --
 app/src/shared/forge/compiler.test.ts              | 377 ------------
 app/src/shared/forge/compiler.ts                   | 196 ------
 app/src/shared/forge/materialize.ts                | 167 ------
 app/src/shared/forge/skills.test.ts                | 132 -----
 app/src/shared/forge/skills.ts                     |  98 ---
 app/src/shared/forge/token-count.ts                |  12 -
 app/src/shared/preload-api.ts                      |  73 ++-
 app/src/shared/prompt-studio/line-diff.test.ts     |  48 --
 app/src/shared/prompt-studio/line-diff.ts          |  74 ---
 app/src/shared/prompt-studio/mock-patcher.ts       |  18 -
 app/src/shared/run-host/graph-gates.test.ts        | 152 -----
 app/src/shared/run-host/graph-gates.ts             |  76 ---
 app/src/shared/run-host/mock-player.test.ts        |  39 --
 app/src/shared/run-host/mock-player.ts             | 100 ----
 app/src/shared/run-host/run-engine-types.ts        |  65 +-
 app/src/shared/run-host/run-engine.branch.test.ts  |  86 ---
 .../shared/run-host/run-engine.critique.test.ts    | 127 ----
 .../shared/run-host/run-engine.external.test.ts    |  84 ---
 app/src/shared/run-host/run-engine.fanout.test.ts  |  83 ---
 .../run-host/run-engine.gates.regressions.test.ts  | 379 ------------
 app/src/shared/run-host/run-engine.gates.test.ts   | 201 -------
 app/src/shared/run-host/run-engine.harness.ts      |  54 --
 app/src/shared/run-host/run-engine.payload.test.ts | 146 -----
 app/src/shared/run-host/run-engine.reduce.test.ts  | 103 ----
 app/src/shared/run-host/run-engine.schema.test.ts  | 176 ------
 app/src/shared/run-host/run-engine.test.ts         | 243 +++-----
 app/src/shared/run-host/run-engine.ts              | 658 ++++++---------------
 app/tsconfig.node.json                             |   2 +
 181 files changed, 4317 insertions(+), 14720 deletions(-)
```

- 2026-12-09: Stabilization pass. Cockpit thesis locked; dead agent bus removed; graph live runs always PTY; fixtures packaged; harness discovery broadened; Claude read turns no longer bypass permissions; update download/install wired; heavy surfaces lazy-loaded. Parent ran `cd app && npm run verify` exit 0. Unit 64 suites / 289 passed. Source e2e 41 passed, 11 skipped (visual gate opt-in; packaged smoke skips without a build; Linux baselines regenerated). No design/ui changes.
