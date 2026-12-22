# 00 — Architecture

> **Historical note:** this document describes the original Electron app, which
> was replaced by the Tauri 2 shell + Bun engine rewrite. The current stack and
> implementation are documented in [`README.md`](../../README.md) and
> [`docs/rewrite/`](../rewrite/README.md). Where stack decisions conflict,
> `docs/rewrite/` and the new tree are authoritative.

Audience: an implementation agent. Read this before any surface note.

The signed-off UI is `design/ui/` (`index.html`, `styles.css`, `app.js`, `data.js`). Do not change those files. Do not change the product to match the current Electron screens. The Electron app under `app/` is the code to change.

Surface notes:

- `01-shell.md`
- `02-graph.md`
- `03-studio.md`
- `04-runs.md`
- `05-memory.md`

## Product that the code must match

- Rail and palette: Chat, Graph, Timeline, Execution, Studio, Memory. The first surface on load is Graph. No Forge. No System. The orange Prototype bar in the HTML is a design tool and does not ship. Chat is `06-chat.md`.
- A node is an agent: name, harness (`zcode | codex | claude | gemini | grok`), model, markdown filename, one purpose line, status pip. No typed ports. No reduce nodes. No JSON schema on an edge.
- An edge means the two agents are in one flow and can see each other. The arrow has no label. Who places a call, the agent or an orchestrator, is not decided. Do not add a caller, a bus tool, or a payload pipe between agents.
- Studio is the editor plus a harness chat. The harness edits the targeted file. Forge is gone. There is no bundle token cap. The meter is a count, `N tok`.
- Memory is built into the app. Configure embeddings and a language model, each Local or Remote, then facts, memories, and a neighborhood graph. Runs are not facts.
- Review lists the agents on the canvas. Mock plays a fixture and opens Timeline. Live opens harness terminals and finishes only when the operator quits the waiting harness. Stop kills that harness.
- Title bar has no token count and no dollar cost.

## Decisions

These are settled. Do not reopen them in a PR.

| Decision | Choice |
| --- | --- |
| Shell | Electron. React 19. MobX. Tailwind. TypeBox. Sandboxed preload. |
| Do not | Tauri. A vanilla rewrite of the renderer. Renderer `fs`, PTY, or `fetch`. |
| Agent canvas | `@xyflow/react` 12. `panOnDrag={false}`. No edge reconnect. |
| Memory graph | At most 36 DOM cards and one SVG. Not xyflow. Not Sigma. Not Graphology. |
| Terminals | `@xterm/xterm` 6 and the pinned addons, only in Execution, only for the visible session. |
| PTY | `@lydell/node-pty` inside `run-host` only. |
| Studio edit | Same CLI session machinery. Transcript in the Studio column. The CLI writes the file. Studio does not mount xterm. |
| Graph document | A `.graph` file in the selected project. |
| App prefs | `userData` holds recent projects, the open graph path, memory provider fields, and run summaries. It does not hold the graph. |
| Memory store | New utility `memory-host`. `node:sqlite`. Vectors stay in that process. |
| Memory service | Do not embed Postgres, Qdrant, Elysia, or the memory-nexus HTTP API. The vault at `~/Codes/memory-nexus` is a spec. This app implements the cockpit screen only. |
| Call placement | Not designed. Schedule agents in canvas order. Do not pass one agent's output into the next agent's prompt. |

`docs/platform/pty-engine.md` sections 1–3, 5, and 7 still bind (process, backpressure, kill, lessons). Section 4 (sentinel and `ultra-output.md`) does not. `docs/platform/terminal-ui.md` still binds. `docs/research/agent-bus-superseded.md` and Phase D of `docs/platform/execution-integration-plan.md` describe protocols this product does not use. `docs/learnings/tauri-variant-retro.md` is why the process split stays.

## Processes

Four processes today. Memory adds a fifth. One `BrowserWindow`.

```
renderer  --preload window.ultra-->  main  --parentPort-->  run-host
                                      |
                                      +--parentPort-->  memory-host
```

**Renderer** (`app/src/renderer/`). `contextIsolation`, `sandbox`, `nodeIntegration: false`, `webSecurity`, `backgroundThrottling: false`. React and MobX. xterm lives in `TerminalPool`, not in React state and not in a MobX store. No filesystem, no sockets, no `fetch`.

**Preload** (`app/src/preload/index.ts`, `app/src/shared/preload-api.ts`). `contextBridge.exposeInMainWorld('ultra', api)`. Add a method here for every new capability. Do not expose Node.

