# Bun-native engine features (Phase 5)

Lean, AOT-safe wrappers around Bun 1.5 built-ins used by workflow checks,
packaging, scheduling and run journaling. Everything is deterministic, local,
has no network access and avoids dynamic imports / `eval`.

These are the single implementation of each capability: workflow modules import
from `../features` rather than keeping parallel wrappers.

Ownership: `engine/src/features/**` only. Re-exported from `./index.ts`.

```sh
bun test engine/src/features
bun test --aot engine/src/features
```

## Runtime probes (Bun 1.5.0)

Verified against the installed runtime before coding:

- `Bun.Archive` — constructor + `bytes()`, `files()`, `blob()`, `extract()`,
  `Bun.Archive.write()`. Async terminal methods. Creates tar (optional
  `compress: "gzip"`, level 1-12) and zip (`format: "zip"`, `compress:
"deflate" | "store" | "zstd"`). Reading auto-detects tar/tar.gz/zip. `files()`
  silently omits symlinks and directories, so this module pre-scans the raw
  archive to reject symlinks/hardlinks and unsafe paths before calling it.
  The zip writer normalizes `../` paths, so traversal tests use hand-crafted
  archives.
- `Bun.diff` — `lines`, `words`, `chars`, `arrays`, `hunks`, `createPatch`,
  `parsePatch`, `applyPatch` (sync). `createPatch` returns `""` when equal and
  `undefined` when `maxEditLength` is exceeded. `applyPatch` throws
  `ERR_PATCH_DOES_NOT_APPLY` for mismatches.
- `Bun.markdown` — `html`, `render`, `ansi`, `react`. Raw `html()` is
  **unsanitized**: raw HTML passes through and `javascript:` href/src values are
  preserved. `render()` callbacks receive raw children (so text must be escaped
  by the callback). `noHtmlBlocks`/`noHtmlSpans` make raw HTML literal text.
- `Bun.Image` — metadata/resize/rotate/flip/modulate + `png()`/`jpeg()`/
  `webp()`/`heic()`/`avif()`; async terminals (`metadata`, `bytes`, ...).
  Globals are process-wide (`Bun.Image.backend`). Invalid bytes resolve
  metadata rejection with `ERR_IMAGE_UNKNOWN_FORMAT`; unsupported platform
  codecs use `ERR_IMAGE_FORMAT_UNSUPPORTED`. BMP/GIF/TIFF decode and
  HEIC/AVIF encode depend on platform.
- `Bun.WebView` — constructor spawns a browser in the background, exposes
  `navigate`, `evaluate`, `screenshot`, input methods, `close`, `WebView.closeAll`.
  Default backend is WebKit on macOS (system framework) and Chrome-family
  (Chrome/Chromium/Edge/Brave, `BUN_CHROME_PATH`, Playwright cache) elsewhere.
  On this Linux host `new Bun.WebView()` succeeds when Chromium is installed;
  CI hosts without a browser fail at construction — the wrapper probes first
  and returns a typed failure instead of throwing.
- `Bun.cron` — Bun 1.5 has **both** in-process `Bun.cron(expr, handler, { tz? })`
  returning `CronJob { cron, stop, ref, unref }` and OS-level
  `Bun.cron(path, schedule, title)` (crontab/launchd/Task Scheduler).
  `Bun.cron.parse(expr, relativeDate?, { tz? })` returns `Date | null` and
  throws `TypeError` (`ERR_INVALID_ARG_TYPE`) for invalid expressions/timezones.
  In-process jobs honor `jest.useFakeTimers()` in `bun:test`; sync throws emit
  `uncaughtException` and rejected promises emit `unhandledRejection` unless
  handled, so the wrapper catches both.
- `bun:sqlite` — `Database` with `PRAGMA journal_mode = WAL`,
  `foreign_keys = ON`, `busy_timeout`; transactions nest via savepoints.

## Modules

### `archive.ts`

```ts
import { packArchive, extractArchive, archiveEntries } from "./archive";

const zip = await packArchive({ "workflow.json": json, "steps/a.md": text }, "zip");
const files = await extractArchive(zip); // Map<string, Uint8Array>
const entries = archiveEntries(zip); // [{ path, size }], regular files only
```

