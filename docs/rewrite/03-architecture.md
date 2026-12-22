# 03 — Target architecture

> The whole-system design for the rewrite: processes, boundaries, protocol,
> state ownership, security, failure semantics, and performance budgets.

## 1. Process model

```
┌─────────────────────────────────────────────────────────────────────────┐
│ ultra-shell (Rust, Tauri 2)                                              │
│  - window/webview (WKWebView | WebView2 | WebKitGTK)                     │
│  - menus, tray, dialogs, theme, single-instance, deep links, updater     │
│  - spawns + supervises 2 engine children: --role run, --role memory      │
│  - App Nap / background keep-alive (macOS)                               │
│  - app prefs file owner (app config dir/ultra-state.json)                │
└───────┬──────────────────────────────┬──────────────────────────────────┘
        │ Tauri commands/events        │ child process spawn (no shell)
        │ (control plane, small JSON)  │
┌───────▼──────────────────────┐       │
│ Renderer (React 19 webview)  │       │
│  window.ultra bridge         │       │
└───────┬──────────────────────┘       │
        │ loopback WS (binary PTY)     │
        │ + HTTP (typed control)       │
        │ 127.0.0.1:<ephemeral>        │
┌───────▼──────────────────────────────▼──────────────────────────────────┐
│ ultra-engine --role run                                                  │
│  Bun.serve HTTP + WebSocket, bearer auth                                 │
│  run engine / graph run scheduler / replay                               │
│  PTY registry + dispatch + ring + flow control (Bun.Terminal)            │
│  harness adapters (structured first, PTY fallback)                       │
│  Studio sessions, Chat turns, generative UI broker, workflow runtime     │
│  safe project filesystem + isolated workspace copies                     │
└──────────────────────────────────────────────────────────────────────────┘
┌──────────────────────────────────────────────────────────────────────────┐
│ ultra-engine --role memory                                               │
│  Bun.serve HTTP (token), bun:sqlite store, provider probes, CLI ask      │
└──────────────────────────────────────────────────────────────────────────┘
```

Two engine roles share one compiled binary (`--role run|memory`) but run as
separate OS processes. Rationale: preserve the current crash fence (a PTY/harness
crash must not take down SQLite/providers; a DB/provider crash must not kill
live runs). Both are spawned by the Rust shell, each with its own token/port
(or one token scoped per role — prefer **separate per-process tokens and
ports**).

Renderer never runs Node/fs/PTY. Engine never touches webview APIs. Shell never
understands the domain model beyond lifecycle/config.

## 2. Responsibility matrix

| Concern | Owner | Notes |
|---|---|---|
| Window geometry/state, theme sync, traffic-light insets | shell | Tauri window APIs; renderer reads via bridge |
| Menu/tray/global shortcuts, open-external, show-in-folder | shell | native Rust; emits small events |
| Single instance / deep link open-project | shell | forward to engine / renderer |
| App prefs (`ultra-state.json` v2) | shell | atomic temp+fsync+rename; renderer saves via debounced command; flush on quit |
| Engine process lifecycle, crash fence, tokens, ports | shell | spawn sidecar, parse handshake line, health, restart policy |
| Graph model, `.graph`/`.studio.json`/`.chat.json` validation & writes | engine run | path safety rules; renderer sends relative paths only |
| Project catalog / recent projects | shell | path existence + recent list; engine uses project root sent by shell/renderer |
| Run state machine, replay ring, mock fixtures | engine run | authoritative; events to all clients |
| PTY sessions, ring, attach tokens, dispatch, kill | engine run | `Bun.Terminal`; survives renderer reload/window close |
| Harness discovery (PATH/login shell), adapters, model catalog | engine run | same rules as current `harness-paths` + env override |
| Studio session, chat planning turns | engine run | one Studio session per open draft; separate from graph runs |
| Workflow runtime/compiler/checks/gates/artifacts/packages | engine run | checks may use `Bun.WebView`/`Bun.Image`/`Bun.diff` |
| Memory SQLite, provider probes, embeddings, neighborhood | engine memory | vectors never leave this process |
| Auto-update | shell | Tauri updater plugin + signed releases |
| Appearance/system theme | shell→renderer | Tauri event + initial command |
| "Is a live session active?" keep-alive | shell | engine reports active PTY count or shell polls `/health` |

## 3. Transport design

