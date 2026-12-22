# 06 — Renderer port: React UI on Tauri webview + loopback engine

> The renderer is kept: React 19, MobX, `@xyflow/react`, `@xterm/xterm` 6 +
> addons, CodeMirror 6, Radix/Tailwind v4, cmdk, sonner, react-resizable-panels.
> What changes is the transport behind `window.ultra` and the shell that hosts
> it. Goal: **no domain rewrite**; only the bridge and a handful of sync→async
> API adaptations.

## 1. Renderer bridge contract

Keep the same surface shape as `app/src/shared/preload-api.ts` so stores keep
working:

```ts
// shared/preload-api.ts (renamed contracts/bridge-api.ts, same interfaces)
export interface PreloadApi {
  flags: UltraFlags
  appearance: AppearanceApi
  setWindowBackground(hex: string): void
  run: RunChannel
  pty?: PtyChannel
  library?: LibraryApi
  state: StateApi
  config: ConfigApi
  update?: UpdateApi
  project?: ProjectApi
  graph?: GraphApi
  package?: PackageApi
  workflow?: WorkflowApi
  ui?: UiApi
  studio?: StudioApi
  chat?: ChatApi
  memory?: MemoryApi
}
```

The new implementation (`renderer/src/bridge/index.ts`) assembles this object
at startup and assigns `window.ultra`. Boot sequence (`renderer/src/main.tsx`):

```ts
import { createBridge } from "./bridge"
const bridge = await createBridge() // Tauri invokes + engine connection(s)
window.ultra = bridge
root.render(<App />)
```

`createBridge()`:

1. Calls Tauri `invoke("engine_info", { role: "run" })` and `("memory")` →
   `{ port, token, protocol, pid }`. (In browser-only tests, connection info
   comes from injected `window.__ULTRA_TEST_ENGINE__` + stub shell.)
2. Calls Tauri `invoke("shell_flags")` for `{ test, mock, mockScript, live }`
   (test/mock only when unpackaged debug; same rule as today).
3. Calls `invoke("appearance_sync")` to cache initial dark state; subscribes
   to Tauri `shell:appearance` events.
4. Opens the engine **events WebSocket** (`/v1/events`) and lazily opens the
   **PTY WebSocket** (`/v1/pty`) when `pty` is first used (or both at boot to
   match current "subscribe at shell mount" rule — recommended: open both at
   shell mount and buffer events until stores subscribe).
5. Sends `hello` on each WS and awaits `{ ok: true, protocol: 1 }`.
6. Registers Tauri event listeners for `engine:ready`, `engine:status`,
   `shell:opened-with`, `updater:status`, `shell:closing`.

### 1.1 Transport helpers

