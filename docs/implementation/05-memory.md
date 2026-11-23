# Memory

Audience: an implementation agent. Read `00-architecture.md`.

Visual contract: `#view-memory` in `design/ui/index.html`. Behavior: `bindMemory`, `buildMemoryCorpus`, `memoryNeighborhood`, `layoutMemory`, `renderMemoryGraph`, `bindMemoryPointer`, `paintVirtual` in `design/ui/app.js`. Authored seed: `ULTRA.memory` in `design/ui/data.js`.

The spec vault `~/Codes/memory-nexus` is documents. It has no server. Use it for the words below and for the local model defaults. Do not implement its HTTP API, its Next.js dashboard, or its scale stack.

## Contract

Setup, until Connect

- Two providers, embeddings and language model. Embeddings are Local or Remote. The language model is Local, Remote, or CLI (`droid` or `grok`).
- Local defaults, from `memory-nexus/20-Architecture/Contracts/Model-Provider-Contract.md`:
  - Chat `http://127.0.0.1:8080/v1`, model `qwen3.8-9b-distill-q4km`
  - Embeddings `http://127.0.0.1:8081/v1`, model `qwen3-embedding-0.6b-q8_0`, 1,024 dimensions, cosine
- Switching Local, Remote, or CLI stashes the mode you leave. Switching back restores it. Do not wipe the mode you are leaving. CLI defaults to `droid` and `glm-5.3-flash` until the operator changes them. An empty grok model leaves that CLI's current model.
- Connect is blocked while an embeddings endpoint or model is empty, or while an HTTP language model is empty. The error is "Both models need an endpoint and a model." A CLI language model is ready when the endpoint is `droid` or `grok`.
- HTTP Connect probes both endpoints off the renderer, 5 seconds each. A CLI language model probes embeddings first, then one read-only turn: `Reply with the single word pong`. The reply must contain `pong`. That turn is longer than 5 seconds and shorter than the memory IPC wait. Failure stays on the setup screen with the probe's reason. Success shows `Connected · embeddings ${where} · ${model} · language model ${where} · ${model}`. The CLI status names the CLI model, or the CLI id when the model is empty. It does not say the embeddings are that CLI.
- Ask is shown only after a CLI language model connects. One question, one read-only turn, the reply on the screen. No fact write. No corpus embed. The child cwd is the temp directory.
- Disconnect returns to setup and keeps the field values and the selected unit.

After connect

- A facts list, a memories list, and a neighborhood graph.
- Search is a case-insensitive substring. It resets that list's scroll. Empty filter copy is "Nothing matches." Counts are the full count, or `N of M` when filtered.
- The graph is a BFS of depth 2 around the focused unit, cap 36 nodes. Edges are drawn only when both ends are in the set. Types drawn are `SUPERSEDES` and `DERIVED_FROM` only.
- Layout is columns by hop, 8 cards per column. Card size 168×78. Focus is `.on`. Closed is `.closed`.
- Selecting a row or a card focuses it and does not toggle off. The matching rows scroll into view.
- Pan by dragging the canvas. Wheel zooms around the pointer, clamp 0.2–2.5. `+` and `−` multiply by 1.15 about the canvas center. Fit recenters. A drag that starts on the zoom control does not pan.
- Clipped copy: `${shown} memories around ${focus}. Depth 2. The rest stay in the lists.` Otherwise omit the second sentence.
- Default focus on connect is the cite-format unit when nothing was selected (seed id `u-4877`).

Do not show spaces, recall modes, dreaming, a 2,000-token compiler, or `http://memory.local`. Do not index a graph run as a fact. Activity is not memory.

## What the spec contributes

Use these shapes. Ignore the rest of the vault for this screen.

| Keep | Leave for the memory product |
| --- | --- |
| Unit, fact, `DERIVED_FROM`, `SUPERSEDES` | `RELATED_TO`, spaces, evidence, valid time, Recall ranking, BM25 |
| Provider URLs and model ids above | Postgres, Qdrant, Elysia, Envoy, Next.js, Sigma, Graphology |
| Graph depth default 2 | Hard max 4, 25 branches, 200 edges, 20 paths, `asOf` |

`Local-Profile.md` is superseded in that vault. Do not cite it as permission for SQLite. SQLite is in this app because the cockpit is local and the scale profile is the wrong install. Say that in comments only if a reader would otherwise "correct" it back to Postgres.

