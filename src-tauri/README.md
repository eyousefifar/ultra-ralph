# Ultra Ralph — Tauri 2 shell (`src-tauri`)

The tiny Rust/Tauri 2 desktop shell from `docs/rewrite/04-tauri-shell.md`. It
owns the main window, native dialogs/theme/window controls, single-instance
handoff, updater wiring, `ultra-state.json` v2 prefs, macOS App Nap activity,
and supervision of the two `ultra-engine` sidecar processes (`--role run`,
`--role memory`). It does not proxy engine traffic or understand domain state.

## Layout

```
src-tauri/
├── Cargo.toml / Cargo.lock / build.rs
├── tauri.conf.json                 # base config (window, CSP, externalBin, icons, updater)
├── tauri.macos.conf.json           # macOS-only bundle targets app/dmg + min system version
├── Info.plist                      # merged by Tauri: NSAllowsLocalNetworking
├── entitlements.plist              # hardened-runtime JIT entitlements (Bun/JSC)
├── capabilities/default.json       # core:default + minimal window permissions only
├── icons/                          # 32x32, 128x128, 128x128@2x, icon.icns, icon.ico, icon.png
├── binaries/                       # gitignored: scripts/build-engine-sidecar.ts output
└── src/
    ├── main.rs                     # entry point
    ├── lib.rs                      # builder wiring, plugins, setup, RunEvent loop
    ├── flags.rs                    # shell_flags (packaged = false/null, debug env rules)
    ├── dirs.rs                     # app config/data/log dirs + debug ULTRA_USER_DATA override
    ├── events.rs                   # event payloads + EventSink / TauriEventSink
    ├── prefs.rs                    # v2 schema, v1 launch rule, atomic write, coalescing store
    ├── appearance.rs               # theme read + shell:appearance push
    ├── power.rs                    # macOS NSProcessInfo activity guard (no-op elsewhere)
    ├── validate.rs                 # allowlists (hex, URL scheme, actions, extensions, paths)
    ├── state.rs                    # AppState (prefs, supervisor, updater runtime, latches)
    ├── lifecycle.rs                # close/quit handshake, prefs flush, engine shutdown
    ├── supervisor/
    │   ├── mod.rs                  # EngineSupervisor, roles, handshake parse, restart/shutdown
    │   ├── fence.rs                # crash fence (3 restarts / 30 s, capped backoff)
    │   ├── process.rs              # spawn, handshake timeout, log pipes, HTTP shutdown, signals
    │   └── paths.rs                # sidecar resolution, login-shell PATH, rotating log files
    └── commands/
        ├── engine.rs               # engine_info, engine_status
        ├── dialogs.rs              # pick_directory, pick_file, pick_save_path
        ├── prefs.rs                # prefs_load, prefs_save, prefs_flush, open_recent_project
        ├── shell.rs                # shell_flags, appearance_sync, set_window_background,
        │                           # window_action, open_external, show_item_in_folder
        └── updater.rs              # updater_check, updater_download, updater_install
```

## Commands

```sh
# 1. Compile the engine sidecar for the host target triple (writes
#    src-tauri/binaries/ultra-engine-<triple>[.exe]; prints path + size).
bun run scripts/build-engine-sidecar.ts

# 2. Rust unit + supervisor integration tests (no window/display needed).
cd src-tauri && cargo test

# Optional: real-sidecar smoke test (spawns the compiled engine for both roles,
# checks the handshake, then shuts it down over POST /v1/shutdown).
cd src-tauri && ULTRA_TEST_REAL_ENGINE=1 cargo test real_engine_sidecar -- --nocapture

# Type/release check
cd src-tauri && cargo check
cd src-tauri && cargo check --release

# Dev / packaged app (Tauri CLI is not vendored here; use bunx)
bunx tauri dev
bunx tauri build          # build sidecar first; release build fails if it is missing
```

On Linux this needs `webkit2gtk-4.1`, `gtk+-3.0`, and a C compiler; this machine
has webkit2gtk 4.1 and GTK 3.24.41. `cargo test` links and runs headlessly.

### Verified results on this machine (Linux x86_64, rustc/cargo 1.100.1, Bun 1.5.0)

- `cargo test`: **49 passed, 0 failed**, no warnings (first cold build ~51 s,
  incremental rebuild ~1.8 s). The `real_engine_sidecar_smoke_when_requested`
  test is a no-op unless `ULTRA_TEST_REAL_ENGINE=1`; with the env set it spawns
  the compiled sidecar for both roles, validates the handshake, and shuts down
  over HTTP (passes).