```ts
// HTTP RPC for request/response methods
async function rpc<T>(role: "run" | "memory", method: string, params: unknown): Promise<T> {
  const { port, token } = info[role]
  const res = await fetch(`http://127.0.0.1:${port}/v1/rpc`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ id: nextId(), method, params }),
  })
  if (!res.ok) throw new BridgeError(await res.json().catch(() => null), res.status)
  const body = await res.json()
  if (body.error) throw new BridgeError(body.error)
  return body.result as T
}
```

- `rpc` validates result shapes with TypeBox in dev/test (`Value.Check`) —
  the shape guard that catches envelope drift (retro defect #6).
- Engine-pushed events arrive on `/v1/events`; the bridge demultiplexes by
  `method` and fans out to registered listeners (`run.onEvent`, `pty.onSession`,
  `studio.onSession`, `chat.onTurn`, `workflow.onEvent`, `ui.onRequest`).
- Reconnect logic lives in the bridge: on WS close, retry with backoff
  (unless shell reports engine fenced/exited); on reconnect send
  `hello { lastEventSeq }`, engine replays buffered notices. On
  `engine:ready` (new token/port after engine restart), close old sockets and
  reconnect with new info. **Never auto-restart an in-flight run**; the bridge
  emits a disconnected/notice event so run-store can mark it interrupted.
- PTY WS binary handling:
  - attach: send `{ id, method: "pty.attach", params: { sessionId } }`;
    response `{ token, cols, rows, streamId }` is forwarded as `pty.attached`
    notice.
  - incoming binary `ArrayBuffer`: parse `[u32 seq][u16 streamId][bytes]` →
    `{ kind: "pty-data", sessionId: streamId→session, seq, chunk: Uint8Array }`
    → existing `pty.onData` listeners. No base64 anywhere.
  - outgoing `pty.write`: binary frame `[u16 streamId][bytes]` on the PTY WS
    (or JSON `pty.write` for tiny text); `pty.ack` is JSON.
  - detach/resize/kill/ack: JSON text frames on PTY WS (ordered with writes).

### 1.2 Per-API mapping (old Electron preload → new bridge)

| `window.ultra` member | New implementation | Notes / behavior changes |
|---|---|---|
| `flags` | `shell_flags` (Tauri invoke) cached at boot | still sync object after bootstrap |
| `appearance.sync()` | cached boolean filled at bootstrap; `appearance_sync` refresh | **sync** retained by caching (no sync IPC exists) |
| `appearance.subscribe(fn)` | Tauri `listen("shell:appearance")` → `fn(dark)` | same unsubscribe |
| `setWindowBackground(hex)` | `invoke("set_window_background", { hex })` | Rust validates `^#[0-9a-fA-F]{6}$` |
| `run.start(req)` | `rpc("run", "run.start", req)` fire-and-forget | errors surface via bridge notice/run.event |
| `run.ack(runId, upTo)` | `rpc("run", "run.ack", { runId, upTo })` | or WS notify if Hot path; events WS text frame is fine |
| `run.cancel(runId)` | `rpc("run", "run.cancel", { runId })` | same semantics |
| `run.onEvent(fn)` | events WS subscription (`run.event` + `workflow.event`…) plus bridge-forwarded shell update notices | keep the same union the renderer consumed via `ultra:event` so stores don't change |
| `pty.*` | PTY WS binary protocol | see §1.1; identity/generation token logic in renderer `TerminalPool` unchanged |
| `state.load/save/flushSync` | `invoke("prefs_load")`, `prefs_save` (debounced 200 ms in renderer), close handshake for flush | `flushSync` is replaced by shell close handshake (§1.3); keep optional `flush()` promise |
| `config.liveConfig/models` | `rpc("run", "config.liveConfig" / "config.models")` | harness discovery moves engine-side |
| `project.select()` | `invoke("pick_directory")` (shell) then `rpc("run", "project.use", { projectPath })` | shell owns dialog+recent prefs; engine owns project fs rules; renderer orchestrates both |
| `project.recent/openRecent/list/read/write/delete` | `prefs` for recent dirs; project file ops via `rpc("run", "project.*")` | same path rules engine-side |
| `graph.*` | `rpc("run", "graph.*")`; `graph.refused` via WS event | atomic write/debounce unchanged (renderer debounces; engine validates) |
| `studio.*` | `rpc("run", "studio.*")`; session notices via WS `studio.session` | one Studio session per draft preserved engine-side |
| `chat.*` | `rpc("run", "chat.*")`; `chat.turn` event via WS | same |
| `package.*` | `rpc("run", "package.*")` | directory pick via shell invoke, then engine `package.open {root}` |
| `workflow.*` | `rpc("run", "workflow.*")`; events via WS `workflow.event` | gate/cancel/get/readArtifact unchanged |
| `ui.respond` / `ui.onRequest` | `rpc("run", "ui.respond", …)`; WS `ui.request` | same shape |
| `library.importFromDir` | `rpc("run", "library.importFromDir", { dir })` | engine validates dir & caps |
| `memory.*` | `rpc("memory", "memory.*")` against memory role port/token | memory role unavailability surfaces `{ reason }` like today |
| `update.*` | `invoke("updater_check" / "updater_download" / "updater_install")`; status via Tauri `updater:status` mapped into run event notices | existing title-bar chip unchanged |

Rule: **nothing in a store imports Tauri APIs directly** — only `bridge/*`
does. Browser tests can install a fake `window.ultra` as today, or run the
real bridge in “browser transport” mode against a spawned engine.

### 1.3 Quit-time prefs flush without sync IPC

Electron used `ipcRenderer.sendSync` / sync flush on quit. Tauri is async:
- Renderer keeps its 200 ms debounced `state.save`.
- Shell coalesces 250 ms trailing writer and always holds the latest accepted
  snapshot.
