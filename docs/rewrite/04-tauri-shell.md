# 04 — Tauri shell (Rust): deep detail

> `ultra-shell` is the tiny Rust/Tauri 2 desktop process. It hosts the existing
> React renderer in the OS webview, owns native desktop concerns, and
> supervises the Bun-compiled engine sidecars.

## 1. What the shell is responsible for (and nothing else)

**Owns**

- Main window creation, geometry, traffic-light/title-bar integration, theme
  sync, background paint color, window state persistence.
- Menus, tray, global shortcuts, single-instance, deep links, open external,
  reveal in folder, quit coordination.
- Native dialogs (project directory, package directory, file pickers).
- Engine child processes: locate sidecar, spawn `--role run` and `--role
  memory`, read handshake, expose `engine_info`, supervise, crash fence,
  restart, graceful shutdown, reap process groups.
- App prefs `ultra-state.json` v2 in the app config dir (atomic writes, debounce,
  quit flush).
- Tauri updater (signed), signing/notarization integration.
- macOS App Nap / background execution keep-alive (with `backgroundThrottling:
  "disabled"` in window config).

**Does not own**

- Domain validation (graph, run, workflow, memory, studio, chat), project
  filesystem reads/writes, SQLite, PTYs, harness discovery/adapters, or any
  firehose data. Those live in the engine (`05-bun-engine.md`).

## 2. Suggested crate layout

```
src-tauri/
├── Cargo.toml
├── build.rs
├── tauri.conf.json
├── capabilities/
│   └── default.json
├── binaries/                      # build output, gitignored
│   └── ultra-engine-<target-triple>[.exe]
├── icons/
├── Info.plist                     # macOS extras: ATS local networking, etc.
└── src/
    ├── main.rs                    # builder wiring only
    ├── lib.rs                     # run() target for mobile/desktop
    ├── state.rs                   # AppState (supervisor handles, prefs cache)
    ├── supervisor/
    │   ├── mod.rs                 # EngineSupervisor, roles, handshake
    │   ├── fence.rs               # crash fence (3/30s, backoff)
    │   ├── process.rs             # spawn, stdout reader, kill/grace
    │   └── paths.rs               # resolve_external_bin, log paths
    ├── commands/
    │   ├── engine.rs              # engine_info, engine_restart (dev only)
    │   ├── dialogs.rs             # pick directory/file
    │   ├── prefs.rs               # load/save/flush ultra-state.json
    │   ├── shell.rs               # openExternal, showItemInFolder, window
    │   └── updater.rs             # check/download/install
    ├── prefs.rs                   # v2 schema, atomic write, coalescing writer
    ├── appearance.rs              # nativeTheme -> event, background paint
    ├── power.rs                   # macOS NSProcessInfo activity; Win keep-awake
    └── menu.rs                    # app menu, tray, shortcuts
```

Cargo workspace: `src-tauri` can be a workspace member alongside any Rust
helper crates (none expected initially).

### Cargo dependencies (baseline)

```toml
[build-dependencies]
tauri-build = { version = "2", features = [] }

[dependencies]
tauri = { version = "2", features = ["macos-private-api"?] }  # do NOT enable macos-private-api unless required
tauri-plugin-dialog = "2"
tauri-plugin-updater = "2"
tauri-plugin-single-instance = "2"
tauri-plugin-opener = "2"          # if used for shell.openUrl; else custom Rust
tauri-plugin-window-state = "2"    # optional; or own prefs
serde = { version = "1", features = ["derive"] }
serde_json = "1"
tokio = { version = "1", features = ["process", "io-util", "sync", "time", "signal", "macros", "rt-multi-thread"] }
thiserror = "2"
tracing = "0.1"
tracing-subscriber = "0.3"
rand = "0.8"                      # not for tokens (engine generates); jitter/backoff only

[target.'cfg(target_os = "macos")'.dependencies]
objc2 = "0.5"
objc2-foundation = { version = "0.2", features = ["NSProcessInfo", "NSActivity", "NSString", "NSObject"] }
```