- `cargo check --release`: passes, no warnings (~37 s cold, ~1.2 s incremental).
- `bun run scripts/build-engine-sidecar.ts`: built
  `src-tauri/binaries/ultra-engine-x86_64-unknown-linux-gnu`
  (89,497,040 bytes / 85.4 MiB on disk; Bun reports 70.4 MB trimmed), executable
  permissions set. `--help` works.
- Direct sidecar smoke: engine prints the expected `ULTRA_ENGINE_READY` line;
  `POST /v1/shutdown` with `Authorization: Bearer <token>` returns `200
  {"ok":true}` and the process exits.

## Crate versions

Pinned to cached/current stable Tauri 2 crates (fetched from crates.io sparse
index):

- `tauri = 2.12.5`, `tauri-build = 2.7.4`
- `tauri-plugin-dialog = 2.7.2` (latest 2.9.0 requires tauri 2.13; 2.7.2 uses
  cached `rfd 0.16`)
- `tauri-plugin-opener = 2.7.2`
- `tauri-plugin-updater = 2.14.1` (real plugin, not a stub)
- `tauri-plugin-single-instance = 2.5.5` (real plugin; Linux uses D-Bus session
  bus, and falls back to normal launch when no session bus is available)
- `serde`, `serde_json`, `url`, `libc` (unix)
- macOS only: `objc2 = 0.5.3`, `objc2-foundation = 0.2.2` with features
  `NSProcessInfo`, `NSString`, `NSObject`

`macos-private-api` is not enabled and windows are not transparent.

## Build script / sidecar decisions

- `scripts/build-engine-sidecar.ts` resolves the host triple from `rustc -vV`
  (or `ULTRA_TARGET_TRIPLE`), then runs from the repo root:
  `bun build engine/src/main.ts --compile --trim --asset fixtures --asset engine/migrations --outfile src-tauri/binaries/ultra-engine-<triple>[.exe]`.
  Missing asset directories are skipped with a warning; `engine/migrations`
  already exists in-tree. Output is chmod 755 on Unix.
- `build.rs` emits `ULTRA_TARGET_TRIPLE` for runtime fallback lookup. When the
  sidecar file is missing in a **debug** build (`cargo check` / `cargo test` in
  a fresh checkout), it passes a `TAURI_CONFIG` JSON merge patch that clears
  `bundle.externalBin` so tauri-build does not abort on `ResourcePathNotFound`.
  No fake binary is created. A **release** build without the sidecar panics with
  instructions to run the sidecar script, so a packaged app can never silently
  ship without its engine. Note: `tauri build --debug` would hit the debug
  fallback; build the sidecar first in all real Tauri flows.
- Tauri's `externalBin` convention (verified in `tauri-build 2.7.4`):
  `binaries/ultra-engine-<triple>[.exe]` is copied next to the app binary with
  the triple suffix stripped (`ultra-engine[.exe]`). Runtime resolution
  (`supervisor/paths.rs`) checks:
  1. `ULTRA_ENGINE_BIN` override (debug builds only from `lib.rs`; direct config
     override in tests),
  2. `<exe dir>/ultra-engine[.exe]` and `<exe dir>/ultra-engine-<triple>[.exe]`,
  3. macOS `../MacOS/ultra-engine`, `../Resources/ultra-engine`,
  4. dev-tree `binaries/` / `src-tauri/binaries/` under exe ancestors and cwd.

## Supervisor decisions

- **Spawn**: direct argv, no shell:
  `ultra-engine --role <role> --protocol 1 --data-dir <app_data_dir>`.
  `stdin` null, stdout/stderr piped, Unix `process_group(0)` so the engine
  leads its own process group. Environment is inherited (harness/provider env
  must survive) with `PATH` replaced by a one-time merged PATH: login shell
  (`/bin/zsh` on macOS, `$SHELL` or `/bin/sh` elsewhere, `-ilc 'printf %s
  "$PATH"'`, 1.5 s timeout) + inherited PATH + common bins. Login-shell
  discovery is skipped when `ULTRA_TEST=1`.
- **Handshake**: reads stdout lines until the first `ULTRA_ENGINE_READY ` line,
  within 5 s (configurable for tests). JSON is parsed with serde
  (`deny_unknown_fields`) and validated: known role matching the requested role,
  `protocol == 1`, `port` in 1..=65535, token length 32..=256 with no whitespace,
  `pid >= 1`. A malformed line, early exit, or timeout kills the child group and
  counts as a crash. The ready line is **never** logged; the token is stored only
  in memory, redacted from all later stdout/stderr log lines, and redacted from
  `Debug` output.
