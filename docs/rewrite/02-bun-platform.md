# 02 — Bun platform: feature inventory and Ultra Ralph leverage

> Snapshot 2026-12-21. Sources: `bun.com` homepage, Bun 1.5 blog
> (2026-12-18), Bun 1.4 blog, 1.3.x–1.4.5 release notes, Bun docs.
> "Since" tags are the first version that shipped the feature.

## 1. One binary, eight tools

Bun 1.5 ships: **runtime, AOT compiler, package manager, test runner,
bundler/dev server, type checker, linter, formatter** in one binary.

| Tool | Replaces | Ultra Ralph use |
|---|---|---|
| `bun run` | node, tsx, nodemon | run engine, scripts, CLIs |
| `bun compile` / `bun build --compile` | pkg, nexe, Electron utility-process bundling | ship `ultra-engine` as a standalone binary; embed fixtures/migrations/UI assets |
| `bun install` | npm/yarn/pnpm | workspace dependency management in the rewrite; `bun.lock` text lockfile |
| `bun test` | Vitest/Jest | unit/contract/renderer-DOM tests (jsdom/happy-dom); e2e stays Playwright |
| `bun build` | esbuild/Vite (for many targets) | engine bundle + optionally renderer build; keep Vite initially for React HMR |
| `bun check` | `tsc` | `typecheck` in CI and ratchets; `--check` gating for run/test/build |
| `bun lint` | ESLint/oxlint | replace lint script/config |
| `bun fmt` | Prettier | replace format script/config |

## 2. Complete feature inventory

### 2.1 Runtime & execution

| Feature | Notes / version | Ultra Ralph use |
|---|---|---|
| JavaScriptCore engine | fast startup, low memory; TS/TSX/JSX first-class, tsconfig paths/enums/namespaces | engine code stays TS |
| Node.js compatibility | targets Node 26.x (1.4/1.5); http/http2/net/tls/crypto/fs/child_process/worker_threads/zlib/dgram/readline/tty/os/path/url/events/streams | most current main/run-host code ports with fewer changes |
| Web standard APIs | fetch, Response, Request, streams, WebSocket, crypto, URL, EventTarget, TextEncoder, structuredClone | protocol client, checks |
| `Bun.spawn()` | child process + IPC + timeout + `terminal` option | harness process control; spawn engine roles from scripts/tests |
| `Bun.Terminal` (1.3.5, improved 1.4) | native PTY: `Bun.spawn(argv, { terminal: { cols, rows, data(term, data) {} } })`; terminal resize/input on macOS, Linux, Windows (ConPTY) | **replace `@lydell/node-pty`** behind the existing PTY registry adapter — gated by parity spike |
| `Bun.$` | cross-platform bash-like shell with JS interpolation | workflow setup scripts, engine maintenance, CI scripts |
| `--no-orphans` | process exits and SIGKILLs descendants when parent dies | shell/engine lifecycle hygiene; prevents leaked harnesses |
| `--watch`, `--hot` | hot reload, DB connection reuse | dev iteration |
| `--smol` | memory-constrained mode | CI/low-memory scenarios |
| `--env-file`, `env = false` | explicit env loading; compiled binaries ignore `.env` by default | pass config explicitly to engine |
| `process.execve()` | exec process image | CLI/headless re-exec |
| Workers / `Worker` threads / MessageChannel | worker preload, eval support | background jobs (e.g., provider probes, embedding batch) |
| `Bun.ModuleGraph` (experimental 1.4.3) | multiple isolated module graphs in one process; **not a security sandbox** | tests/islands only; do **not** use for memory crash isolation |
| Native REPL | new native REPL (1.3.10) | developer tooling |
| FFI (`bun:ffi`) | `dlopen` C/Rust/Zig; 3× faster in 1.4; `--no-ffi-cc` | avoid unless a native lib is truly needed (Bun built-ins should cover) |
| C-in-JS | compile/run C from JS (1.1.28) | not needed |
| Security flags | `--disallow-code-generation-from-strings[=strict]`; `Bun.secrets` (OS keychain); `Bun.password` argon2/bcrypt; `Bun.CSRF` | harden engine CLI; secrets/keychain access |
| Profiling | `--cpu-prof`, `--heap-prof`, `-md` Markdown variants, `node:inspector`, OpenTelemetry, dd-trace, async stack traces | engine diagnostics; consider Markdown profiles for LLM-assisted debugging |
| `process.on("memoryPressure")` | memory signal | cache eviction if needed |
| CI detection / `bun pm` tooling | package manager commands (see §2.4) | build pipeline |

### 2.2 AOT compiler and executables