Pin exact versions at implementation time; Tauri 2 API names below are
verified in the migration spike S4.

## 3. `tauri.conf.json` (reference sketch)

```jsonc
{
  "$schema": "https://schema.tauri.app/config/2",
  "productName": "Ultra Ralph",
  "version": "0.2.0",
  "identifier": "com.ultraralph.app",
  "build": {
    "beforeDevCommand": "bun run --cwd renderer dev",
    "beforeBuildCommand": "bun run --cwd renderer build",
    "devUrl": "http://localhost:5173",
    "frontendDist": "../renderer/dist"
  },
  "app": {
    "windows": [
      {
        "label": "main",
        "title": "Ultra Ralph",
        "width": 1440,
        "height": 900,
        "minWidth": 1080,
        "minHeight": 680,
        "resizable": true,
        "fullscreen": false,
        "decorations": true,
        "titleBarStyle": "Overlay",   // macOS: native traffic lights over web content
        "hiddenTitle": true,
        "backgroundColor": "#111111", // native paint color; updated from renderer allowlist
        "backgroundThrottling": "disabled", // critical: keep WS/terminal processing alive in background
        "dragDropEnabled": false       // renderer handles DnD itself
      }
    ],
    "security": {
      "csp": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: asset: http://asset.localhost; font-src 'self' data:; connect-src http://127.0.0.1:* ws://127.0.0.1:*; media-src 'self' blob:; frame-src 'self' blob:"
    }
  },
  "bundle": {
    "active": true,
    "targets": ["app", "dmg"],
    "externalBin": ["binaries/ultra-engine"],
    "icon": ["icons/32x32.png", "icons/128x128.png", "icons/128x128@2x.png", "icons/icon.icns", "icons/icon.ico"],
    "macOS": {
      "minimumSystemVersion": "12.0",
      "signingIdentity": null,
      "entitlements": "entitlements.plist"
    }
  },
  "plugins": {
    "updater": {
      "pubkey": "<minisign/tuf public key>",
      "endpoints": ["https://updates.ultraralph.dev/{{target}}/{{arch}}/{{current_version}}"]
    }
  }
}
```

Notes:

- **`titleBarStyle: "Overlay"` + `hiddenTitle`** lets the existing custom
  title bar (React `title-bar.tsx`) keep its look while native traffic lights
  remain. The renderer must add `data-tauri-drag-region` to the draggable
  region (or call `startDragging` via the core window permission).
- On Windows/Linux, if frameless custom chrome is wanted, use
  `decorations: false` and implement min/max/close buttons through allowlisted
  core window permissions. Keep it simple initially: system decorations on
  Windows/Linux, overlay traffic lights on macOS.
- **CSP connect-src** must include only the loopback WS/HTTP origins the
  engine uses. In dev, Vite's WS URL must be allowed in the dev CSP.
- **`backgroundThrottling: "disabled"`** is the Tauri window config policy
  (values: `disabled`, `throttle`, `suspend`); this replaces Electron's
  `backgroundThrottling: false` and is required for background PTY output.
- Do **not** enable `macos-private-api` or transparent windows for v1.
- `Info.plist` for macOS should add local networking ATS allowance (no
  arbitrary loads):

  ```xml
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key><true/>
  </dict>
  ```

## 4. Capabilities and permission surface

Create `capabilities/default.json` scoped to the main window. Keep the
allowlist minimal: **core window permissions only** for what the custom title
bar/window needs; prefer custom Rust commands for dialogs/config/updater so
the webview never gets broad plugin permissions.

```jsonc
{
  "$schema": "../gen/schemas/desktop-schema.json",
  "identifier": "default",
  "description": "Main cockpit window: minimal native window controls; domain actions via custom commands.",
  "windows": ["main"],
  "permissions": [
    "core:default",
    "core:window:allow-start-dragging",
    "core:window:allow-minimize",
    "core:window:allow-toggle-maximize",
    "core:window:allow-maximize",
    "core:window:allow-close",
    "core:window:allow-is-maximized",
    "core:window:allow-set-title"
  ]
}
```