### 3.1 Why not Tauri IPC for everything

The current Electron app pushes PTY bytes over `webContents.send` with
`Uint8Array` via structuredClone. Tauri's `invoke`/`Channel`/event system is
fine for small control JSON, but:

- Tauri `Channel` payload format and raw binary delivery have historically
  been fragile on some webviews (the earlier Tauri variant lost
  `InvokeResponseBody::Raw`; `Vec<u8>` replayed as JSON number arrays).
- High-frequency PTY chunks (up to 256 KB, every <16 ms while running) and run
  event firehoses belong on a dedicated ordered stream, independent of the
  shell's command serialization.
- A protocol server also unlocks headless CLI/TUI/CI/remote clients — the
  main architectural win from research.

### 3.2 Chosen data plane

- Engine `run` role starts `Bun.serve({ hostname: "127.0.0.1", port: 0, tls? no })`
  and picks an ephemeral port. It prints **one handshake line** on stdout:

  ```
  ULTRA_ENGINE_READY {"role":"run","port":53421,"token":"<64 hex>","protocol":1,"pid":12345}
  ```

  (`memory` role prints the same shape with `"role":"memory"`.)
- Shell reads the handshake, validates fields, stores token in memory only,
  exposes connection info to the renderer via a Tauri command
  `engine_info(role)` (returns `{port, token, protocol}`). Never log the token;
  never write it to disk; never put it in a URL query string.
- HTTP requests: `Authorization: Bearer <token>` (or `x-ultra-token`), only
  from the engine-bound origin; engine rejects missing/invalid tokens with
  401 and checks `Host`/`Origin` where available. Bind loopback only. No CORS
  wildcard; respond with `Access-Control-Allow-Origin` only for the known
  webview origin if needed.
- WebSocket: connect `ws://127.0.0.1:<port>/v1/stream?role=run`; token sent
  in the `Sec-WebSocket-Protocol` subprotocol (e.g.
  `ultra.v1, bearer.<token>`) or first `hello` frame; engine validates before
  accepting. Prefer the first-frame auth inside the typed protocol so logs
  don't capture tokens in subprotocol headers in dev tools.
- WebSocket frames:
  - **Text frames**: JSON control/events (TypeBox-validated envelopes).
  - **Binary frames**: `[4-byte seq][2-byte session-index? or fixed JSON
    header?]` — simplest robust design: binary frame contains a small JSON
    header prefixed length + raw chunk bytes, or route PTY bytes through a
    dedicated per-session binary framing. See `05-bun-engine.md` §4.
- Optional **Unix socket / named pipe** listener (`ULTRA_ENGINE_SOCKET`) for
  headless/CLI/local TUI clients; not used by webview (WKWebView can't dial
  unix sockets directly). Default: loopback WS/HTTP only; add unix socket when
  headless runner lands.
- Shell does **not** proxy the firehose. It only provides connection info and
  native commands. (Fallback if loopback bind is blocked: shell exposes a
  narrow authenticated streaming proxy — documented, not default.)

### 3.3 Protocol envelope (v1)

Use JSON-RPC-like conventions but keep domain methods readable and typed.
Text frame payloads:

```jsonc
// client -> engine request
{ "id": 42, "method": "pty.attach", "params": { "sessionId": "pty-123" } }

// engine -> client response
{ "id": 42, "result": { "token": "tok_...", "cols": 120, "rows": 32 } }
{ "id": 42, "error": { "code": "session_not_found", "message": "..." } }

// engine -> client notification (no id)
{ "method": "run.event", "params": { /* RunEvent */ } }
{ "method": "pty.session", "params": { /* PtySessionNotice */ } }
{ "method": "pty.data", "params": { "sessionId": "...", "seq": 17, "bytes": ... } } // text path: base64-free? see below

// client -> engine notification
{ "method": "session.ack", "params": { "sessionId": "...", "bytes": 8192 } }
```

- **Binary PTY data does not use base64.** Use a binary WebSocket frame:
  ```
  bytes 0..4   uint32 big-endian seq
  bytes 4..8   uint32 big-endian headerLen
  bytes 8..8+headerLen  UTF-8 JSON: { "sessionId": "pty-…" }
  remaining bytes: raw terminal chunk
  ```
  (Or pre-register a numeric stream id per session in `pty.attached` to drop
  the JSON header entirely: `[u32 seq][u16 streamId][bytes]`. Prefer the
  compact form; keep header form as fallback if test needs self-describing
  frames.)
