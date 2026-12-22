# 05 — Bun engine (`ultra-engine`): deep detail

> One TypeScript codebase, one compiled artifact with two roles
> (`--role run` and `--role memory`). This document specifies package layout,
> protocol server, PTY engine on Bun, harness adapters, run/Studio/Chat logic,
> memory, workflow runtime with Bun built-ins, and the compile/ship pipeline.

## 1. Package layout

Suggested rewrite tree (keep contracts shared with the renderer):

```
engine/
├── package.json
├── tsconfig.json
├── bunfig.toml
├── src/
│   ├── main.ts                  # entrypoint: parse --role, dispatch run|memory
│   ├── env.ts                   # env/config parsing, no .env in compiled builds
│   ├── protocol/
│   │   ├── server.ts            # Bun.serve HTTP + WS, auth, routing
│   │   ├── handshake.ts         # prints ULTRA_ENGINE_READY line
│   │   ├── dispatch.ts          # request validation (TypeBox) + handler map
│   │   ├── stream.ts            # event/pty WS hubs, subscriptions, replay
│   │   └── methods/             # per-domain handlers (run, pty, graph, ...)
│   ├── fs/
│   │   ├── paths.ts             # path rules (lstat, realpath-under-root, size caps, listing cap)
│   │   ├── atomic.ts            # temp+fsync+rename
│   │   ├── project-catalog.ts
│   │   └── project-files.ts
│   ├── run/
│   │   ├── engine.ts            # run state machine (ordered agents, retries)
│   │   ├── replay.ts            # event ring + reconnect replay
│   │   ├── mock-fixtures.ts
│   │   └── harness-window/      # generative UI broker + harness window protocol
│   ├── pty/
│   │   ├── registry.ts          # sessions, tokens, ring, kill, reset
│   │   ├── terminal-adapter.ts  # Bun.Terminal driver (replaceable with node-pty adapter)
│   │   ├── dispatch.ts          # bracketed paste, ready-gate/quiet, verification
│   │   └── spawn.ts             # process-group spawn/kill helpers
│   ├── harness/
│   │   ├── paths.ts             # discovery (env, settings, login PATH, common dirs)
│   │   ├── codex/               # app-server JSON-RPC client + TUI adapter
│   │   ├── grok/                # ACP + TUI + headless adapter
│   │   ├── claude/              # stream-json adapter
│   │   ├── gemini/              # stream-json adapter
│   │   ├── zcode/               # headless/structured + TUI adapter
│   │   └── catalog.ts           # model catalog fetch
│   ├── studio/                  # Studio document/session, reads links, compile
│   ├── chat/                    # chat plan turn (headless)
│   ├── memory/
│   │   ├── main.ts              # role memory server + methods
│   │   ├── store.ts             # bun:sqlite schema/WAL/UDF/hooks
│   │   ├── probe.ts             # embed/chat provider probes
│   │   └── cli-chat.ts          # CLI ask fallback
│   ├── workflow/
│   │   ├── compiler.ts          # package -> lockfile (existing logic)
│   │   ├── runtime.ts           # step execution, checks, gates, artifacts
│   │   ├── checks/              # webview/image/diff/shell checks
│   │   ├── packages.ts          # Bun.Archive pack/install, signing
│   │   └── registry.ts / signing.ts
│   ├── ui-host/                 # generative UI tool-server (stdio shims unchanged)
│   └── features/                # Bun-native utilities (cron, diff, markdown wrappers)
├── migrations/                  # SQL files (embedded via --asset or imports)
├── fixtures/                    # mock scripts/trees (embedded via --asset)
└── scripts/compile.ts           # bun build --compile --trim --asset ...
```

Shared contracts remain in one TS package consumed by both engine and renderer
(`packages/contracts` or current `app/src/shared` moved to `shared/`):
`@sinclair/typebox` schemas are the single source of truth for protocol and
domain shapes. Engine imports contracts + engine-only code; renderer imports
only contracts + bridge types.

`node:` imports policy in engine: use Bun APIs where they add value
(`Bun.file`, `Bun.write`, `Bun.spawn`, `Bun.Terminal`, `Bun.serve`,
`bun:sqlite`, `Bun.Glob`, `Bun.Archive`, `Bun.diff`, `Bun.markdown`); keep
`node:fs`/`node:path` for path-safety logic if simpler (Bun implements them),
but no Electron, no `@lydell/node-pty`, no `node:sqlite` requirement.