- Default caps: 500 entries, 25 MiB uncompressed, 32 MiB archive input.
  Limits are overridable per call (`maxEntries`, `maxUncompressedBytes`,
  `maxArchiveBytes`) and validated as positive safe integers.
- `packArchive(files, formatOrOptions)` supports `format: "zip"` (default) or
  `"tar"`, `compress`, `level`; validates paths and caps before packing.
- `extractArchive(bytes, opts)` validates the raw tar/tar.gz/zip first
  (symlinks/hardlinks, unsafe paths, duplicate paths, caps, malformed/truncated
  archives, gzip expansion cap via `node:zlib` `maxOutputLength`), then loads
  files through `Bun.Archive.files()`. Only regular files/directories are
  allowed; encrypted and multi-disk zips are rejected; zip names must be UTF-8.
- Errors are `ArchiveError` with stable codes: `unsafe_path`,
  `symlink_not_allowed`, `too_many_entries`, `too_large`, `invalid_archive`,
  `invalid_input`, `invalid_options`, `pack_failed`.
- `detectArchiveFormat(bytes)` reports `"zip" | "tar" | "tar.gz" | null`.
- `collectArchiveFiles(root, opts)` walks a package directory without following
  symlinks, preserving modes, skipping `.git`/`node_modules`/`.ultra`.
- `extractArchiveToDirectory(bytes, destination, limits)` validates with the
  same scanner before calling `Bun.Archive.extract`.
- `archive-core.ts` holds shared caps/types/path checks; `archive-scan.ts` holds
  the tar/zip pre-scan so unsafe archives are rejected before extraction.

### `diff.ts`

```ts
import { diffForCheck, unifiedDiff, textsEqual, applyUnifiedPatch } from "./diff";

const check = diffForCheck(expected, actual);
// { ok: true, equal, diff, additions, removals, truncated } | { ok: false, code, message }

const equal = textsEqual(expected, actual, { ignoreWhitespace: true });
const patch = unifiedDiff(oldText, newText, {
  oldFileName: "expected",
  newFileName: "actual",
});
const patched = applyUnifiedPatch(oldText, patch);
```

- Default caps: 1 MiB per input, 256 KiB diff output. `unifiedDiff` throws
  `DiffError` (`input_too_large`, `output_too_large`, `diff_too_large`,
  `invalid_options`); `diffForCheck` never throws and truncates large output
  with a `DIFF_TRUNCATION_MARKER`, setting `truncated: true`.
- `textsEqual` honors Bun.diff's `ignoreCase`, `ignoreWhitespace`,
  `stripTrailingCr`; `parseUnifiedPatch`/`applyUnifiedPatch` wrap parse/apply
  errors as `DiffError` (`invalid_patch`, `patch_does_not_apply`).
- Default patch file names are `expected`/`actual` unless provided.

### `markdown.ts`

```ts
import { renderMarkdownHtml, renderMarkdownText, extractHeadings, inspectMarkdown } from "./markdown";

const html = renderMarkdownHtml(markdown); // safe defaults: raw HTML escaped, unsafe URLs dropped
const plain = renderMarkdownText(markdown);
const headings = extractHeadings(markdown); // [{ level, text, id }]
const structure = inspectMarkdown(markdown); // { headings, links, images, codeBlocks }
```

- `Bun.markdown` is **unsanitized**. `renderMarkdownHtml` defaults to a render
  callback pipeline that escapes text/code/attributes, disables raw HTML blocks
  and spans, and drops non-`http(s)`/`mailto` link URLs and non-`http(s)`
  image URLs (`javascript:`, `data:`, `file:`, etc.). Relative URLs are kept.
- Escape hatch: `renderMarkdownHtml(input, { allowRawHtml: true })` delegates to
  raw `Bun.markdown.html()` (unsanitized, trusted input only).
  `allowUnsafeUrls: true` keeps dangerous schemes in the safe renderer.
- Default caps: 100,000 input UTF-8 bytes, 512,000 output UTF-8 bytes.
  Errors are `MarkdownError` (`invalid_input`, `input_too_large`,
  `output_too_large`, `invalid_options`).