Rules:

- No `shell:allow-execute`, no `fs:*`, no `http:*`, no `dialog:*` permissions
  exposed to the renderer. Dialogs/updater/prefs go through our own
  `#[tauri::command]` handlers so Rust validates everything and the webview
  gets only narrow, typed calls.
- Devtools allowed only in debug builds (conditional capability or
  `#[cfg(debug_assertions)]`).
- Every custom command validates inputs explicitly: lengths for paths, hex
  regex for `setWindowBackground` (`^#[0-9a-fA-F]{6}$`), URL scheme allowlist
  `https:`/`http:`/`mailto:` for `openExternal`, known action strings for
  `windowAction`.

## 5. Engine sidecar lifecycle (Rust supervisor)

### 5.1 Locating the binary

Tauri `bundle.externalBin: ["binaries/ultra-engine"]` expects files named
`binaries/ultra-engine-<target-triple>[.exe]`, e.g.
`ultra-engine-aarch64-apple-darwin` or `ultra-engine-x86_64-pc-windows-msvc.exe`.
Build script (run before `tauri build` and `tauri dev`):

```
scripts/build-engine-sidecar.ts
  TRIPLE = rustc -vV | parse "host:"
  bun build engine/src/main.ts --compile --trim \
      --asset fixtures --asset engine/migrations \
      --outfile src-tauri/binaries/ultra-engine-${TRIPLE}[.exe]
```

`bun compile` is host-platform only — CI builds the sidecar on each target OS
and arch runner, then runs `tauri build`.

At runtime use Tauri's path resolver (`PathResolver::resolve_external_bin` /
`resolveExternalBin`) rather than hardcoding `Contents/MacOS`, and **spawn the
resolved path directly with argv** (never via a shell string).

### 5.2 Supervisor state

```rust
pub enum Role { Run, Memory }

pub struct EngineHandle {
    pub role: Role,
    pub pid: u32,
    pub port: u16,
    pub token: String,       // in memory only; never log/persist
    pub protocol: u32,
    pub child: tokio::process::Child,
    pub started_at: Instant,
}

pub struct EngineSupervisor {
    handles: Mutex<HashMap<Role, EngineHandle>>,
    crash_log: Mutex<HashMap<Role, VecDeque<Instant>>>, // fence
    shutdown: AtomicBool,
}
```

### 5.3 Spawn and handshake

1. `Command::new(sidecar_path).args(["--role", role, "--protocol", "1",
   "--state-dir", app_data_dir])`
   with `stdin(Stdio::null())`, `stdout(Stdio::piped())`,
   `stderr(Stdio::piped())`, `kill_on_drop(false)`.
2. Electron/main currently blessed PATH via login shell for harness discovery.
   In the rewrite: resolve login-shell `PATH` once in Rust (spawn `/bin/zsh -ilc
   'printf %s "$PATH"'` on macOS, `/bin/bash -ilc` fallback; on Linux `sh -ilc`
   or inherit; Windows inherit) and merge with current env, plus explicit
   `ULTRA_*` overrides. Pass merged PATH to engine. Document that engine's
   `harness-paths` owns final binary resolution.
3. Read stdout lines in a task with a deadline (5 s). First line matching
   `ULTRA_ENGINE_READY <json>` is parsed with serde into
   `{ role, port, token, protocol, pid }`; verify it matches the requested
   role/protocol, port is 1–65535, token length ≥ 32. Anything else is a
   startup failure (log last stderr lines; kill child).
4. On success: store handle, emit `engine:ready { role, port, token, protocol,
   pid }` to the webview, and flush remaining stdout/stderr lines to a rotating
   log (`app_log_dir()/engine-{role}.log`, token never logged). Child exit
   triggers `engine:status { role, state: "exited", code }` and the restart
   logic.
