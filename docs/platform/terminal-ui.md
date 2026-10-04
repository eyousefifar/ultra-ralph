# Terminal UI — xterm.js 6 in the renderer

> Companion to [pty-engine.md](pty-engine.md). Renderer-side decisions for embedding live agent
> terminals in the execution surface (tab or pop-out window).

## 1. Packages (pin exact; addon/core versions must match)

| Package | Version | Role |
|---|---|---|
| `@xterm/xterm` | **6.0.0** | Core. Canvas renderer is **removed** in 6.x — fallback is DOM. |
| `@xterm/addon-fit` | 0.11.0 | fit + `proposeDimensions()` (use it to reject tiny sizes before resize). |
| `@xterm/addon-webgl` | 0.19.0 | Lazy, **visible terminal only**; `onContextLoss` → dispose → ≤3 retries → DOM fallback (Tabby's rule). Browsers cap ~8–16 GL contexts/page. |
| `@xterm/addon-serialize` | 0.14.0 | View snapshots for instant re-attach polish (server ring replay stays the source of truth). |
| `@xterm/addon-unicode11` | 0.9.0 | `term.unicode.activeVersion = '11'` — agent TUIs use emoji spinners; wrong widths corrupt grids. |
| `@xterm/addon-search` | 0.16.0 | Cmd+F. |
| `@xterm/addon-web-links` | 0.12.0 | Links. |

## 2. Component architecture

- **Hand-rolled** — there is no maintained React wrapper (all abandoned pre-5.x). One plain TS
  `TerminalPool` (per window) owns creation/disposal; React components are thin attach/detach
  views. The `Terminal` instance lives in the pool, **never in React state**.
- Effect cleanup must be **StrictMode-safe** and **reattach-safe**: a stale dispose must not
  delete a newer attach's pool entry nor send a stale detach token (identity guard + generation
  token — the variant's terminal race class; see [../learnings/tauri-variant-retro.md]).
- `term.open(container)` requires a visible, non-zero-size container — hidden tabs open lazily
  or replay on show.

## 3. Data flow & backpressure

```ts
// PTY -> UI (ordered chunks from run-host via window.ultra.pty.onData)
queue.push(bytes);
if (!writing) drain();
function drain() {
  const next = queue.shift()!;
  term.write(next, () => {
    acked += next.byteLength;
    if (acked >= 8 * 1024) { window.ultra.pty.ack(sessionId, acked); acked = 0; }
    queue.length ? drain() : (writing = false, acks.flush());
  });
}
```

- Run-host parks the PTY (XOFF) above ~100 KB unacked, resumes (XON) below ~10 KB.
- Never `term.write` unbounded — xterm throws at a 50 MB un-handled watermark.
- Resize: `ResizeObserver` → debounced 32 ms → `fit.fit()` → `pty.resize(cols, rows)`. Resize
  before dispatching prompts (TUIs lay out to the current size).

## 4. Conventions specific to this repo

- **Theme from `styles/globals.css` tokens only** — map `--bg-code`/`--accent-ink`/status colors
  into `term.options.theme`; keep the background **opaque**; swap the whole theme object on
  light/midnight change.
- **`data-testid` everywhere** (`terminal-container`, `terminal-rows`, session tab, kill button)
  — the Playwright suites assert through these.
- **Assertions read the buffer, not the DOM**: `term.buffer.active.getLine(y).translateToString(true)`
  is renderer-independent (works under WebGL and DOM). Expose a dev-only `window.__ultra.termText(id)`
  behind an env flag for specs.
- Scrollback 10k; `convertEol: false` (PTYs deliver real `\r\n` semantics); `allowProposedApi: true`
  for serialize; mouse-reporting modes pass through untouched (`onData`/`onBinary`) — agent TUIs
  use them.
- **Typing in E2E**: Chromium-side WebDriver key synthesis needs OS window focus; drive the same
  data path via `term.input()` through a dev-only hook, and cover physical typing in manual
  verification. Keep physical-keyboard checks in the manual script.