## 2. Compile and ship pipeline

### 2.1 Entry and role dispatch

```ts
// engine/src/main.ts
const role = parseRole(Bun.argv) // "run" | "memory"
if (role === "run") await startRunEngine()
else await startMemoryEngine()
```

Same compiled binary supports both; shell spawns it twice with `--role`.

### 2.2 Build script (`engine/scripts/compile.ts`)

```ts
const triple = process.env.ULTRA_TARGET_TRIPLE // passed by CI after `rustc -vV`
const outfile = `../src-tauri/binaries/ultra-engine-${triple}${process.platform === 'win32' ? '.exe' : ''}`

await Bun.build({
  entrypoints: ["./src/main.ts"],
  compile: { aot: true, outfile, /* trim via CLI flags if not exposed */ },
  // or invoke: bun build ./src/main.ts --compile --trim --asset fixtures --asset migrations --outfile ...
})
```

- CLI recommended (canonical per Bun docs):
  ```sh
  bun build engine/src/main.ts --compile --trim \
    --asset engine/fixtures --asset engine/migrations \
    --outfile src-tauri/binaries/ultra-engine-$(uv run? no)...
  ```
- Name target triple via `rustc -vV | sed -n 's/^host: //p'`.
- Build per host (macOS arm64 first). No cross-compiled AOT.
- Run `bun check --aot` + a smoke `bun test --aot` for engine unit tests in CI.
- Keep `--no-aot` comparison in benchmarks.

### 2.3 Asset resolution

Compiled binaries resolve `import.meta.dir` under `/$bunfs/...`; embedded
`--asset` folders are readable via `node:fs` inside `/$bunfs`. Provide:

```ts
export function assetPath(...parts: string[]): string {
  const base = process.env.ULTRA_DEV === "1"
    ? new URL("../fixtures/", import.meta.url).pathname   // dev: real dir
    : join(import.meta.dir, "fixtures")                    // compiled: embedded
  return join(base, ...parts)
}
```

(`--asset ./fixtures` places the folder name in the virtual root; confirm exact
layout in Spike S5 and write one helper used everywhere.) SQL migrations can
also be imported statically (`import migration from "../migrations/001.sql"
with { type: "text" }`) which avoids runtime asset paths entirely.

## 3. Protocol server on `Bun.serve`

### 3.1 Startup / handshake

```ts
const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex")
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  maxRequestBodySize: 16 * 1024 * 1024,
  fetch(req, srv) { return handleHttp(req, srv, ctx) },
  websocket: { open, message, close, pause? },
  error(err) { return Response.json({ error: "internal" }, { status: 500 }) },
})
const port = server.port
process.stdout.write("ULTRA_ENGINE_READY " + JSON.stringify({
  role, port, token, protocol: 1, pid: process.pid,
}) + "\n")
```

- Bind loopback only; do not log token; handshake on stdout is consumed by
  Rust supervisor only. Once handshake sent, redirect `console.*` to stderr
  (logs) — never stdout. (Important: any stray `console.log` before handshake
  would break parsing; buffer or route console logs to stderr from process
  start.)
- Optional unix socket listener for headless clients (`Bun.serve({ unix:
  socketPath, ... })`) when `--socket` provided; not needed for webview.
- HTTP auth middleware: read `Authorization: Bearer <token>` / fixed-time
  compare (constant-time compare on hex strings) for all routes except maybe
  `/health` (still keep token? shell knows it; keep auth on everything for
  simplicity).
- `GET /v1/health` → `{ role, protocol, activePtys, version }`.
- `POST /v1/shutdown` → starts graceful shutdown; responds after initiating.

### 3.2 WebSocket design

- Two endpoints:
  - `/v1/events` — JSON text frames: requests/responses/notifications for run,
    studio, chat, graph, memory (memory role uses its own port with same
    protocol subset), workflow, ui, config.
  - `/v1/pty` — JSON text control frames (`pty.attach/detach/write/resize/ack/
    kill` requests; `pty.session`, `pty.attached` notices) + **binary frames**
    for ordered PTY chunk bytes to avoid base64:
    ```
    binary frame: [u32 seq][u16 streamId][payload...]   // streamId assigned per attach
    ```
    `pty.attached` response includes `{ token, cols, rows, streamId }`.
    Client tracks `seq` high-water, drops duplicates (replay overlap), sends
    `pty.ack` every 8 KB written to xterm.