- **Logs**: `<app_log_dir>/engine-<role>.log` (under `ULTRA_USER_DATA` in
  debug test mode), simple rotation at 5 MiB to `engine-<role>.log.1`. stderr is
  drained from spawn; post-handshake stdout lines are logged too.
- **Crash fence**: per-role timestamps in a 30 s window. Mirrors
  `run-host-lifecycle.ts`: up to 3 restarts per 30 s with backoff 0 / 250 / 500
  ms (formula caps at 2 s: 1000, 2000, 2000…); the 4th crash in the window emits
  `engine:status {state:"fenced"}` and stops restarting. Startup failures
  (missing binary, spawn error, handshake timeout/invalid) count as crashes and
  follow the same fence/backoff. `engine:status` events: `starting`, `exited`
  (with `code` when known), `fenced`. `engine:ready` carries
  `{role,port,token,protocol,pid}`. The shell holds no run state, so an
  in-flight run is never re-posted after a crash.
- **Shutdown**: sends minimal HTTP/1.1 `POST /v1/shutdown` with
  `Authorization: Bearer <token>` over a loopback `TcpStream` (no HTTP client
  dependency; 400 ms connect/read timeouts), waits up to 5 s for exit, then
  SIGTERM to the process group, waits up to 2 s, then SIGKILL to the group,
  waits up to 1 s. Windows uses `Child::kill` (no graceful process-group
  signal). In-flight handshake waits are cancelled by the shutdown flag so no
  child is orphaned during quit. `shutdown_all` is idempotent.
- **Real engine smoke**: verified against the compiled sidecar (both roles
  ready, HTTP shutdown exits cleanly).

## Commands and events (exact surface)

Tauri command argument names use Tauri 2's default camelCase mapping
(`default_path` ↔ `defaultPath`). All plugin commands are unexposed in
capabilities; only these custom commands are callable.

| Command | Args | Returns |
|---|---|---|
| `engine_info` | `{role}` | `{port,token,protocol,pid}` or `null` |
| `engine_status` | `{role}` | `"starting" \| "ready" \| "exited" \| "fenced"` |
| `shell_flags` | — | `{test,mock,mockScript,live}` |
| `appearance_sync` | — | `boolean` (dark) |
| `set_window_background` | `{hex}` | `void` / error string; only `#f5f5f7`, `#0d1220` (case-insensitive) |
| `pick_directory` | `{title}` | `string \| null`; also remembers the chosen dir in recent prefs (legacy project-select behavior) |
| `pick_file` | `{title, extensions?}` | `string \| null`; extensions normalized to `[A-Za-z0-9]{1,16}`, max 32 |
| `pick_save_path` | `{title, defaultPath?}` | `string \| null`; `defaultPath` must be absolute |
| `open_recent_project` | `{dir}` | `string \| null`; requires membership in `recentProjects` and a plain (non-symlink) directory; moves to front and writes atomically |
| `prefs_load` | — | v2 state or `null` |
| `prefs_save` | `{value}` | `null` on accept; rejects with error string on invalid v2 (bridge emits `persistence-error`) |
| `prefs_flush` | — | `boolean` (latest snapshot durable) |
| `updater_check` | — | status payload `{kind,version?,message?,percent?}`; emits `updater:status` |
| `updater_download` | — | `null` or error string; emits progress/downloaded/error statuses |
| `updater_install` | — | `null` or error string; installs, flushes prefs, stops engines, relaunches |
| `open_external` | `{url}` | `void` / error; only `http:`, `https:`, `mailto:` |
| `show_item_in_folder` | `{path}` | `void` / error; existing regular file only |
| `window_action` | `{action}` | `void` / error; `minimize`, `maximize`, `unmaximize`, `toggle-maximize`/`toggle_maximize`/`toggleMaximize`/`toggle`, `close`, `start-dragging`/`start_dragging`/`startDragging` |

Events emitted (shell → renderer only):

- `shell:appearance` `{dark: boolean}` — on `WindowEvent::ThemeChanged`.
- `engine:ready` `{role,port,token,protocol,pid}`
- `engine:status` `{role,state,code?}` (`starting` / `exited` / `fenced`)
- `shell:opened-with` `{path}` — second-instance path arg (window focused), and
  initial launch path on first page load (best effort: the renderer listener may
  not be registered yet; the second-instance path is the reliable handoff).
- `updater:status` `{kind,version?,message?,percent?}` — kinds `checking`,
  `update-available`, `up-to-date`, `download-progress`, `update-downloaded`,
  `update-error`, `installing`, `update-installed`.