- Server → client events are ordered per connection. PTY chunks carry dense
  per-session `seq`; client drops `seq <= highWater` (same rule as current
  `PtyDataNotice`). Event firehose (`run.event`) and PTY data can share the
  connection (ordering across types is not required) or use separate WS
  connections (`/stream` for events, `/pty` for bytes) to avoid head-of-line
  blocking. **Recommendation: one WS for run/control events + one PTY WS**;
  both authenticated with the same token. This mirrors the current split
  `ultra:event` vs `ultra:pty:data`.
- Backpressure: WebSocket `pause()/resume()` on the server side per client;
  app-level ack for PTY (`session.ack` every 8 KB rendered) drives the engine's
  ring/XOFF logic. For run events, slow clients get dropped connections or
  ring replay on reconnect (bounded ring per run).
- Reconnect/replay: client sends `hello` with `lastEventSeq`/`runId`; engine
  replays buffered notices/ring before live data. Same semantics as
  `run-host-replay.ts` and PTY ring replay today.

### 3.4 Method map (initial; contract names finalized in `packages/contracts`)

All existing `PreloadApi` capabilities map 1:1 onto protocol methods so the
renderer port is mostly a transport swap.

| Domain | Methods (request/response or notification) | Replaces (current IPC) |
|---|---|---|
| session | `hello`, `ping` | — |
| flags/config | `config.flags`, `config.liveConfig`, `config.models` | `flags`, `config.liveConfig`, `config.models` |
| run | `run.start`, `run.cancel`, `run.ack`, event `run.event` | `run.start` (`ultra:run-start`), `run.cancel`, `run.ack`, `ultra:event` |
| pty | `pty.attach`, `pty.detach`, `pty.write`, `pty.resize`, `pty.ack`, `pty.kill`; events `pty.session`, `pty.attached`, `pty.data` (binary) | `ultra:pty-cmd`, `ultra:pty`, `ultra:pty:data` |
| project | `project.select` (shell command), `project.recent`, `project.openRecent`, `project.list`, `project.read`, `project.write`, `project.delete` | `ultra:project-*` |
| graph | `graph.list`, `graph.open`, `graph.read`, `graph.ensure`, `graph.write`; event `graph.refused` | `ultra:graph-*` |
| studio | `studio.read`, `studio.write`, `studio.session`; event `studio.session` | `ultra:studio-*` |
| chat | `chat.read`, `chat.write`, `chat.turn`; event `chat.turn` | `ultra:chat-*` |
| memory | `memory.connect`, `disconnect`, `ask`, `facts`, `memories`, `neighborhood` | `ultra:memory-*` |
| package | `package.open`, `root`, `close`, `list`, `read`, `write`, `compile` | `ultra:package-*` |
| workflow | `workflow.catalog`, `install`, `installLocal`, `installArchive`, `uninstall`, `start`, `gate`, `cancel`, `get`, `readArtifact`; event `workflow.event` | `ultra:workflow-*` |
| ui (generative) | `ui.respond`; event `ui.request` | `ultra:ui-*` |
| state | `state.load`, `state.save`, `state.flush` (shell-owned via Tauri command, or engine? see §4) | `ultra:state-*` |
| update | shell Tauri commands/events | `ultra:update-*` |

Shell-side Tauri commands (small, native):

| Command | Purpose |
|---|---|
| `engine_info(role)` | returns `{port, token, protocol, pid}` for run/memory |
| `dialog.selectDirectory` / `dialog.selectFile` | native pickers |
| `shell.setWindowBackground(hex)` | match CSS paint color (validated allowlist) |
| `shell.appearanceSync()` / event `shell:appearance` | system theme |
| `shell.pickProject` | open dialog + return path (shell records recent) |
| `shell.prefsLoad` / `shell.prefsSave` / `shell.prefsFlush` | `ultra-state.json` v2 |
| `shell.openExternal(url)` | validated http/https/mailto only |
| `shell.showItemInFolder(path)` | reveal project/artifact |
| `shell.windowAction(action)` | minimize/maximize/close/drag handled via data-tauri-drag-region |
| `shell.openedWith(path)` event | deep link/single-instance open |
| `updater.*` | check/download/install/restart |