- WS auth: client sends first frame `{ method: "hello", params: { token,
  client: "renderer" | "cli" | ..., protocol: 1 } }`; server does not process
  other frames before `hello`; on failure close with code 4401. (Alternative:
  token in `Sec-WebSocket-Protocol`; first-frame keeps tokens out of URLs.)
- Server→client frames include `{ method, params }` with bare payload shape
  matching existing TypeBox contracts where possible (`RunEvent`, notices).
  Do **not** introduce a second envelope shape mismatch: one `dispatch.ts`
  builds both request responses and notifications; renderer validates with
  `Value.Check` in tests/dev.
- Backpressure: for each socket, maintain bounded outgoing queue; when queue
  high, call Bun's WebSocket `pause()` (1.4.1) on the client socket? note:
  `pause()/resume()` are for incoming messages per Bun docs; for outgoing use
  `ws.send` return value/backpressure + bounded ring + drop/replay policy;
  verify exact semantics in spike S2. PTY flow uses the ack ring (below).
- Reconnect/replay: `hello` may include `{ lastEventSeq, runId?,
  sessionIds? }`; engine replays from run event ring and PTY ring before live
  chunks (same logic as `run-host-replay.ts` / `pty-registry` today). Events
  carry monotonically increasing `seq` per run/connection.

### 3.3 Method dispatch and validation

```ts
type Handler = (params: unknown, ctx: ConnCtx) => Promise<unknown> | unknown
const handlers: Record<string, Handler> = {
  "session.ping": () => ({ ok: true }),
  "run.start": (p) => runEngine.start(expect(RunStartRequest, p)),
  ...
}
```

- Every params payload checked with TypeBox (`Value.Check` / `Value.Parse`)
  before touching state. Invalid → `{ error: { code: "invalid_params", ... } }`.
- Errors are typed codes (not stack traces): `invalid_params`,
  `not_found`, `refused` with reason, `busy`, `internal`.
- Response/request ids per connection; requests may be concurrent; mutating
  handlers are serialized per domain/run/session via per-key promise chains or
  a simple async mutex to avoid races (e.g., attach/detach/dispose). Keep
  identity/generation tokens for PTY.

## 4. PTY engine on Bun

### 4.1 Adapter boundary

Keep a `PtyDriver` interface so the transport/PTY implementation can fall back
to `@lydell/node-pty` or another backend during the spike if needed:

```ts
interface PtyDriver {
  spawn(opts: PtySpawnOptions): PtyHandle
  // handle: pid, write(bytes), resize(cols, rows), kill(signal?), onData, onExit
  // plus flow control primitives discovered in Spike S1 (pause/resume or equivalent)
}
```

`BunTerminalDriver` implements it with `Bun.spawn` + `terminal: {}`:

```ts
const proc = Bun.spawn(argv, {
  cwd,
  env,
  stdin: "pipe", stdout: "pipe", stderr: "pipe",
  terminal: { cols, rows, data(term, data) { onChunk(data) } },
})
proc.terminal.write(...)
// resize API: verify exact method in Bun docs/spike (proc.terminal.resize?)
```

Port existing `pty-registry.ts` semantics unchanged:

- Session record: `{ sessionId, token, generation, harness, pid, ring (4 MB
  seq-numbered chunks), coalescer, lastActivity, state, recorder }`.
- **Coalescer timer must fire independently of reads** (bug #1 from the Tauri
  retro): use a `setInterval`/timer that flushes buffered chunks every 16 ms
  or immediately when ≥ 64 KB accumulated; never gate flush only on a read
  callback path. Bun timers/event loop work like Node here; hop into the loop
  independently.
- **Ring buffer** holds up to 4 MB per session, seq-numbered; attach replays
  ring then live; client dedupes by seq.