| Feature | Notes / version | Ultra Ralph use |
|---|---|---|
| `bun compile <entry>` (1.5) | AOT compile whole TS/JS language incl. npm, CommonJS, proxies, `any`; types drive optimization (`import type { int32 } from "bun"`; 4-byte ints in compiled code, build fails if unprovable); build fails on type errors | **primary engine binary build** |
| `bun build --compile` / `--compile --aot` | single-file executable; cross-compile targets (`bun-linux-x64`, `bun-windows-x64`, …) | long form; check cross-compile vs AOT host-only distinction in spike |
| `--trim` | removes unused Bun/Node APIs from executable; `--explain=trim`; trimmed binaries ignore `bunfig.toml` unless `--compile-autoload-bunfig` | minimize engine binary; verify runtime APIs kept |
| `--no-compile-runtime` | writes only program code (hello world 0.6 MB); run with `bun --aot-program-file`; same Bun version required | optional shared-runtime layout (probably not for shipping; helps RAM in dev) |
| `--asset <path>` | embed files/dirs into executable under `/$bunfs` (fs `existsSync`, `statSync`, `readdirSync` work on embedded dirs) | embed `fixtures/`, SQL migrations, prompt/template assets |
| `--sourcemap=external`, `--obfuscate`, `--aot-order` | keep sources out; rename symbols; optimize cold start order | release hardening |
| `bun test --aot`, `bun check --aot`, `bun run --aot`, `bun compile <package>` | test compiled behavior, check before build, run package CLIs | compiled-parity CI for engine tests |
| AOT constraints (documented) | host-platform build only; type errors fail; no `eval`/`new Function` in strict builds unless allowed; dynamic `import()` only loads built code unless `--aot-allow-code-from-disk`; `fs`/`Bun.file` reads are not embedded unless `--asset`; macros/breakpoints absent; some packages incompatible (e.g., OpenTelemetry auto-instrumentation); `--no-aot` compares JIT | **CI matrix per platform**; avoid dynamic plugin loading; embed all runtime files; no OTel auto-instrumentation in compiled engine |
| `--compile --target=browser` (1.3.10) | single HTML file with all scripts/CSS/assets inlined | optional single-file docs/demo/artifact exports |

### 2.3 Tooling: check / lint / fmt / test

| Tool | Features | Version | Ultra Ralph use |
|---|---|---|---|
| `bun check` | TypeScript checker (typescript-go port), TS 7.1 features + content mappers, incremental `-i`, `--no-follow-imports`, `--no-script`, multi-core; up to 3.7× faster than `tsc` 7.1, lower memory; no LSP | 1.4.3, improved 1.5 | replace `tsc --noEmit` for `typecheck:node/web`; keep editor TS language server |
| `bun lint` | 1,048 rules; ESLint/oxlint config compatible (`eslint.config.*`, `.eslintrc.*`, `.oxlintrc.json`, `oxlint.config.ts`); 62 type-aware rules via built-in checker (`--type-aware`, `--type-check`); `--fix`, `--staged`, `--changed`, `--doctor`, JSON/other formatters; React hooks rules when react in package.json | 1.5 | replace ESLint/oxlint in rewrite; run with `--type-aware` |
| `bun fmt` | Prettier/oxfmt config compatible; `--check`, `--staged`, `--changed`; 3–6× faster than oxfmt | 1.4.4, improved 1.5 | replace Prettier |
| `bun test` | Jest/Vitest-compatible; `"vitest"` built-in module; `vi.fn`, `vi.mock` hoisting, `vi.hoisted`, `importOriginal`, fixtures (`test.extend`), `fake timers`, `expect.poll`, snapshots reading/writing Jest/Vitest `.snap`, `test.concurrent`, `test.failing`, `todo`, JUnit XML, coverage, watch | 1.5 Vitest compat | port `vitest` unit tests; note config moves to `bunfig.toml`; browser mode/in-source tests not supported |
| `bun test` flags | `--parallel`, `--isolate` / `--isolate=modules`, `--shard`, `--changed`, `--retry`, `--timings`, `--grep`, `--repeats`, `--pass-with-no-tests`, `--only-failures`, `--reporter-junit-suites`, `--files-from`, `--coverage`, `--check`, `--aot`, `--react-compiler`, `--cpu-prof`/`--heap-prof`, `--path-ignore-patterns` | 1.3.13–1.5 | CI speed/parallelism; DOM tests with jsdom/happy-dom via `--environment`/docblock |
| Limits | no `vitest.config.ts` reading; no browser mode, benchmarks, in-source tests, Chai chain-style `expect(x).to.equal(y)` | — | keep Playwright for browser E2E |