## 4. State ownership and persistence

| State | Where stored | Owner | Sync strategy |
|---|---|---|---|
| Graph document | `<project>/*.graph` | engine run | read/validate/write via `graph.*`; debounced write from renderer (200 ms) or immediate engine-side validation; atomic temp+fsync+rename |
| Studio versions | `<graph-basename>.studio.json` | engine run | `studio.write` debounced; session stream events |
| Chat plan | `<project>/*.chat.json` | engine run | `chat.write` |
| App prefs | shell app config dir `ultra-state.json` v2 | shell | `recentProjects[≤8]`, `open{projectPath,graphFile}`, `memory{embed,llm}`, `runs[path,≤20 summaries]`; renderer debounced save + main 250 ms trailing writer + quit flush; never store graph itself |
| Theme | webview `localStorage` key `ultra.theme` | renderer | shell reads system appearance; renderer controls app theme |
| Run/event history | engine run in-memory + optional SQLite journal | engine run | ring replay on reconnect; SQLite journal mandatory for workflow runs/artifacts |
| Memory DB | `userData`-equivalent app data dir `memory.sqlite` (exact path from shell dirs) | engine memory | WAL; vectors never cross protocol |
| Artifacts/workflow runs | app data dir + project-adjacent as designed | engine run | `Bun.Archive` packages, SQLite manifests |
| Live PTY sessions | engine run memory only (records outlive run until reset) | engine run | ring 4 MB/session; attach replay |
| Shell window state | Tauri window state plugin or own JSON | shell | on move/resize debounce |

**Path safety remains engine-side** for every project file:
relative, ends `.md` or `.graph`/known extension, no absolute, no `..`, lstat
each component refusing symlinks and non-regular files, realpath under project
root + sep, markdown ≤ 100,000 bytes, listing ≤ 200 paths, no `node_modules`
walk for project listing. The shell only asks the OS directory dialog and
returns the absolute directory; engine receives the project root explicitly.

## 5. Lifecycle, crash fence, shutdown

1. Shell starts. Single-instance guard (Tauri single-instance plugin or own
   socket/lock).
2. Shell resolves the project/open graph from prefs, spawns `ultra-engine
   --role run` and `--role memory` with clean env (`PATH` blessed from login
   shell discovery done in Rust or engine; see `04-tauri-shell.md` §8),
   `ULTRA_STATE_DIR`, and pipe stdout/stderr. No shell interpolation; direct
   argv spawn.
3. Each engine prints `ULTRA_ENGINE_READY {...}`; shell waits up to 5 s
   (configurable); failure/timeout = record crash, apply backoff.
4. **Crash fence (ported from `run-host-lifecycle.ts`)**: at most 3 crashes in
   30 s; backoff 0 / 250 / 500 ms capped at 2 s. A dead `run` engine's
   in-flight run is **never auto-reposted**; renderer receives
   `engine.disconnected { role, reason }` and shows failure state. Memory
   engine restart is allowed under the same fence; clients reopen/reconnect.
5. Webview reloads/reopens: engine keeps sessions/rings; renderer re-handshakes
   with `hello`, reattaches PTY sessions with a fresh token (stale token
   detach ignored), replays events. No transcript loss.
6. Quit: shell sends `POST /v1/shutdown` (or SIGTERM) to run engine; engine
   kills PTY process groups gracefully-first (Ctrl-C/`\x03`, 500 ms grace,
   SIGTERM group, SIGKILL group, always wait capped) then confirms; memory
   engine closes SQLite; prefs flushed; hard kill timeout (e.g., 5 s) with
   `--no-orphans` / process-group kill safety.
7. macOS App Nap: shell holds an `NSProcessInfo` activity for the app lifetime
   **or** while PTY sessions are active / engine children alive; Tauri window
   config `backgroundThrottling: "disabled"` (verify exact key in
   `04-tauri-shell.md` §7). Never rely on default background behavior.

## 6. Security model

- **Renderer:** no Node, no fs, no shell, no arbitrary IPC. Tauri
  `contextIsolation` equivalent is inherent; capabilities restrict which
  commands/plugins the webview can call; custom Rust commands validate every
  argument with serde + explicit checks (path lengths, allowlisted actions,
  URL scheme allowlist, hex color regex).