5. `engine_info(role)` command returns `{ port, token, protocol, pid }` from
   state; renderer uses it to open WS/HTTP.

### 5.4 Crash fence and restart

Port `run-host-lifecycle.ts`:

- On unexpected exit (not during shutdown): push `Instant::now()` into
  per-role crash deque, prune older than 30 s. If len ≥ 3 → do **not** restart;
  emit `engine:status { role, state: "fenced" }`; surface a recoverable banner
  in the UI (manual restart command in dev only; packaged UX can offer
  "Restart engine" which resets fence once).
- Otherwise backoff: first crash 0 ms, second 250 ms, third 500 ms, capped at
  2 s (`min(250 * 2^(n-1), 2000)`), sleep in a task, then respawn.
- **Never re-post an in-flight `run.start` after a run-engine crash.** The
  renderer sees `engine:status` and must mark the run failed/interrupted; this
  is an explicit invariant.
- Memory role may restart under the same fence; renderer reconnects when
  `engine:ready` arrives.
- Track process group / grace: on shell quit send `POST /v1/shutdown` with
  the token, wait up to 5 s for exit; then SIGTERM the engine (on Unix kill
  process group), wait 2 s, SIGKILL. Engine itself kills harness groups; the
  `--no-orphans` runtime flag is a last-resort guarantee that children die
  with the engine.

### 5.5 Shell command surface (Rust)

Register a single `tauri::generate_handler![...]` with exactly:

```
engine_info
engine_status(role) -> "ready" | "starting" | "fenced" | "exited"
pick_directory(title) -> Option<String>
pick_file(title, extensions) -> Option<String>
prefs_load() -> serde_json::Value
prefs_save(value) -> ()           // validated v2 schema; debounced writer
prefs_flush() -> bool
appearance_sync() -> bool
set_window_background(hex) -> ()  // allowlisted hex
window_action(action) -> ()
open_external(url) -> ()          // https/http/mailto only
show_item_in_folder(path) -> ()
updater_check() -> UpdateStatus
updater_download() -> ()
updater_install() -> ()
```

Emit shell→renderer events only: `shell:appearance { dark }`,
`engine:ready { role, port, token, protocol, pid }`,
`engine:status { role, state, ... }`, `shell:opened-with { path }`,
`updater:status`.

The renderer bridge wraps all of this in `window.ultra` (same surface shape as
the old preload API, with `state` routed to `prefs_*` and engine domains routed
over the protocol — see `06-renderer-port.md`).

## 6. Prefs (`ultra-state.json` v2)

- Location: `app.path().app_config_dir()` (e.g.
  `~/Library/Application Support/com.ultraralph.app/` on macOS,
  `~/.config/com.ultraralph.app/` on Linux, `%APPDATA%` on Windows).
- Schema unchanged from current `docs/implementation/00-architecture.md`:
  `version: 2`, `recentProjects: ≤8 absolute dirs`, `open?: { projectPath,
  graphFile }`, `memory?: { embed: ProviderPref, llm: ProviderPref }`,
  `runs?: Record<absGraphPath, RunSummary[≤20]>`; theme stays in renderer
  `localStorage` key `ultra.theme`.
- Writes: renderer → `prefs_save` (debounced 200 ms trailing in renderer);
  shell coalesces 250 ms trailing writer; temp file in same dir → `sync_all`
  → rename; refuse invalid JSON/shape on load (start empty).
- Quit: `RunEvent::ExitRequested` / window close handler calls `prefs_flush`
  synchronously (spawn blocking or lock) before exit; also flush on engine
  shutdown.
- `prefs_flush` returns boolean; renderer may call on `beforeunload`/quit
  action.

## 7. macOS App Nap, background execution, power

Two separate problems:

**(a) WKWebView JS suspension in background** — Tauri window config
`backgroundThrottling: "disabled"` (verify behavior on target macOS; WebKit
maps to inactive scheduling policy `.none` on macOS 14+ / `WKPreferences`
inactive scheduling policy). Add to the capability/dev tests a background
output assertion: unfocus/minimize window, run fake harness emitting ticks,
assert renderer receives PTY chunks within ~1 s (not ~60 s).

**(b) App Nap / idle sleep of the whole process** — Rust guard using
`NSProcessInfo`:

```rust
#[cfg(target_os = "macos")]
mod activity {
    use objc2_foundation::{NSProcessInfo, NSActivityOptions, NSString};
    pub struct ActivityGuard(/* retainer for returned activity object */);

    pub fn begin(reason: &str) -> ActivityGuard {
        let info = NSProcessInfo::processInfo();
        let opts = NSActivityOptions::UserInitiated
            | NSActivityOptions::IdleSystemSleepDisabled;
        let token = info.beginActivityWithOptions_reason(opts, &NSString::from_str(reason));
        // store token (ProtocolObject<dyn NSObjectProtocol>) in ActivityGuard; endActivity on Drop
        ActivityGuard(/* token */)
    }
}
```

Hold the guard while the app runs (or while any engine child is alive / active
PTY count > 0; simplest and safest for a cockpit: hold app lifetime, mirroring
Electron's `powerSaveBlocker` being driven by PTY activity — refine later using
`engine.status` active-session count). On Windows use
`SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)` behind a small
winapi/windows-sys module if background runs must keep the machine awake;
Linux can rely on the engine process being alive (or add a logind inhibitor
later).

Also: `app.command_line`/single-instance handler forwards a second launch
(e.g. opening a project path) as `shell:opened-with` instead of spawning a
second window.

## 8. Native feature mapping (Electron main → Tauri shell)

| Current Electron main feature | Rewrite shell implementation |
|---|---|
| `BrowserWindow` + preload | Tauri webview window + `window.ultra` renderer bridge; no preload script |
| `nativeTheme` + appearance sync | `appearance_sync` command reading OS theme in Rust + `shell:appearance` event; macOS `NSApp.effectiveAppearance`/Tauri window theme API |
| `setWindowBackground(hex)` | validated hex → `window.set_background_color(...)` / macOS `NSWindow.backgroundColor` if needed for paint flash |
| `dialog.showOpenDialog` | `tauri-plugin-dialog` **called from Rust command**, result returned to webview |
| project catalog / recent projects | `project-catalog` logic split: recent dirs in shell prefs; validation/project file access in engine |
| `ipcMain.handle` for domain IPC | removed — replaced by engine protocol over loopback WS/HTTP |
| `ultra:*` events (`webContents.send`) | WS notifications from engine (domain) + Tauri events (shell lifecycle only) |
| `powerSaveBlocker`/`backgroundThrottling` | §7 above |
| `electron-updater` | `tauri-plugin-updater` with signed manifest + pubkey; renderer gets status via shell commands/events |
| `electron-builder` DMG/zip | `tauri build` → `.app`/`.dmg` (macOS), NSIS (Windows), deb/AppImage (Linux) |
| single instance | `tauri-plugin-single-instance` (or own lock/socket) → focus + `shell:opened-with` |
| app menu/shortcuts | Rust `menu.rs` (Tauri menu API) + `global-shortcut` plugin only if truly global hotkeys are added |
| tray | Tauri tray API (optional, not in v1 unless product asks) |
| sandboxed preload API | Rust command allowlist (capabilities) + typed bridge |
| `app.getPath('userData')` | `app.path().app_config_dir()` / `app_data_dir()` / `app_log_dir()` |
| `process.env` flags (test/live/mock) | **Do not expose env flags to webview by default.** `config.flags` comes from engine handshake/`config` methods; test flags read only in unpackaged debug builds (e.g. `#[cfg(debug_assertions)]` + explicit env), mirroring current “never put packaged app in scripted playback” rule |