**Main** (`app/src/main/index.ts`). Validates every IPC payload with TypeBox before use. Owns dialogs, the prefs file, path checks, and relays. Forks the utilities. Does not spawn a PTY. Does not open SQLite. Does not call the embedding or chat endpoints.

**run-host** (`app/src/run-host/main.ts`, bundled to `out/main/run-host.cjs` with esbuild, `--external:electron --external:@lydell/node-pty`). Owns PTY sessions, the isolated workspace copy, graph runs, and the Studio harness session. Talks only on `process.parentPort`.

**memory-host** (new, same fork pattern as `app/src/main/run-host.ts`). Owns the SQLite file, provider HTTP, and the neighborhood query. A PTY crash must not restart this process, and a database crash must not kill `run-host`.

Utility crash fence (`app/src/main/run-host-lifecycle.ts`): at most 3 crashes in 30s, backoff 0 / 250 / 500 ms capped at 2s. A dead `start-run` is never re-posted. Copy that fence for `memory-host`. Do not auto-restart an in-flight run.

`powerSaveBlocker.start('prevent-app-suspension')` while any PTY is `starting` or `running`. Keep it. A hidden window otherwise stalls acks and the PTY sits at XOFF.

## Where calls go

| Work | Process |
| --- | --- |
| Read or write a project file | main checks the path, then reads or writes. Renderer sends a relative path. |
| PTY, harness CLI, model-catalog spawn | `run-host` |
| Isolated workspace copy | `run-host` (`seedIsolatedWorkspace`) |
| SQLite, `/v1/embeddings`, `/v1/chat/completions` | `memory-host` |
| Prefs JSON | main, atomic temp + fsync + rename |
| Auto-update | main, packaged only |
| Directory picker | main `dialog.showOpenDialog` |

Path rules for every project file (they already exist for library import in `app/src/main/index.ts` and for skill materialize):

- Relative, ends in `.md` or `.graph`, no absolute form, no `..` segment.
- `lstat` each component. Refuse a symlink. Refuse a non-regular file.
- `realpath` of the file must stay under the project root plus `path.sep`.
- Markdown bodies: refuse above 100_000 bytes. Do not truncate. The cap is a safety rail, not a token budget.
- Listing: cap at 200 paths. Do not walk `node_modules`.

Invalid IPC is refused. Never widen a handler to accept a bad payload.

## Files