The prototype's `buildMemoryCorpus()` (40 hubs and 4,000 facts) is a dev fixture for the lists and the cap. Ship the authored seed. Gate the stress set behind a dev action or a test. Do not generate 4,000 rows in the renderer on connect.

## Data

```ts
type Unit = { id: string; kind: 'source' | 'fact'; text: string; closed?: boolean }
type Fact = {
  id: string
  subject: string
  predicate: string
  object: string
  unitId: string
  state: 'approved' | 'closed'
}
type MemEdge = { id: string; source: string; target: string; type: 'SUPERSEDES' | 'DERIVED_FROM' }
```

Arrow direction is source → target. `DERIVED_FROM` points at the source unit. `SUPERSEDES` points at the replaced unit. The walk is undirected. The draw is directed.

Authored seed, matching `design/ui/data.js`: facts for tone, audience, and cite format; units `u-3001`, `u-4821`, `u-5102`, `u-2201`, `u-4877`, `u-1944`; edges `u-4821` and `u-5102` derived from `u-3001`, `u-4877` derived from `u-2201`, `u-4877` supersedes `u-1944`.

Neighborhood query, run in `memory-host`:

```text
neighborhood(focusId):
  BFS both directions, depth ≤ 2, stop at 36 nodes
  edges = stored edges whose ends are both in the set
  return { nodes, edges, clipped } and nothing else
```

List query: a window `{ offset, limit, q }` of one-line rows. The renderer does not receive the full table when it only needs a window. A compact cache of one-line rows is acceptable for a few thousand facts. The embedding matrix is not.

Schema in SQLite, synchronous API, one file under `userData/memory.sqlite`:

- `units(id, kind, text, closed)`
- `facts(id, subject, predicate, object, unit_id, state)`
- `edges(id, source, target, type)`
- `providers` is not in this file. Provider fields live in prefs (`00-architecture.md`) so a database reset does not forget the endpoints.

Case-fold `text`, `subject`, `predicate`, and `object` into a column on write. Search is `LIKE` on that column. No FTS at this size.

## Process

`memory-host` is a utility process. Fork it the way `app/src/main/run-host.ts` forks `run-host`, with its own crash fence. It does not share a crash domain with PTYs.

Use `node:sqlite` `DatabaseSync`. Electron 43 embeds a Node that has it. Vitest on the Node 20 toolchain does not. Put the driver behind a small module imported only by the utility bundle. Unit-test the SQL strings and the BFS with a fake driver, or with `node:sqlite` when the test process is Electron. Do not open the database in the renderer, in main, or in `run-host`.

Do not add `better-sqlite3` unless `node:sqlite` fails to open the file inside the utility. Do not add `hnswlib-node`.

IPC (`ultra:memory`):

- `connect` `{ embed, llm }` → probe, then `{ ok } | { reason }`
- `disconnect`
- `ask` `{ text }` → one CLI turn, `{ text } | { reason }`. Refused when the connected language model is not a CLI.
- `facts` / `memories` window queries
- `neighborhood` `{ focusId }` → at most 36 nodes and their edges

Payloads are id, kind, one line, the fact triple, state, and edge endpoints. No vectors. No adjacency list of the whole store.

Probe: a short timeout (5 s) to each HTTP base URL. Chat: `GET ${origin}/v1/models` or the lightest documented ready call. Embeddings: one `POST /v1/embeddings` with a one-token input is enough to prove the model id. A CLI language model uses the harness driver instead of `/v1/chat/completions`, after the embeddings probe. Run it in `memory-host`. If the probe fails, do not mark connected and do not block the window.

`app/scripts/local-embed.mjs` is the local embeddings server for the workflow test. It loads `Xenova/all-MiniLM-L6-v2` (384 dimensions) and listens on `127.0.0.1`. `--fixture` serves deterministic 384-d vectors and does not download weights. Design defaults stay `qwen3-embedding-0.6b-q8_0` at 1,024 dimensions. Weights cache under `app/.cache/embed`.

Embeddings are not on the Connect path beyond that one probe call. Do not embed the corpus before showing lists. When a later write needs a vector, batch it in `memory-host` (batch 32, timeout 120 s) and store the floats in SQLite as a blob. Brute-force cosine over a few thousand 1,024-d vectors is a few million FLOPs and stays in that process. Skip it until a feature asks for semantic search. This screen's search is substring.