- **CSP:** `default-src 'none'; script-src 'self'; style-src 'self'
  'unsafe-inline'; img-src 'self' data: blob: asset: http://asset.localhost;
  font-src 'self' data:; connect-src http://127.0.0.1:* ws://127.0.0.1:*;
  media-src 'self' blob:; frame-src 'self' blob:` (adjust for
  generative-UI sandbox iframes; prefer separate asset protocol). No remote
  script origins. In dev, allow Vite dev URL only.
- **Engine HTTP/WS:** loopback bind only; per-process random 256-bit token;
  require token on every HTTP route and on WS handshake first frame; reject
  oversized bodies; validate all payloads with TypeBox before dispatch
  (`Value.Check`), same rule as current main. Token never written to disk or
  logs; passed via stdout handshake pipe (shell reads, does not echo).
- **Secrets/provider keys:** if stored, use `Bun.secrets`/OS keychain in engine
  memory role (or shell keychain command), never SQLite plaintext, never
  renderer localStorage.
- **Filesystem:** engine path rules (§4) are mandatory for every project
  operation, including workflow packages and Studio links. Workflow setup
  commands run in isolated workspace copies unless the gate explicitly writes
  to the project.
- **Harness processes:** sanitized env (explicit allowlist + project cwd),
  process group per session, kill whole group, no inherited engine token or
  provider secrets unless the harness needs them (decide per adapter).
- **Generative UI/WebView automation:** run in a separately supervised
  headless WebView / sandbox with no access to engine token; screenshots and
  navigation results flow back as data only.
- **Updates:** signed artifacts (Tauri updater signatures + OS codesigning /
  notarization); verify signatures on load.

## 7. Performance budgets (ported + new)

| Budget | Target | Where enforced |
|---|---|---|
| Cold start, app process to first paint / `domcontentloaded` | < 3,000 ms (keep; target < 1,500 ms with Tauri) | packaged smoke, `perf` spec adapted |
| Shell + engine RSS (steady, idle cockpit) | < 300 MB combined main/engine processes (define measurement: exclude webview helper? current budget is main-process RSS; rewrite gate: shell+engine +webview helper breakdown recorded) | perf spec |
| 40-node graph pan | p95 frame < 33 ms (16 ms target) | renderer perf spec (Chromium + WKWebView sample) |
| PTY ring | 4 MB per session; coalesce 16 ms; flush at 64 KB | `pty-registry` unit tests |
| PTY flow control | XOFF above 100 KB unacked; XON below 10 KB | registry + renderer ack tests |
| Renderer ack | every 8 KB written to xterm | terminal-pool tests |
| PTY chunk/write | chunk max 256 KB; write max 64 KB | contracts + WS frame caps |
| Scrollback | 10,000 lines | xterm config |
| WebGL | visible terminal only, 3 retries then DOM fallback | terminal-pool tests |
| Event replay ring | bounded per run (current replay cap) | run-host-replay tests |
| Ratchet | default 400 lines/file; `@ts-expect-error` count 0 | `bun` script + ratchet.json |
| Engine handshake | < 500 ms to READY (AOT) | shell supervisor test |
| Engine restart | fence max 3/30 s, backoff 0/250/500 ms cap 2 s | shell unit tests |

## 8. Failure-mode table (acceptance criteria)

| Failure | Required behavior |
|---|---|
| Harness crashes/exits | run step failures per current rules (exit 0 after output completes; early/non-zero fails; host retry ≤2 for live), next agent logic unchanged |
| Renderer reload/crash | engine keeps PTY/run; new renderer reattaches, replays ring/events, no lost output |
| Engine `run` crash | shell reports disconnect; fence; in-flight run NOT re-posted; prefs intact |
| Engine `memory` crash | run engine unaffected; memory UI shows disconnected; restart allowed under fence |
| Shell crash | engine detects parent death (`--no-orphans` / pipe EOF), kills harness groups, exits; no orphaned children |
| Slow renderer | WS backpressure; PTY XOFF at 100 KB; run event ring drops/replays per policy, never unbounded memory |
| Stale attach/detach | generation token; stale operations ignored |
| Double launch | single-instance focuses existing window and forwards project path |
| Port collision / bind failure | engine uses port 0; shell timeout surfaces clear error; fatal only if repeated under fence |
| Token leak attempt | no token in URLs/logs/prefs; engine 401s unauthenticated |