- `shell:closing` `{}` — first close/quit handshake.

## Prefs (`ultra-state.json` v2)

- Location: `app_config_dir()/ultra-state.json`; engine data uses
  `app_data_dir()`, logs `app_log_dir()`. In unpackaged debug builds with
  `ULTRA_TEST=1`, `ULTRA_USER_DATA` redirects all three to that directory.
- Strict v2 validation mirrors TypeBox `PersistedState`: version 2,
  `recentProjects` ≤ 8 strings (1..=4096 chars), optional `open {projectPath,
  graphFile}`, optional `memory {embed, llm}` provider prefs, optional `runs`
  record keyed by path with ≤ 20 `RunSummary` rows (full summary/agent
  validation, id patterns, enums). Unknown fields are rejected.
- `prefs_save` rejects invalid payloads before touching memory; accepted
  snapshots are coalesced by a trailing 250 ms writer thread. `prefs_flush`
  writes the latest snapshot synchronously under the same write lock (no stale
  snapshot can overwrite a newer one). Writes use `ultra-state.json.tmp` in the
  same directory, `write_all` + `sync_all` + rename (Unix directory fsync
  best-effort; Windows removes an existing target before rename). Disk write
  failures are logged (never containing tokens) and surfaced as `prefs_flush`
  `false`; there is no separate shell event for write failures.
- Load: valid v2 returned as-is; valid v1 goes through the single-graph launch
  rule (unique top-level safe `*.graph` in `projectPath` becomes `open`,
  symlink-refusing listing, non-recursive, sorted, cap 200) without writing;
  anything else loads as `null` (starts empty).
- `pick_directory` and `open_recent_project` commit synchronously and update the
  in-memory current snapshot so the coalescing writer cannot overwrite them.

## Updater decisions

- Real `tauri-plugin-updater` is registered and called from Rust via
  `UpdaterExt`; the webview gets no updater plugin permissions.
- `plugins.updater.pubkey` is a **syntactically valid placeholder minisign
  public key** (base64 of a minisign public key text) because the plugin's
  config requires a non-empty pubkey at startup. It is only decoded/verified
  during signature verification, never at startup. Replace it with the output
  of `bunx tauri signer generate` (and publish the matching signed manifest) in
  the release pipeline. Endpoints point at
  `https://updates.ultraralph.dev/{{target}}/{{arch}}/{{current_version}}`.
- `ULTRA_UPDATE_FEED` overrides endpoints only in `debug_assertions` builds for
  lifecycle verification; packaged builds always use the signed feed.
- `updater_check` emits `checking` then `update-available` / `up-to-date` /
  `update-error` and never panics (network/feed errors become status + error).
  `updater_download` verifies via the plugin and keeps bytes in memory.
  `updater_install` installs, emits `update-installed`, flushes prefs, shuts
  down engines, sets `cleanup_done`, and calls `request_restart()`.
- Not tested end-to-end here (no signed manifest/feed); the plugin compiles and
  initializes with the placeholder key.

## Window / CSP / capabilities

- Window `main`: 1440×900, min 1080×680 (rewrite doc sketch; legacy Electron
  used 1200×760), title `Ultra Ralph`, `titleBarStyle: "Overlay"`,
  `hiddenTitle: true`, `trafficLightPosition {x:16,y:18}` (applied by Tauri
  only on macOS), `backgroundColor: "#f5f5f7"`, `dragDropEnabled: false`,
  `backgroundThrottling: "disabled"`.
- `backgroundThrottling` verified against installed `tauri-utils 2.10.4`
  (`WindowConfig::background_throttling: Option<BackgroundThrottlingPolicy>`,
  serde camelCase + `background-throttling` alias, values `disabled` /
  `throttle` / `suspend`). Tauri's runtime documents it as supported on macOS
  14+ and iOS 17+; unsupported on Linux/Windows (kept in config as required for
  macOS; the Rust App Nap guard covers the shell process).
- CSP: production CSP from the rewrite doc, **plus** `ipc: http://ipc.localhost`
  in `connect-src` (Tauri 2 invoke transport; without it Tauri IPC is blocked).
  `devCsp` additionally allows `http://localhost:5173` / `ws://localhost:5173`
  and inline script/style for Vite HMR/React refresh. No remote script origins.
  **Integration note:** `renderer/index.html` currently carries its own static
  CSP `<meta>` tag whose `connect-src` lacks `ipc: http://ipc.localhost`.
  Tauri *appends* its configured CSP meta rather than replacing an existing
  one, and multiple CSP policies intersect — that renderer meta must add
  `ipc: http://ipc.localhost` or be removed (Tauri config CSP is authoritative)
  before the bridge's `invoke` calls will work in a packaged build. That file is
  outside this crate's ownership and was not modified.