- `extractHeadings` always enables heading ids; `inspectMarkdown` returns
  document-order headings, links (`href`, `text`, `title`), images (`src`,
  `alt`, `title`) and code blocks (`language`, `text`).

### `image.ts`

```ts
import { getImageMetadata, transformImage, resizeImage, probeImageSupport } from "./image";

const meta = await getImageMetadata(pngBytes); // { ok: true, value: { width, height, format } }
const resized = await resizeImage(pngBytes, {
  width: 640,
  format: "webp",
  quality: 80,
});
const converted = await transformImage(pngBytes, {
  format: "png",
  pngCompressionLevel: 9,
});
```

- Inputs are bytes only (never user-controlled paths). Default caps: 20 MiB
  input, 4096×4096 pixels, 10 MiB output; options validate dimensions (≤ 16384),
  fit, quality (1-100) and PNG compression (0-9).
- All operations return `{ ok: true, value }` or `{ ok: false, code, message }`
  with codes `image_unavailable`, `invalid_input`, `invalid_options`,
  `input_too_large`, `invalid_image`, `decode_failed`, `format_unsupported`,
  `encode_failed`, `output_too_large`. No throws for bad data.
- `compareImages(left, right)` decodes both, rejects dimension mismatches, and
  compares deterministic PNG bytes; callers get an explicit decode error.
- HEIC/AVIF depend on OS codecs (Linux rejects with `format_unsupported`);
  portable codecs are JPEG/PNG/WebP. Tests use a tiny base64 PNG.

### `webview.ts`

```ts
import { probeWebView, openWebView, validateWebViewUrl } from "./webview";

const probe = probeWebView({ backend: "chrome" });
const opened = openWebView({
  allowedFileRoots: [distDir],
  allowAnyHttp: false,
});
if (!opened.ok) {
  // { ok: false, code: 'webview_unavailable', message }
} else {
  const view = opened.value;
  const nav = await view.navigate("http://127.0.0.1:4173/index.html");
  const title = await view.evaluate<string>("document.title");
  const shot = await view.screenshot({ format: "png" });
  view.close();
}
```

- `probeWebView` never spawns a browser: checks API presence, platform
  (WebKit only on macOS), explicit `chromePath`, `BUN_CHROME_PATH`, `PATH`
  lookup and standard install locations. `disabled: true` forces unavailable.
- `openWebView` always returns a typed result; missing runtime/browser/binary
  or constructor failure becomes `{ ok: false, code: 'webview_unavailable' }`.
  Invalid options return `invalid_options`. Sessions use ephemeral storage,
  drop page console output, run headless, and enforce a per-operation timeout
  (default 30 s) plus script/screenshot byte caps.
- URL sandbox (`validateWebViewUrl` / navigation): only `about:blank`,
  `data:text/html`, `file:` paths inside `allowedFileRoots` (lexical prefix and
  realpath check when target exists), and `http(s)` loopback origins + explicit
  `allowedOrigins` (or `allowAnyHttp: true`). URL credentials, control
  characters, `javascript:`/`vbscript:`/`blob:`/`chrome:` schemes, and token-like
  query parameters (`token`, `access_token`, `auth`, `api_key`, `password`,
  `secret`, ...) are rejected. The wrapper never reads or injects the engine
  auth token.
- `webview-probe.ts` (availability/binary discovery), `webview-url.ts` (URL
  sandbox) and `webview.ts` (session lifecycle) are split by responsibility and
  re-exported through `webview.ts`.
- `WebViewSessionOptions.createView` is a test seam (inject a driver). Tests
  never launch a real browser or touch the network.

### `cron.ts`

```ts
import { validateCronExpression, nextCronRuns, scheduleCron } from "./cron";

const valid = validateCronExpression("*/15 * * * *", {
  from: baseMs,
  tz: "UTC",
});
const upcoming = nextCronRuns("0 9 * * MON-FRI", 3, {
  from: baseMs,
  tz: "UTC",
});
const scheduled = scheduleCron("* * * * *", async () => doWork(), {
  tz: "UTC",
  unref: true,
  onError: (err) => console.error(err),
});
if (scheduled.ok) {
  scheduled.job.stop(); // idempotent; job.cron/next/expression/timezone/stopped available
}
```