### 2.4 Package manager

- `bun install` (npm-compatible registry, workspaces, catalogs, overrides,
  patches via `bun patch`, `packageExtensions`, optional peer deps, lifecycle
  scripts controls); `bun.lock` text lockfile; migrates `package-lock.json`,
  `pnpm-lock.yaml`, Yarn Berry lockfiles.
- Lockfile integrity for git/tarball deps; `--frozen-lockfile`;
  `--lockfile-only`; `--omit=dev|optional|peer`; `--offline` / `--prefer-offline`;
  `bun pm fetch`; retries with exponential backoff.
- Isolated linker (pnpm-style) or hoisted; global virtual store (up to 7×
  faster installs); `--no-save`, `bun add --filter`, `bun add --catalog`.
- Commands: `bun pm {fetch,diff,licenses,view,pack,whoami,version}`,
  `bun audit`, `bun audit fix`, `bun dedupe`, `bun prune`, `bun update`,
  `bun outdated`, `bun info`, `bun why`, `bun list`, `bun link`,
  `bun publish --recursive`, `bunx`.
- `trustedDependencies` only auto-trusts npm registry; explicit
  `nativeDependencies` / `ignoreScripts`.
- **Ultra Ralph use:** replace npm in CI/dev; `bun.lock` in git; audit in
  release gate; workspace packages for contracts/engine/renderer if the rewrite
  splits packages. Keep `electron` out of the rewrite package graph (no Electron
  deps at all).

### 2.5 Bundler & dev server

- `bun build`: TS/JSX/CSS/HTML bundling; **production default in 1.5**;
  `--minify`, `--sourcemap`, `--splitting`, `--target=bun|browser|node`,
  `--compile`, `--bytecode`, `--format=cjs|esm`, `--define`, `--external`,
  `--drop-labels`, `--keep-names`, `--legal-comments`, `--line-limit`,
  `--jsx-runtime`, `--tsconfig-raw`, `--preserve-symlinks`, `--abs-paths`,
  glob entrypoints.
- `--dts` (1.5) generates declaration files (type checks first);
  `--library` outputs publishable package metadata (exports/types) + `--dts`.
- Loaders (1.5): `binary`, `base64`, `dataurl`, `copy`, `empty`,
  `local-css`, `global-css`, plus existing asset/text/json/tsx/css/html/wasm.
- `--compile --target=browser` single-file HTML; `--asset` embedding;
  `--feature=FLAG` compile-time flags via `bun:bundle` `feature()`.
- Built-in **React Compiler** (`--react-compiler` / `reactCompiler: true`);
  barrel-import optimization / `optimizeImports`; TC39 decorators; CSS modules
  and CSS target; `--input-sourcemaps`; chunk merging + `modulepreload`;
  metafile (esbuild format) and `--metafile-md`.
- Plugin APIs: `build.resolve()`, `onDispose`, `pluginData`, `resolveDir`,
  `args.with`, errors/warnings; runtime plugins for run/test/dev server.
- Dev server: HTML imports, HMR (incl. `import.meta.hot.accept()` for
  images/JSON/wasm/CSS modules), browser console streaming, error overlay,
  `allowedHosts`, static dirs via `sendfile`, sourcemaps in dev.
- **Ultra Ralph use:** `bun build` to bundle the engine entry (then compile)
  and CLI; optionally switch Vite to Bun's bundler later. Keep Vite for the
  renderer in Phase 1 because HMR + Tauri `devUrl` + electron-vite removal is
  independent; verify WebGL/xterm imports and Tailwind v4 plugin compatibility
  before replacing Vite.

### 2.6 Built-in APIs (mapped to Ultra Ralph)