Fact write (extract with the language model, link edges) is not on this screen. Do not build the memory-nexus fact-write pipeline here. The seed and a later explicit import are the writes. Studio may pass `{ name, text }` pairs into a harness prompt (`03-studio.md`). That list is a read of focused facts, not a second store.

## UI

Replace `app/src/renderer/src/features/memory/memory-view.tsx` and delete `stores/memory-store.ts`. Do not extend the mock.

```
MemoryView
  setup form until connected
  else
    FactList      useVirtualizer, estimateSize 64, overscan 12
    MemoryList    same
    MemCanvas     overflow hidden, grab cursor
      world       transform translate(pan) scale(zoom), origin 0 0
      cards       button.m-node, position absolute, data-id
      svg         one cubic per edge, marker #mem-arrow
      zoom        + / − / fit, bottom left, excluded from pan
```

Reuse the prototype geometry:

- `x = 36 + (col + across) * (168 + 88)`, `y = 28 + down * (78 + 36)`, 8 rows per column.
- Cubic controls along the dominant axis, pull `max(24, |dx| or |dy| / 2)`. Anchors on the card sides.
- `SUPERSEDES` uses a distinct stroke (the prototype's orange). `DERIVED_FROM` uses the normal edge stroke.
- Wheel: `zoom * exp(-deltaY * strength)`, strength 0.04 when `deltaMode === 1`, else 0.0016. `{ passive: false }`.
- Drag button 0, movement at least 4px, not starting on the zoom control. A press that does not move on a card selects it.
- `+` / `−` call the step about the canvas center. Fit returns early when the canvas has no client size.
- The agent canvas `curve()` is not used here. Memory edges are local cubics.

`@tanstack/react-virtual` is already a dependency and is already used by `log-table.tsx`. Use it for both lists. Do not mount 4,000 buttons. The log table itself is removed in `04-runs.md`. Keeping the dependency for these lists is the reason.

Cards are `<button>` elements, not xyflow nodes. Do not put them in `#world` or give them class `g-node`. The agent `drawEdges` and `growWorld` would pick them up.

Selection is pointer-up, matching the prototype, so a pan that starts on a card does not also reselect.

Provider fields are controlled inputs. Typing in them is an input, so graph shortcuts stay blocked (`02-graph.md`).

## Libraries

| Use | Why |
| --- | --- |
| `node:sqlite` in the utility | No native rebuild. Off the UI thread. Ships with Electron 43. |
| `@tanstack/react-virtual` | Already depended. Fixed row height 64. |
| DOM cards + one SVG | 36 nodes, column layout, accessible buttons. |

Do not use `@xyflow/react` for this graph. It is the agent canvas, with handles and a minimap. Do not add Sigma or Graphology. Those are the memory-nexus web console, for a large WebGL explorer. Labels here are HTML.

## Performance

- Never on the renderer thread: SQLite, embedding HTTP, chat HTTP, vector math, the full edge list, the embedding matrix.
- Connect's probe is one in-flight request per provider. A second click does not start a second probe.
- Neighborhood responses are capped at 36 nodes. The renderer can paint that on every selection, then fit. Do not animate the layout.
- Pan and zoom write `transform` on the world. They do not re-layout cards and they do not query SQLite.
- Search does not rebuild the graph. It filters one list.
- The stress fixture, when run from a test, must keep the neighborhood at 36 and the mounted rows inside one viewport plus overscan.

## Tests

- BFS: the cite cluster around `u-4877` is under the cap and is not clipped. A hub with a wide neighborhood sets `clipped` and returns 36 nodes.
- Edge filter drops edges with an end outside the set.
- Substring search is case-insensitive and reports `N of M`.
- Empty endpoint refuses without a network call. A stubbed probe failure stays on setup. A stubbed success shows the status line.
- Remote stash: switching away and back restores the endpoint.
- Disconnect keeps the focused id.
- Virtualizer test: a 4,000-row array mounts well under 100 buttons.
- No test starts Postgres, Qdrant, or a real llama.cpp.

Delete `memory-view` tests that mention spaces, dreaming, recall mode, or the 2,000-token budget. Update `app/e2e/memory.spec.ts` and the memory frame in `frames.spec.ts` after the screen matches.

## Do not

- Do not restore the external Memory service poster.
- Do not put the 4,000-fact generator in the renderer.
- Do not send vectors over IPC.
- Do not block Connect on a full re-embed of the corpus.
- Do not write run transcripts into `units`.
- Do not implement Remember, Recall, Erase, or dreaming routes.