- On window close requested (Rust `WindowEvent::CloseRequested`), shell
  prevents close until cleanup completes, arms the close gate, emits
  `shell:closing` to the renderer, and waits up to 3 s for the renderer to
  flush prefs, graph, Studio, and chat writes and call `shell_close_ready`.
  It then flushes prefs (temp+fsync+rename), shuts down both engines, and
  exits. If the renderer does not answer, the timeout proceeds with the last
  accepted snapshot. Same durability guarantee, no sync IPC.

## 2. What renderer code stays untouched

- All React components/features (`features/chat|execution|generative|graph|memory|runner|studio|timeline`).
- MobX stores and models (`stores/*`), except optional signature tweaks for
  async `project.select`/`state.flush` and listening for `shell:closing`.
- `TerminalPool` and xterm addons; PTY ack/queue logic stays in the renderer
  (`terminal-pool.ts`), just fed by the bridge.
- CodeMirror setup, Markdown preview, graph canvas (`@xyflow/react`), Radix
  components, Tailwind tokens, `design/ui` untouched.
- Selectors/`data-testid` all preserved (E2E depends on them).
- TypeBox contracts in `shared/contracts` (moved to shared workspace package).

### 2.1 Renderer entry changes

```
renderer/src/
  main.tsx              # await createBridge(); mount App
  bridge/
    index.ts            # assemble window.ultra
    tauri.ts            # thin invoke/listen wrappers (only file importing @tauri-apps/api)
    engine-client.ts    # rpc(), WS connections, replay/seq, reconnect
    pty-binary.ts       # frame encode/decode
    browser-test.ts     # no-Tauri test transport (Playwright)
  stores/...            # unchanged except bridge-friendly async tweaks
  features/...          # unchanged
```

Drop: `src/preload/index.ts` (preload is gone), all `ipcRenderer` usage.

## 3. xterm.js 6 on WKWebView/WebKitGTK/WebView2

- Keep `@xterm/xterm@6` + `addon-fit`, `addon-search`, `addon-unicode11`,
  `addon-web-links`, `addon-webgl`, `addon-serialize` at pinned versions.
- Canvas renderer is removed in 6.x — only WebGL or DOM. Strategy unchanged:
  lazy WebGL on **visible** terminal only; on `onContextLoss` dispose →
  ≤3 retries → permanent DOM fallback. WKWebView exposes WebGL2; verify
  context limits and loss behavior in Spike S2. WebGL contexts are capped per
  page; only the visible terminal gets one.
- Fonts: ensure the mono font is bundled locally (`@font-face` self-hosted)
  and wait for `document.fonts.ready` before `fit.fit()`; avoid remote fonts
  (CSP blocks them anyway).
- Theme object built from `styles/globals.css` tokens only; keep backgrounds
  opaque; swap theme object on light/midnight change.
- Scrollback 10,000; `convertEol: false`; `allowProposedApi: true` for
  serialize; mouse reporting passthrough; `data-testid` attributes unchanged.
- Backpressure/ack path must be tested on WKWebView: the bridge writes
  `Uint8Array` chunks into the same queue; ack every 8 KB after xterm's
  `term.write` callback.
- Terminal instance lifecycle: pool + generation-token guards unchanged; never
  put xterm in React state/MobX.

## 4. CodeMirror / Markdown / xyflow / UI surfaces

- CodeMirror 6 works in WebKit; keep editor setup and `Studio` transcript
  column. Verify IME/composition and `ResizeObserver` under WKWebView in the
  spike (known WebKit quirks: selection painting, `@supports` differences).
- xyflow canvas: same React component and `panOnDrag={false}` settings; keep
  perf budget (40 nodes p95 <33 ms) measured in Chromium gate + a WKWebView
  spot check (Tauri debug perf command or manual record). Avoid JS-driven
  shadow/blur animations that force WebKit repaints.
- Tailwind v4 + `oklch` tokens: WKWebView on minimum macOS 12+ supports
  oklch; bump minimum macOS if needed (verify target). CSS `@property` and
  `color-mix` support verified in spike; avoid cutting-edge features not
  present in WebKitGTK (Linux) without fallbacks.
- Radix portals/cmdk/sonner work; verify focus rings and `dialog` behavior in
  WKWebView.

## 5. Renderer security posture