| API | Version | Capability | Use in Ultra Ralph |
|---|---|---|---|
| `Bun.serve` | — | HTTP server, routes/params, static dirs (`sendfile`, ETag, Range, 304), TLS, Unix sockets, WebSockets with pub/sub and `ws.pause()/resume()`, request/response streams with backpressure, `idleTimeout`, `If-Range`, **HTTP/2** (1.4.1), **HTTP/3** experimental (1.3.14) | engine protocol server on `127.0.0.1:0` + optional Unix socket; PTY/event WebSocket hub |
| `fetch` | — | HTTP/1.1/2/3, proxies incl. `ALL_PROXY`/`NO_PROXY` wildcards/CIDR, Unix sockets, TLS resumption, connection reuse, compression, Happy Eyeballs, `checkServerIdentity` before send, `Bun.FetchSession` (per-group TLS/proxy/keep-alive pool), streaming `Bun.write(path, Response)` | provider probes (memory), workflow HTTP checks, model catalog requests |
| `Bun.SQL` | 1.2/1.3, reworked 1.5 | Postgres/MySQL/MariaDB/SQLite unified client; pipelining, transactions, COPY streams, query cancellation, arrays, `SQL.camel`, `sql.json`, column metadata, TLS options | optional cloud/marketplace later; not required for local-first core |
| `bun:sqlite` | — | sync SQLite; `Database`, prepared queries (`.get/.all/.run`, iterable), transactions, multi-statement, `using`, `db.function()/aggregate()` UDFs, `onInsert/onUpdate/onDelete` hooks, column types, strict mode; SQLite 3.53+ (1.4/1.5) | **memory store + run/event journal**; replace `node:sqlite` (`memory-host`) |
| `node:sqlite` | reworked 1.5 | Node-compatible SQLite | compatibility fallback |
| `Bun.redis` | 1.2, 1.5 binary reads | Redis client + Pub/Sub, reconnect/resubscribe, binary `{buffer:true}`, pipelines, TLS verify, `increx` | optional later (scheduled/remote coordination) |
| `Bun.s3` | 1.1.43+ | S3-compatible client, presign, multipart uploads | marketplace artifact storage later |
| `Bun.Image` | 1.3.14, improved 1.5 | decode/resize/rotate/encode JPEG/PNG/WebP/GIF/BMP (HEIC/AVIF/TIFF on macOS/Windows), `maxBytes`, streaming, ICC P3 preserved, CMYK JPEG decode, memory-efficient | visual check screenshots, gate thumbnails, artifact previews |
| `Bun.WebView` | 1.3.12, improved 1.4 | headless browser automation: navigate/click/scroll/evaluate/screenshot, CDP escape hatch; system WebKit on macOS; installed Chrome/Chromium/Edge on Linux/Windows | **visual checks, rendered site gates, link/UI verification, sandboxed harness-generated UI previews** |
| `Bun.markdown` | 1.3.8, improved 1.4 | CommonMark/GFM parser → HTML string, React elements (`react`), custom renderer (ANSI etc.); linear time; unsanitized HTML | Studio preview/compile, final-form rendering, chat/markdown rendering |
| `Bun.diff` | 1.5 | `lines`, `words`, `chars`, `arrays`, `hunks`, `createPatch`, `parsePatch`, `applyPatch`; tolerant patch apply; errors explain why | retained diff / review, check result diffs, Studio change summaries, package diffs |
| `Bun.Archive` | 1.3.6, zip 1.5 | tar/gzip + zip create/extract, multithreaded, password, format autodetect | workflow package bundles, export/import, marketplace install payloads |
| `Bun.cron` | 1.3.11, improved 1.4 | OS-level cron registration (crontab/launchd/Task Scheduler) + in-process `Bun.cron(expr, fn)`, `parse`, `using`, tz option, no overlap | scheduled workflow runs / heartbeat automation |
| `Bun.file` / `Bun.write` | — | lazy file handles, `.text/.json/.stream/.bytes/.exists/.stat/.delete/.image()`, streaming response write to disk, auto parent dirs | project file reading/writing with engine path checks; artifact writes |
| `Bun.Glob` | 1.0.14, extglob/braces 1.5 | fast glob matching/scanning | project file listing (capped), package file discovery |
| `Bun.YAML` / TOML / JSON5 / JSONC / JSONL | 1.2–1.3 | native parsers/imports; `Bun.JSON5`, `Bun.JSONL`, `Bun.YAML`; `.toml` import | workflow manifests, config, JSONL event logs/replay |
| `Bun.escapeHTML`, `Bun.stringWidth`, `Bun.wrapAnsi`, `Bun.sliceAnsi`, `Bun.stripANSI` | — | fast string utilities, grapheme/ANSI aware | terminal/transcript handling, transcript previews, xterm-adjacent server logic |
| `Bun.hash` | — | xxHash/rapidhash/crc32/etc. | content hashing for lockfiles/artifacts/caches |
| `Bun.password`, `Bun.secrets`, `Bun.CSRF` | — | password hash/verify, OS keychain, CSRF tokens | engine/CLI auth helpers, secret storage for provider keys (never plaintext) |
| `Promise.allKeyed()/allSettledKeyed()` | 1.5 | keyed concurrent await | engine fan-out ergonomics |
| `import.meta.glob` | 1.5 | Vite-compatible glob imports | plugin/loader discovery in engine (static, AOT-safe) |
| `import source` / wasm imports | 1.5 | compiled `WebAssembly.Module` imports | not needed initially |
| `HTMLRewriter` | — | streaming HTML transform | check output transforms |
| `CompressionStream`/`DecompressionStream` | 1.1+ | zlib-ng; 5× gzip / 30× Brotli in 1.5; level option | archive/log compression |
| `Bun.spawn` + `Bun.$` | — | process control; kill PGIDs/signals via JS (verify exact Bun semantics in spike) | harness lifecycle, setup scripts, workflow tool steps |