**Project folder** (the user's work):

- `*.graph` at the top of the folder. Non-recursive. Shape is `CanvasGraph` in `02-graph.md`.
- Agent markdown and the files Studio links, anywhere under the project, subject to the path rules.
- `<graph-basename>.studio.json` beside the graph. Agent versions. See `03-studio.md`.

**userData prefs** replace `ultra-state.json` version 1 as the graph store. New envelope, `version: 2`, `additionalProperties: false`:

```ts
{
  version: 2
  recentProjects: string[]          // absolute dirs, max 8, most recent first
  open?: { projectPath: string, graphFile: string }
  memory?: { embed: ProviderPref, llm: ProviderPref }
  runs?: Record<string, RunSummary[]> // key is the absolute graph path, max 20 summaries
}
```

`ProviderPref` is the Local/Remote stash from `05-memory.md`. Theme stays in `localStorage` key `ultra.theme`. Do not put theme in the prefs file.

On launch, a version-1 `ultra-state.json` is not migrated into a `.graph` file. If it contains `projectPath` and that directory has exactly one top-level `*.graph`, open it. Otherwise start with no graph. Drop `skills`, `attachments`, `budgets`, and the old canvas. Missing or invalid prefs start empty. Saves stay coalesced: renderer fingerprint, 200 ms trailing debounce, main 250 ms trailing writer (`app/src/renderer/src/stores/persistence.ts`, `app/src/main/persistence.ts`).

`userData/ultra-retain.json` and `ultra:apply-workspace` go away with the retained-diff screen (`04-runs.md`). Do not leave a second writer.

## Run and edit boundary

- A graph run copies the project into an isolated workspace (`app/src/run-host/project-workspace.ts`). Skip `node_modules`. The destination must not nest the project. The original is not mutated. The run reads the copy.
- Studio writes the original project. The user is authoring. Do not point the Studio PTY at the isolated copy.
- One Studio session per open draft. It is not a graph-run session. `killAll` on a graph run must not kill it.
- Agents in a run start one at a time, in `order`. Nothing in this app pipes a transcript into the next agent.

## Performance budgets

These already fail CI when missed. A redesign keeps them.

| Budget | Where |
| --- | --- |
| Cold start, launch to `domcontentloaded`, under 3000 ms | `app/e2e/perf.spec.ts`, `packaged-perf.spec.ts` |
| Main-process RSS under 300 MB | same |
| 40-node graph, pan, p95 frame under 33 ms | same |
| PTY ring 4 MB, coalesce 16 ms, flush at 64 KB | `app/src/run-host/pty-registry.ts` |
| XOFF above 100 KB unacked, XON below 10 KB | same |
| Renderer ack every 8 KB written to xterm | `terminal-pool.ts` |
| Scrollback 10_000. Chunk max 256 KB. Write max 64 KB | `app/src/shared/contracts/pty.ts` |
| `Uint8Array` on `ultra:pty:data`. No base64 | `pty-engine.md` |
| WebGL only on the visible terminal, 3 retries, then DOM | `terminal-ui.md` |
| Line ratchet default 400. `@ts-expect-error` count stays 0 | `app/ratchets.json` |

`graph-store.ts` (440), `run-store.ts` (467), and `run-engine.ts` (530) are at explicit ceilings. Split them. Do not raise the ceiling to fit the rewrite.

Renderer rules:

- Do not wrap `ShellLayout` in `observer`. A run tick would re-render every surface.
- Do not mount every surface to keep them warm. PTY subscribe stays at shell mount (`ptyStore.init`, `getTerminalPool().init`).
- Do not `JSON.stringify` a graph snapshot on pointer move.
- Do not send vectors, the full adjacency list, or PTY bytes through `ultra:event`.

## IPC to add

Existing channels are listed in `app/src/main/index.ts` and `app/src/shared/preload-api.ts`. Keep `ultra:pty`, `ultra:pty:data`, and `ultra:pty-cmd` split. Add:

| Channel | Direction | Note |
| --- | --- | --- |
| `ultra:graph-list` | invoke | Top-level `*.graph` names in the open project. |
| `ultra:graph-read` | invoke | One file, validated `CanvasGraph`. |
| `ultra:graph-write` | send | Debounced atomic write of a validated graph. |
| `ultra:project-list` | invoke | Markdown paths under the project, capped. |
| `ultra:project-read` | invoke | One markdown body or a refusal reason. |
| `ultra:project-write` | invoke | Safe write, 100_000 byte cap. |
| `ultra:studio-session` | send / event | Start, send instruction, file-changed, end. Metadata and text. Not PTY bytes. |
| `ultra:memory` | invoke / event | Connect probe, list windows, neighborhood. No vectors. |

Remove when the owning PR lands: `ultra:library-import`, `ultra:apply-workspace`, and the `skillsByNode` field on `ultra:run-start`.

## What dies

Delete only in the PR that replaces the behavior. Do not leave a rail button pointing at a deleted view.

| Remove | PR |
| --- | --- |
| Title-bar tabs, token readout, cost readout, System view, Forge and System rail entries | Shell |
| Ports, reduce nodes, edge kinds, gate edges, edge labels | Graph |
| `features/forge/**`, `forge-store`, `compilePrompt`, `materializeSkills`, patch/diff UI, budget meter, `skillsByNode` | Studio |
| Gate engine, NDJSON completion, `ultra-output.md`, `@@ULTRA:DONE@@`, log table, retained-diff Apply | Runs |
| `memory-store` mock, `http://memory.local`, spaces, dreaming, 2,000-token compiler | Memory |

`GraphDef` in `app/src/shared/contracts/graph.ts` is removed in the runs PR. The graph PR adds `CanvasGraph` beside it and does not lower an arrow into `kind: 'data'`.

## Code order

1. Shell. Unmount Forge and System. Their files may remain until later PRs.
2. Graph. Canvas schema, xyflow behavior, inspector, undo, `.graph` load/save.
3. Studio. Document, files IPC, CodeMirror, final form, harness session. The run prompt becomes that final form.
4. Runs. Review, timeline, execution, one-agent schedule. Remove ports, gates, and the old completion protocol.
5. Memory. Utility, probe, lists, neighborhood.

Each PR is reviewable on its own. `npm run verify` is the gate: typecheck, ratchet, unit, build, source e2e. Real Node, not Bun (`app/scripts/check-node.mjs`).

## Tests

- Vitest: `app/src/**/*.test.ts(x)`.
- Playwright source: `npm run test:e2e`.
- Playwright release: packaged perf only. Skip-clean when the `.app` is absent.
- Update baselines in `app/e2e/frames.spec.ts-snapshots/` after the pixels match. Do not hand-edit PNGs first.
- The prototype is exercised by hand in a browser. Do not add a test runner for `design/ui/`.