- No Node/fs/process access; CSP is set by Tauri (see `04-tauri-shell.md` §3).
- `connect-src` limited to `http://127.0.0.1:*` + `ws://127.0.0.1:*`.
- Bridge token stays in JS memory only; never in DOM/localStorage/logs/URL.
- Dev-only test hooks (`window.__ultra`, debug self-test commands) are gated
  by unpackaged debug builds only; packaged builds must not expose scripted
  playback via env vars (preserve the existing rule).
- Rendering untrusted content (Markdown, generative UI, workflow artifacts):
  sanitize or sandbox: `Bun.markdown` output is not sanitized — if the
  renderer renders markdown HTML, sanitize in engine or render to React
  elements (`Bun.markdown.react` equivalent for client; current renderer
  likely has its own markdown renderer — keep its sanitizer; do not inject
  raw HTML). Generative UI uses sandboxed iframe/WebView with no token access.

## 6. Renderer testing (no Electron)

- **Browser-mode tests:** Playwright launches Chromium against Vite preview
  (or dev) with a test bootstrap that injects engine `{port, token}` and
  stubs shell commands. The test fixture can spawn `ultra-engine --role run`
  (compiled or `bun run`) with a fixture project; dialog/prefs stubs map to a
  temp dir. This ports nearly all existing `app/e2e/*.spec.ts` (mock runs,
  chat, graph, studio, palette, memory, theme, frames/visual baselines in
  Chromium).
- **WKWebView-specific checks:** Tauri debug command exposing `runSelfTest(selector)`
  or a tiny recording manual script; screenshot/visual baselines are validated
  in Chromium first, then a WebKit pass covers font metrics/scrollbars (render
  to PNG via a debug `screenshot` command if feasible, or manual review).
- **Dev hook:** keep `window.__ultra.termText(id)` behind a debug flag for
  PTY buffer assertions (buffer-based, renderer-independent).
- **Unit/DOM:** `bun test` with jsdom/happy-dom + `@testing-library/react`;
  CSS/DOM behavior identical to Vitest config (migrate config to
  `bunfig.toml`).
- **Build:** Vite stays for the renderer (`@vitejs/plugin-react` +
  `@tailwindcss/vite`); switch to `bun build` only after a separate spike
  proves HTML entry/HMR/CSS pipelines meet the same output. Bun install/test/
  check/lint/fmt run the workspace regardless.

## 7. Perf and ratchet preservation

- Keep `ratchets.json` mechanics (default 400 lines/file, `@ts-expect-error`
  count 0); port the ratchet script to Bun (`bun run scripts/ratchet.ts`
  works unchanged; `bun check` replaces `tsc` in verify chain).
- Preserve perf specs: cold start (<3,000 ms; record Tauri shell-ready,
  engine-ready, first paint separately), steady RSS (<300 MB combined
  shell+engine; report webview helper RSS separately for visibility),
  40-node pan p95 <33 ms, PTY ring/flow thresholds.
- Instrument bridge with counters in dev (events/sec, bytes/sec, WS queue
  depth, xterm ack lag) to catch backpressure regressions on WKWebView.

## 8. Renderer port checklist

- [ ] `shared/contracts` extracted to a workspace package imported by both
      engine and renderer (no engine imports in renderer).
- [ ] `bridge/engine-client.ts` with rpc + events WS + pty WS + reconnect +
      hello/replay implemented and unit-tested with a local Bun server.
- [ ] `window.ultra` implemented with the same member set; store tests pass
      with bridge mocks unchanged (runtime/types).
- [ ] Async edge cases fixed: `project.select`, `state.flush`, close handshake,
      initial `appearance.sync` cache, `flags` bootstrap timing.
- [ ] `TerminalPool` fed by binary frames; ack every 8 KB; buffer assertions
      pass under Chromium + WKWebView spot check.
- [ ] Renderer entry blocks mount on bridge bootstrap (no flash of
      disconnected UI); failures show a readable fatal panel with retry.
- [ ] Playwright browser E2E suite ported with engine fixture harness.
- [ ] Visual baselines reviewed after the move from Chromium-in-Electron to
      Chromium-in-Playwright (same engine) — do not hand-edit PNGs.
- [ ] CSP verified under `tauri build` (no devtools/eval leaks; no remote
      fonts/scripts).