### 2.7 Platforms, performance, ecosystem

| Area | Facts | Ultra Ralph impact |
|---|---|---|
| Runtime implementation | Bun rewritten in Rust (1.4); 16 C/C++ libs replaced by Rust (1.5); new allocator; no libuv on Windows | better reliability/performance for free; Rust-engine rewrite less justified |
| Performance | up to 71–91% less idle CPU; up to 48% less memory under load; faster startup; smaller binaries; gzip 5×/Brotli 30×; structuredClone 18×; `toLocaleString` 57×; JSC 4.1/4.3 upgrades | headroom for engine + PTY budgets |
| Platforms | macOS x64/arm64, Linux x64/arm64 (glibc ≥2.17), Windows x64/arm64, FreeBSD x64/arm64, experimental Android | CI matrix; drop the "real Node only, Bun shim breaks PTY" caveat only after verification |
| Cloud/ecosystem | Vercel native Bun runtime; Docker images; Homebrew/npm installs | optional hosted marketplace/registry can share runtime |
| Ownership | Bun joined Anthropic (Dec 2025), MIT licensed, same team | aligned with Claude Code/Agent SDK; keep the protocol layer vendor-neutral |

## 3. Compile/AOT rules for the Ultra Ralph engine (operational summary)

**Recommended build command (per host platform):**

```sh
bun build ./engine/src/main.ts \
  --compile --trim \
  --asset ./fixtures \
  --asset ./engine/migrations \
  --outfile ./dist/ultra-engine
# long form for AOT (`bun compile --trim ./engine/src/main.ts ...`)
```

- Compile on each target OS/arch in CI; name the output for Tauri:
  `ultra-engine-<target-triple>[.exe]` (see `04-tauri-shell.md` §6).
- **Everything that must exist at runtime must be imported or `--asset`ed.**
  Fixtures, SQL migrations, prompt templates, model catalogs: either static
  imports (`with { type: "text" }` / `type: "bytes"`) or `--asset` under
  `/$bunfs/...`; resolve via `import.meta.dir`-relative helpers with a
  fallback to disk for dev.
- **No dynamic plugin loading from disk** in the compiled engine; workflows'
  code steps, if any, must be declared/embedded or explicitly enabled with
  `--aot-allow-code-from-disk` (not the default).
- **No `eval`/`new Function` in engine code**; keep engine config pure data.
- **No `fs.readFile` of unembedded files at startup**; pass `--env-file`/env
  explicitly (compiled binaries don't load `.env` by default).
- **Run `bun test --aot` and `bun check --aot` in CI** so compiled-parity
  regressions are caught before packaging.
- Keep `--no-compile-runtime` only as a dev/shared-runtime idea; shipping uses
  self-contained binaries for simplicity.
- Record binary size/startup/RSS in the release gate; compare JIT vs AOT
  (documented caveat: warmed JIT can win on untyped code/`eval`; apply
  `--aot-order` if cold start matters).

## 4. Bun vs Node gotchas relevant to this codebase

1. **House rule today says "real Node, not Bun shim"** because under the Bun
   *Node shim* `@lydell/node-pty` delivered no data. The rewrite removes
   `@lydell/node-pty` in favor of `Bun.Terminal`/`Bun.spawn` and re-proves the
   PTY suite under real Bun. Until then, `scripts/check-node.mjs` stays for the
   Electron tree.
2. `bun test` does not read `vitest.config.ts`; port config (environment,
   setup files, aliases, timings, mock resets) to `bunfig.toml` `[test]`.
   `@testing-library/react` + jsdom/happy-dom work in 1.5.
3. Playwright remains a Node tool for E2E (or verify it under Bun); do not
   block the rewrite on it.
4. `bun build` defaults to production in 1.5; `Bun.serve()` defaults to
   production; async test assertions must be awaited; `vi.mock` is hoisted.
5. Native addons / FFI: avoid for engine logic; if a harness needs a native
   library, prefer Bun built-ins or a small Rust sidecar command instead of
   re-introducing `node-gyp`.
6. Structured clone / binary: Bun's WebSocket supports binary frames; use
   them for PTY bytes; keep JSON for control/events.
7. `Bun.Terminal` APIs need a spike for pause/resume/backpressure parity with
   the current XON/XOFF ring design (`07-migration-plan.md` §2, Spike S1).
