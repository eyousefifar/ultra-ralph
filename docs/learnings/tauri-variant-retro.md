# Tauri Variant Retro — what the misfired variant proved

> Context: a complete Tauri 2 + Rust (`portable-pty`) implementation of the live-terminal feature
> was built in the wrong place (a scaffold instead of this repo) — then deleted. Before deletion,
> everything it *proved* was distilled into `docs/platform/`. This file records those findings,
> mapped to this repo's Electron stack, so none of the hours re-buy themselves.

## What the variant verified end-to-end
Real Codex (prompt dispatched once → file created → `agent-turn-complete` → node COMPLETED,
14 s) and real Grok (screen-stability tier → COMPLETED, 35.6 s), both through a real PTY with
transcripts recorded; 47 tests; a 3-spec E2E driving the packaged UI.

## Defects found during integration — and the Electron mapping

| # | Defect (as observed in the variant) | Rule for this repo |
|---|---|---|
| 1 | **Coalescer starvation** — a "flush every 16 ms" loop that only evaluated the window after a blocking `read()` returned starved single output bursts indefinitely. | The coalescer's timer must fire independently of reads. In run-host: emit on `setTimeout` expiry, not only after `onData`. |
| 2 | **Early writes discarded** — master-side writes before the child attached to the PTY slave vanished silently (macOS). | Ready-gate all dispatch/user writes on first observed output (bounded wait for silent programs). |
| 3 | **Stale async dispose race** — StrictMode/reattach cleanup ran late, deleted the *newer* pool entry and detached the *newer* sink. Two concurrent attach commands also completed out of order, letting the stale sink win. | Identity guards + generation tokens on every attach/detach, and only the newest token installs. Applies verbatim to the React `TerminalPool`. |
| 4 | **Channel payload format** — `InvokeResponseBody::Raw` on a Tauri channel never surfaced in webview `onmessage`; bare `Vec<u8>` replays serialized as JSON number arrays. Took a minimal "channel ping probe" to isolate. | Electron's structuredClone carries `Uint8Array` over `webContents.send` natively — but the lesson generalizes: **verify the transport with a 2-line ping probe before debugging anything above it.** |
| 5 | **macOS App Nap** — with the window unfocused, WKWebView suspended JS; channel deliveries arrived **~60 s late**, breaking every background-output assertion. Fixed with `NSProcessInfo.beginActivity(UserInitiated | IdleSystemSleepDisabled)`. | Electron equivalents: `powerSaveBlocker.start('prevent-app-suspension')` while sessions are attached + `backgroundThrottling: false` on the window. Add before E2E, not after. |
| 6 | **Event envelope mismatch** — the relay emitted `{event: …}` while the store discriminated on the bare `type` field; every status update silently no-op'd. | Emit **bare** payloads on `ultra:event`-style channels; the renderer's TypeBox check (`Value.Check`) doubles as the shape guard that would have caught this in seconds. |

## Process lessons

- **Fixtures-as-specs**: deterministic fake harness scripts (enable `?2004`, spinner frames,
  optional `[y/n]` block, notify-style JSON to `$EVENTS_FILE`) made every detection decision
  unit-testable and CI-fast. Port the three fakes (`fake-codex`, `fake-grok`, `fake-echo`) as-is.
- **Canonicalized trust paths**: codex rejected trust for `/var/…` when the workspace was
  actually `/private/var/…` — write the canonical path into `[projects."…"]`.
- **Screen-diff dispatch verification**: after typing a prompt, diff the rendered screen; the
  echo must appear, else retry once then surface `waiting_user`. Cheap and catches every
  "dispatch landed nowhere" failure class.
- **Stale bundle hygiene**: the E2E kept testing an old renderer because `tauri build` skipped
  re-embedding changed frontend assets when no backend file changed. Electron-vite rebuilds
  always, but the discipline stands: assert the built artifact contains your new probe string
  before debugging through it.
- **Toolchain notes (historical)**: WebdriverIO workers crash under the bun-shim `node`; run
  browser-tooling CLIs with real Node. `tauri-driver` has no macOS support; Playwright
  (`_electron.launch`) — already this repo's stack — has no such gap.
- **Proportionality**: the variant over-built for a first slice (graph engine hooks, pop-out
  lifecycle, recording). The integration plan here sequences driver → IPC → surface → detection
  so each phase stands alone.