- Pure validation via `Bun.cron.parse` with explicit `from`/`tz`; returns typed
  failures `invalid_expression`, `invalid_timezone`, `invalid_options`,
  `no_next_run` (e.g. Feb 30), `schedule_failed`. Expressions are trimmed and
  capped at 200 chars.
- `scheduleCron` wraps the **in-process** callback API only; it does not touch
  OS crontab/launchd/Task Scheduler (`Bun.cron(path, schedule, title)`), which
  would not work in a compiled standalone executable anyway. Handles are
  `unref()`'d by default so they never keep the engine alive; call `job.ref()`
  to keep the process alive. Sync throws and async rejections go to `onError`
  (or are swallowed) instead of crashing the process.

### `sqlite-journal.ts`

```ts
import { openWorkflowJournal } from "./sqlite-journal";

const journal = openWorkflowJournal(`${dataDir}/runs.sqlite`, { maxRuns: 500 });
journal.upsertRun({
  runId,
  workflowId,
  workflowVersion,
  irHash,
  status,
  manifest,
});
journal.appendEvent({ runId, seq: 1, at: Date.now(), type: "run.started" });
journal.recordArtifact(runId, {
  name,
  mediaType,
  path,
  sha256,
  stepId,
  attempt,
  bytes,
});
const replay = journal.replayRun(runId); // { run, events, artifacts } snapshot
journal.close();
```

- `bun:sqlite` file DB with WAL, `foreign_keys = ON`, `busy_timeout`, schema v1:
  `runs`, `events` (`PRIMARY KEY (run_id, seq)`), `artifacts`
  (`PRIMARY KEY (run_id, name, step_id, attempt)`). On-delete cascade.
- Atomic methods (`upsertRun`, `updateRunStatus`, `appendEvents`, `appendEvent`,
  `recordArtifact`, `deleteRun`, `transaction`) plus reads (`getRun`,
  `listRuns`, `getEvents`, `getArtifacts`, `replayRun`).
- Default caps: 500 runs (oldest pruned atomically on new insert), 10,000
  events/run, 500 artifacts/run, 64 KiB/event JSON, 512 KiB/manifest JSON,
  500 list limit. Configurable via journal options.
- Inputs are validated (run id pattern, lengths, timestamps, JSON
  serializability/size, unique event seq, run existence) and throw
  `JournalError` with stable codes (`invalid_run_id`, `invalid_event`,
  `invalid_artifact`, `duplicate_event`, `event_limit`, `artifact_limit`,
  `run_not_found`, `payload_too_large`, `closed`, ...). Single-writer per
  process, WAL allows concurrent readers.
- Independent from workflow runtime/contracts: types are structural and match
  the shared workflow run contracts (`WorkflowRunManifestT`, `WorkflowRunEventT`,
  `ArtifactRecordT`). Integration can pass those objects directly. The
  workflow-contract `WorkflowJournal` in `workflow/journal.ts` is a thin adapter
  over this module; `sqlite-journal-model.ts` holds types/validation/schema.

## AOT constraints

- Only static imports of Bun globals (`Bun.*`) and built-in modules
  (`bun:sqlite`, `node:zlib`, `node:fs`, `node:path`, `node:os`, `node:url`).
  No dynamic `import()`, `eval`, `new Function`, or runtime plugin loading.
- No files are read except `WebView` binary probing and SQLite journal paths
  supplied by callers; nothing relies on `.env` autoloading or assets.
- `bun:sqlite` is a static import so `--trim` keeps it; verify trimmed builds
  with `bun test --aot engine/src/features` / engine smoke tests.
- `Bun.WebView` is experimental and host-dependent; compiled binaries still need
  a host browser on Linux/Windows (or macOS WebKit). Always branch on the typed
  `webview_unavailable` failure in workflow checks.
- Archive/markdown/diff/image caps are per-call and sized for check artifacts;
  raise them explicitly for larger workflow exports.