- **Attach/detach generation tokens** (bug #3): attach hands out a fresh
  random token + stream id; only newest attach installs; stale detach with old
  token ignored. Concurrent attach commands serialized per session.
- **Records outlive the run**: `killAll()` at run settle reaps process groups
  but keeps session records until `reset()` at next run start.
- **Kill** (port existing law): child spawned as session/process-group leader
  if Bun supports it; graceful-first via `\x03`, 500 ms grace, SIGTERM to
  group, SIGKILL; always wait capped for exit; ESRCH tolerated. Verify Bun
  `spawn`/kill process-group behavior in spike S1; if Bun lacks process-group
  setup, wrap with `setsid`/`portable-pty`/Rust helper — decide in spike.
- **Write dispatch** (port `pty-dispatch.ts` unchanged):
  bracketed-paste wrapping when `?2004` observed, separate Enter ~150 ms later,
  ready-gate on stream quiet (~1.2 s quiet, cap ~8 s), sanitize C0/C1, post-
  dispatch echo verification with one retry; refuse multiline without `?2004`.
- **Ready-gate on first output** for early writes lost on macOS (bug #2):
  hold dispatch/user writes until first output observed (bounded timeout for
  silent programs) even though quiet-gate is stricter later; never write
  before child attached.
- **Flow control**: renderer acks bytes written to xterm (`pty.ack`); engine
  pauses PTY at >100 KB unacked, resumes at <10 KB. How to pause under
  `Bun.Terminal` is the #1 spike question: check for a pause/resume API
  (preferred) or emulate by XOFF (`\x13`/`\x11` writes to terminal master/slave
  path used today) or by pausing socket delivery while ring backpressures;
  if none gives real backpressure, fall back to the node-pty driver until
  resolved. Document measured behavior with a 5 MB burst fake harness.
- Session notices: `pty.session` (session state), `pty.attached` (token/cols/
  rows/streamId), binary chunks, exit notices match existing TypeBox shapes
  (`PtySessionNotice`, `PtyDataNotice`, etc.) with fields adapted for the
  new envelope.

### 4.2 PTY test suite port

Port and keep these as the acceptance gate for Spike S1:

- `pty-registry.test.ts` (state transitions, replay, tokens, kill,
  concurrent attach, reset)
- `pty-dispatch.test.ts` (bracketed paste, Enter split, ready-gate on quiet,
  verification/retry)
- `pty-driver.test.ts`, `live-routing.test.ts`
- `e2e/pty.spec.ts` with deterministic fakes (`e2e/pty-fakes.ts` /
  `fixtures/fake-*.sh`): `?2004`, spinner frames, `[y/n]` block, notify JSON
  to `$EVENTS_FILE`.
- New backpressure test: burst 5 MB fake output, assert ring cap/XOFF/XON,
  renderer ack path drains without unbounded memory and no chunk loss.

## 5. Harness adapters (structured first)

Keep current adapter interfaces and test shims; change the **default mode**
per harness to the structured protocol where it exists, with PTY/TUI still
available for interactive runs and unverified harnesses.

| Harness | Structured path (default for headless/studio/chat/workflow) | Interactive/TUI path | Notes |
|---|---|---|---|
| Codex | `codex app-server` JSON-RPC over stdio (thread/start, turn/start, turn/interrupt, approvals; streamed item events) | PTY TUI via `Bun.Terminal` | reuse existing app-server adapter; expand event mapping; approvals surface as engine→client requests/gates |
| Grok | ACP (`agent … stdio`) for studio/chat/memory ask; headless mode when suitable | PTY TUI (`grok`) | existing ACP adapter; add structured event/approval mapping |
| Claude | `claude -p --output-format stream-json …` | PTY if needed | existing adapter |
| Gemini | stream-json adapter | PTY if needed | existing adapter |
| zcode | `zcode -p --json` headless when available / events-file hooks if configured | PTY TUI (`droid`) | keep existing TUI behavior verified |

- Spawn via `Bun.spawn` (argv array, no shell). Env allowlist; `cwd` project
  or isolated workspace; PATH from shell discovery.
- Model catalog fetch stays in engine (provider endpoint via `Bun.fetchSession`
  if proxies/custom CAs needed).
- Structured completion rules replace “exit code only” where protocol exists:
  completion/state derives from protocol events + declared outputs/checks;
  PTY exit semantics remain for TUI sessions and harnesses without structured
  mode (preserves current live-run rules: output observed + exit 0 completes,
  early/non-zero fails, retries ≤2).

## 6. Run engine, filesystem, Studio, Chat

- **Run engine:** port `run-engine.ts`, `run-store` server-side state,
  `run-host-replay.ts`. One agent at a time in canvas order; stop kills only
  waiting agent; mock runs deterministic fixtures (embedded via `--asset`);
  live runs open PTY sessions + structured adapters. Engine owns the event
  ring and per-run replay. No agent-to-agent transcript piping.
- **Workspace isolation:** port `project-workspace.ts` (copy project to
  isolated dir, skip `node_modules`, destination must not nest project; engine
  reads copy for runs). Use `fs.cp`/`Bun.spawn(["cp","-R",...])`? Prefer
  explicit recursive copy excluding patterns with `Bun.Glob` or `fs.promises.cp`
  filter; verify symlink handling (do not follow symlinks outside root).
- **Path safety:** port `project-files.ts` rules 1:1: relative, no `..`,
  lstat each component, refuse symlinks/non-regular, realpath under root + sep,
  markdown ≤ 100,000 bytes (never truncate), listing ≤ 200, no `node_modules`
  walk. Reuse existing unit tests.
- **Studio:** port `studio-session.ts`/`studio-file.ts`; one session per open
  draft; not killed by graph-run `killAll`; CodeMirror edits sent as protocol
  `studio.write`; CLI edits the original project file (not isolated copy);
  transcript/events streamed.
- **Chat:** headless harness turn returns JSON plan; renderer applies plan as
  today (`chat-apply`); engine just owns turn lifecycle + file read/write.
- **Generative UI broker:** port `run-host/ui/*` (parent/remote host, tool
  server on stdio for harness-spawned MCP bridge). Engine exposes
  `ui.request`/`ui.respond`; `ui-bridge` can remain a bundled small script
  launched by harnesses (build separately with Bun or embed as asset).
  Harness window: a second Tauri webview window or sandboxed iframe via shell
  — decide in implementation; engine owns protocol and permissions.

## 7. Memory role (`--role memory`)

- Separate process, own loopback port/token, own `/v1/events` (or simple HTTP
  RPC; same envelope code reused).
- **`bun:sqlite` store:** replace `node:sqlite` calls with `Database` from
  `bun:sqlite`; enable WAL, foreign keys, busy timeout; port schema from
  current `memory-host` (`sql.ts`, `store.ts`). Use `db.function()` for any
  custom SQL function, `db.onUpdate/onDelete` hooks if needed, `using` for
  statement lifetime. Vectors stored as BLOB and computed within this process
  only — never sent over protocol (existing rule).
- **Provider probes / CLI ask:** port `probe.ts`, `cli-chat.ts`; use
  `Bun.spawn` for CLI ask; `Bun.fetchSession` for custom TLS/proxy if user
  configures; `Bun.secrets` for API keys if stored.
- **Crash fence** enforced by shell; memory restart reconnects and returns
  empty/loaded DB state; no vectors cross to renderer.

## 8. Workflow runtime built on Bun built-ins

Port existing `shared/workflow/*` compiler/registry/signing/lockfile into the
engine and wire new Bun capabilities into checks and packages:

| Capability | Engine implementation | Use |
|---|---|---|
| Manifest/config parsing | native TOML/YAML/JSON imports + `Bun.YAML`, JSON5/JSONC; `.jsonl` for event streams | workflow manifests, config, lockfiles, event logs |
| Package archives | `Bun.Archive` (zip + tar/gzip), `Bun.hash` | pack/install/sign workflow packages; marketplace installs |
| Check: rendered-site visual | `Bun.WebView` (headless navigate/click/evaluate/screenshot) + `Bun.Image` (resize/crop/encode, screenshot diffs/thumbnails) | visual-diff checks, mobile/desktop viewport checks, artifact previews |
| Check: links/a11y/HTML/DOM | `Bun.WebView` evaluate + `fetch` + `HTMLRewriter` + `Bun.markdown` | link checks, DOM assertions, content checks |
| Check: text/markdown/code | `Bun.diff` for patch/diff expectations; `Bun.markdown` for structure checks | expected-output diffs, summary rendering |
| Step: setup/tool scripts | `Bun.$` / `Bun.spawn` with env allowlist, timeout, cwd in isolated workspace | package setup commands, deterministic tool steps |
| Scheduled runs | `Bun.cron` (in-process or OS-level) | heartbeat/scheduled workflows; persist schedule metadata |
| Artifacts store | filesystem + SQLite manifests; optional `Bun.Archive` for export | gate inputs/outputs, run manifests |
| Provider/network | `Bun.FetchSession`, HTTP/2/3 fetch, TLS options | workflow HTTP checks, registry publish |
| Image artifacts | `Bun.Image` metadata/encode | screenshots/gates previews |

- `Bun.WebView` notes: uses system WebKit on macOS; needs installed
  Chrome/Chromium/Edge on Linux/Windows. Engine should probe availability and
  report a clear check failure (`webview_unavailable`) rather than crash;
  allow disabling in CI. Never give WebView the engine token; it loads
  sandboxed file/HTTP URLs only.
- Gates: engine exposes `workflow.gate` and UI renders inputs; state persists
  in SQLite + run manifest; resume on approval.
- No agent-to-agent transcript piping; step handoffs are declared artifacts
  with schema checks (extend as product thesis says).

## 9. SQLite journal and recovery

- Memory DB path: shell passes `--data-dir`; engine uses
  `<data-dir>/memory.sqlite` (exact naming TBD; mirror current userData
  layout).
- Run history journal (optional but recommended for workflow runs):
  `<data-dir>/runs.sqlite` WAL with tables for runs, steps, events (or NDJSON
  per run + index), artifacts. Replay from ring for live UI; journal for after
  restart and workflow resume.
- All writes engine-side, single-writer per process; atomic filesystem writes
  via temp+fsync+rename (reuse `atomic.ts`).

## 10. Testing the engine

| Suite | Runner | Notes |
|---|---|---|
| Unit/contract (existing `*.test.ts`) | `bun test` (Vitest-compatible) | port imports (`from "vitest"` → `bun:test` or keep vitest alias); configure jsdom/happy-dom for renderer tests in `bunfig.toml`; `--isolate` where mocks mutate modules |
| PTY parity (fakes, real PTY) | `bun test` | `bun test --aot` also in CI after compile; uses real `Bun.Terminal` |
| Protocol tests | `bun test` | loopback server ephemeral port, handshake parser, auth 401s, TypeBox invalid params, replay |
| Typecheck | `bun check` + `bun check --aot` | incremental in dev |
| Lint/format | `bun lint --type-aware`, `bun fmt --check` | ratchet script runs with Bun |
| Headless CLI smoke | compiled binary | `./ultra-engine --role run` handshake, `/v1/health`, graceful shutdown with mock run |
| Agent E2E (real models) | opt-in only | keep `test:e2e:harness` against `omp` shims |

## 11. Bun/Node migration notes for existing engine code

- `node:sqlite` → `bun:sqlite`: `Database` API differences around
  prepared statement methods; port `memory-host/sql.ts` adapter and keep
  `sqlite-boundary.test.ts`.
- `@lydell/node-pty` → `BunTerminalDriver` behind `PtyDriver`; keep
  `node-pty` driver in repo temporarily as fallback if Spike S1 finds a gap.
- `child_process.spawn` → `Bun.spawn` (or `node:child_process` works on Bun;
  prefer Bun for process handle control, verify process-group kill).
- `fs`/`path` stay on `node:` APIs (Bun implements them) or mix with
  `Bun.file`/`Bun.write`; avoid subtle differences by keeping `node:path` and
  a thin file helper that uses `Bun.write` for streaming big writes.
- `process.parentPort` / Electron IPC disappears: replaced by protocol
  handlers and internal function calls inside the engine.
- Electron `app.getPath` disappears: shell passes dirs via CLI/env:
  `--data-dir <app_data_dir>`, `--config-dir <app_config_dir>`,
  `--log-dir <app_log_dir>` (engine never guesses user dirs).
- Keep TypeBox contracts untouched as far as possible (protocol envelope adds
  `id/method/params`; domain payloads keep existing shapes: `CanvasGraph`,
  `RunEvent`, `PtyDataNotice`, workflow contracts, etc.).
- Remove all Electron-specific flags meaning: `ULTRA_TEST`/`ULTRA_MOCK`/
  `ULTRA_LIVE` become engine startup config from shell (unpackaged debug only
  for test/mock; never env-driven in packaged app except explicit harness env
  overrides `ULTRA_LIVE_CLI*`).