## 9. Packaging, signing, updates, CI

- **Build order per platform:** `bun install` → `bun build` renderer →
  `scripts/build-engine-sidecar.ts` (compiles `ultra-engine` for host triple)
  → `tauri build --target <triple>`.
- **Targets:** macOS arm64 (`aarch64-apple-darwin`) first; add macOS x64,
  Windows x64, Linux x64/arm64 when CI runners exist. `bun compile` host-only
  means each target is built on that OS (or use JIT/bytecode `bun build
  --compile --target=` only if cross-compilation cannot wait).
- **macOS signing/notarization:** sign the app bundle with Developer ID +
  hardened runtime; **also sign the embedded `ultra-engine` sidecar** (nested
  executable) inside `Contents/MacOS/` before notarization. Tauri docs/CLI
  handle app signing; add an explicit `codesign --force --options runtime`
  verification step in the release script for the sidecar and check
  `codesign --verify --deep --strict`. Env vars: `APPLE_CERTIFICATE`,
  `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`,
  `APPLE_PASSWORD`, `APPLE_TEAM_ID` (Tauri convention; pin exact names when
  implementing).
- **Windows:** optional Authenticode signing for app and sidecar.
- **Updater:** `tauri-plugin-updater`; sign update artifacts with
  `TAURI_SIGNING_PRIVATE_KEY` / password; publish static JSON manifest +
  bundles to the update endpoint. Feed override for tests:
  `ULTRA_UPDATE_FEED`-equivalent becomes a build/runtime env read by the
  **shell**, not the webview. Verify signature + version; surface
  `update-available`, `download-progress`, `update-downloaded`,
  `update-error` states to renderer for the existing title-bar chip.
- **CI matrix:** macOS arm64 (existing). Add Linux x64 for WebDriver smoke.
  Windows later. Keep caching for Bun and Cargo.
- **Size check:** shell (~10 MB) + engine sidecar (~40–70 MB with `--trim` and
  assets) + renderer assets. Track in release gate; expect much smaller than
  Electron (Electron runtime + app).

## 10. Shell testing strategy

| Layer | Tool | What |
|---|---|---|
| Unit (Rust) | `cargo test` | handshake parser, fence timing math, prefs schema/serialization/atomic write, command argument validation, PATH merge, backoff |
| Supervisor integration | `cargo test` with a fake sidecar script/binary | ready timeout, malformed handshake, exit code → fence, 3 crashes/30 s stops restart, graceful shutdown |
| Mock runtime | Tauri `test` feature / `tauri::test` | command handlers return expected payloads without a window |
| Linux desktop smoke | `tauri-driver` + WebdriverIO/`webdriverio` | launch packaged/dev app under Xvfb, assert window title, `engine_info` works, open a fixture graph, quit flush |
| macOS limitation | **`tauri-driver` has no macOS support.** | Compensate with: (1) full renderer E2E in Chromium/Playwright against Vite + engine (covers 90% of UI behavior); (2) renderer smoke in WKWebView via manual/recorded script or a debug-only self-test bridge; (3) packaged macOS launch script asserting engine handshake + a fake run + clean quit from logs; (4) `cargo test` for native logic. Explicitly accept this coverage gap vs Electron's `_electron.launch`. |
| Packaged smoke | Playwright browser? No — launch script | spawn `.app` binary with `ULTRA_TEST=1` debug build or CLI harness commands, parse engine log markers, assert exit code |
| Visual baselines | Playwright (Chromium) + optional WKWebView screenshot check via Tauri debug command | Keep existing `frames.spec.ts` baselines under Chromium first; treat WebKit-specific rendering as verified in a separate manual/automation lane |

Update `scripts/check-node.mjs`: the rewrite's tests run under Bun except
Playwright (Node) and Cargo. Keep a check that Playwright uses real Node if
Bun's Playwright support stays unsupported.