- Capabilities: `core:default` plus `core:window:allow-start-dragging`,
  `minimize`, `toggle-maximize`, `maximize`, `unmaximize`, `close`,
  `is-maximized`, `set-title`. No `dialog:*`, `fs:*`, `http:*`, `shell:*`, or
  updater permissions are exposed to the webview. Custom commands are
  registered via `generate_handler!`.
- Bundle: `active: true`, `externalBin: ["binaries/ultra-engine"]`, icons
  `32x32.png`, `128x128.png`, `128x128@2x.png`, `icon.icns`, `icon.ico`,
  `icon.png`. `tauri.macos.conf.json` sets macOS targets `["app", "dmg"]`,
  `minimumSystemVersion: "12.0"`, `signingIdentity: null`, entitlements
  `entitlements.plist`. `Info.plist` adds `NSAllowsLocalNetworking` (no
  arbitrary loads). Linux/Windows keep platform-default bundle targets.
- Icons: `app/build/icon.png` is a 1024×1024 PNG whose IHDR declares RGB but
  whose scanlines are RGBA, so standard decoders (PIL) reject it. Its scanlines
  were decoded manually and re-encoded as valid RGBA PNGs at 32, 128, 256
  (`128x128@2x`), 512, 1024 (`icon.png`), a multi-size `icon.ico`, and a PNG-
  chunk `icon.icns`.

## Flags and test overrides

- `shell_flags` returns all `false` / `null` in packaged builds
  (`cfg!(debug_assertions) == false`) regardless of env. In unpackaged debug
  builds: `test = ULTRA_TEST=1`; `mock = test && ULTRA_MOCK=1`;
  `mockScript = test ? ULTRA_MOCK_SCRIPT : null`; `live = ULTRA_LIVE=1`.
- `ULTRA_USER_DATA` and `ULTRA_ENGINE_BIN` are honored only in debug builds
  (`ULTRA_USER_DATA` additionally requires `ULTRA_TEST=1`).
- `ULTRA_TEST=1` also skips login-shell PATH discovery so tests stay fast and
  hermetic.

## Lifecycle / App Nap

- `CloseRequested` (main window): first event sets `closing_started`, calls
  `prevent_close()`, emits `shell:closing`, spawns one cleanup thread (guarded
  by `cleanup_started`): waits 250 ms for renderer `prefs_save`, flushes prefs,
  shuts down both engines with timeouts, marks `cleanup_done`, calls
  `app.exit(0)`. Later close requests are not prevented; `ExitRequested`
  prevents exit until `cleanup_done` so there is no infinite prevent loop.
- `ExitRequested` (Cmd-Q/menu/OS): same cleanup, exit prevented once; after
  cleanup, `app.exit(0)` triggers `ExitRequested` again and is allowed through.
- `RunEvent::Exit`: last-chance flush + engine shutdown if cleanup has not run.
- macOS App Nap: `power.rs` starts an `NSProcessInfo` activity with
  `NSActivityUserInitiated | NSActivityIdleSystemSleepDisabled` (reason string
  visible in `pmset -g assertions`), stored in `AppState` for the app lifetime,
  ended on `Drop`. Non-macOS is a no-op guard. The macOS branch was verified
  against the `objc2-foundation 0.2.2` source (method/bitflag names) but is not
  compiled on this Linux host (`cargo check --target aarch64-apple-darwin` stops
  earlier in `objc2-exception-helper`'s Objective-C compiler step because no
  macOS SDK/compiler is installed).

## Not implemented here / open items

- **Harness window**: no second Tauri window/capability in the shell. Per
  `07-migration-plan.md` open decision, v1 keeps generative UI in the main
  renderer overlay/iframe; the engine's UI broker owns it. A second window
  would need its own capability entry later.
- **App menu/tray/global shortcuts**: not added in this wave (no `menu.rs`);
  Tauri's default app menu behavior applies.
- **Native GUI smoke**: no display/Xvfb in this environment, so the app window
  itself was not launched here; `tauri-driver` smoke on Linux remains for CI.
  macOS packaging/signing/notarization and Windows build were not run.
- **Updater feed**: placeholder pubkey + endpoint template only; replace before
  release and exercise signed-manifest check/download/install in CI.
- **Windows shutdown**: falls back to `Child::kill` instead of graceful
  process-group SIGTERM/SIGKILL escalation.
