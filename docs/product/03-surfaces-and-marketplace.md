# Surfaces and marketplace

Status: draft for review. Three surfaces share one package/runtime: Studio for authors, Runner for users, Marketplace for distribution.

## The two modes

One app, two clear modes:

```text
Studio mode     authoring: graph, files, prompts, checks, test runs, publish
Runner mode     consuming: library, inputs, run, gates, outputs
```

A consumer should never have to understand harnesses, models, PTY sessions, or graph edges. An author should never be protected from the files.

The mode switch lives in the title bar. The active mode is remembered. Opening a package from the library in Studio is an explicit action.

## Studio

Studio is the authoring surface. It is not a chat that happens to write files; it is a package IDE with a graph view.

### Layout

```text
┌──────────────┬──────────────────────────────────┬─────────────────┐
│ Steps        │ Canvas or step editor            │ Inspector       │
│ package tree │                                  │ contract/checks │
├──────────────┴──────────────────────────────────┴─────────────────┤
│ Test run · artifacts · checks · logs · publish                    │
└──────────────────────────────────────────────────────────────────┘
```

### The graph

- Nodes are steps, not just agents. A node has a type badge: agent, tool, gate.
- Edges are declared dependencies (`needs`) and artifact flow. An edge can be selected to show which artifact crosses it.
- The canvas is for authors. It is not the consumer run view.
- A step card shows: title, type, role/harness, output count, check status from the last test run.
- Cycles are drawn as return edges and must pass through a gate with `maxVisits`.
- The inspector edits the step in place: title, role, prompt, inputs, outputs, tools, checks, retry, gate actions.

### Package files

- A file tree for `workflow.json`, `steps/`, `schemas/`, `checks/`, `ui/`, `tools/`, `setup/`, `assets/`.
- Markdown prompts edit in CodeMirror, reusing the current Studio editor.
- JSON schemas and manifests edit with validation and inline errors.
- A "manifest" view is a generated form for common fields, so authors do not hand-edit JSON for everything.
- Every save is a normal file write. The compiler runs on save and shows errors in a problems panel.
- The lockfile is generated, never hand-edited. Studio shows `irHash` and file hashes.

### Test runs

- **Fixture run:** fake harness reads a recorded prompt/artifact pair and writes the expected output. Fast, no model, used in CI.
- **Dry run:** compiles prompts, resolves capabilities, validates the graph, and shows the exact prompt each step would receive. No model calls.
- **Live run:** real harness. The author can watch a step in the terminal, but the default is headless.
- **Step run:** run one step with fixed inputs and inspect the output. Essential for prompt iteration.
- **Regression run:** replay the package's test fixtures and compare artifacts/checks. A publish should require this to pass.
- **UI test:** a fake harness opens a generated window; the test clicks, submits, and asserts the event round-trip and screenshot. Package gate panels get the same treatment with fixture artifacts.
- **Setup/preflight test:** run the dependency checks and setup in a sandbox, show missing tools, and verify idempotency.
- **Cost estimate:** per step and per run, based on the model catalog. Unknown models show a warning.

### Artifact inspector

- List artifacts by step, with type, size, hash, schema status.
- Preview text, Markdown, HTML (sandboxed), images, video, JSON tree.
- Diff two attempts or two versions.
- Open the artifact in the project or export it.
- A check result links to the artifact it judged.

### Gates

- Gate editor: title, instructions, inputs, form fields or custom HTML, actions, routes, timeout.
- Preview with fixture artifacts at desktop and mobile widths.
- The same panel component runs in Runner. Do not build two renderers.
- Gate testing is part of the fixture suite: submit each action and assert the route/output.
- Harness-authored windows are not authored here. They are exercised by a live step run; Studio can show the window while the harness is working.

### Publish

- Compile, run the fixture/regression suite, scan for secrets, compute hashes, pack, sign.
- Show a diff against the previous version: capabilities, setup commands, external tools, prompts, checks.
- Write a changelog entry.
- Publish to the registry (or create a GitHub release in static mode).
- A package cannot be published with failing checks, unresolved capabilities, undeclared setup commands, or a dirty lockfile.
- Harness-generated UI is not packaged. The package only declares the `ui` capability; the harness produces the pages at runtime.

## Runner

Runner is the consumer surface. It is a guided run, not a graph.

### Library

- Installed workflows with cover, name, publisher, version, domain, last run.
- Updates with changelog and permission diff.
- Search and filters: domain, installed, free/paid, verified.
- A workflow detail page: what it does, inputs, outputs, permissions, cost estimate, examples, reviews.
- "Open in Studio" only for packages the user owns or is allowed to inspect.

### Run wizard

1. **Inputs.** A form generated from the workflow input schemas. File pickers, text, JSON, images.
2. **Preflight.** Harness availability, package code, setup, external tools, permissions, estimated cost, disk. Missing dependencies show the install command; nothing is installed silently.
3. **Run.** Start headless. Show a step checklist, current step, elapsed time, cost. A harness may open a generated UI window during a step; that is interaction, not a gate.
4. **Gates.** When a gate opens, show the panel with context, artifacts, and actions. The run pauses.
5. **Outputs.** Final artifacts with previews and an export/open action.
6. **History.** Previous runs, outputs, costs, and a rerun action.

### Run screen

- A checklist, not a canvas: `Brief ✓ · Design ✓ · Build ● · Visual check ○ · Export ○`.
- Clicking a step opens its artifacts, checks, and log.
- A "watch" action opens the terminal for the current step in debug mode.
- A stop action cancels the run and keeps artifacts.
- A resume action continues from the last checkpoint.
- Errors are typed and actionable, not terminal text.

### Gates

- Full-screen or large modal with the artifact preview and the decision form.
- The reviewer can approve, revise with notes, or reject.
- "Revise" routes back to the step the author declared. The reviewer sees what will change.
- The gate panel never gets raw filesystem or network access. It gets declared artifacts and host-mediated actions.
- Every decision is recorded with the reviewer, time, and notes.
- A harness-authored window is not a gate. It can appear while a step is running; its clicks and inputs return to the harness. Only a gate step pauses the run and creates an auditable approval artifact.

## Marketplace

The marketplace is a web surface over signed releases. It is not a separate runtime.

### Static-first architecture

Do not build a backend before there is supply.

```text
author repo (Git)
  └─ release: workflow-1.2.0.tgz + workflow-1.2.0.sig + manifest.json
        │
        ▼
registry index (static JSON, generated by CI)
  ├─ /v1/index.json
  ├─ /v1/workflows/<publisher>/<slug>.json
  └─ /v1/releases/<publisher>/<slug>/<version>.json
        │
        ▼
marketplace site + app installer
```

- Authors publish a GitHub release or upload to object storage.
- A CI job validates the package, verifies the signature, and updates the index.
- The site is static or server-rendered from the index. No database for v1.
- The app fetches the index, downloads the tarball, verifies the signature and `irHash`, and extracts to the library.
- A hosted registry can replace the index later without changing the package format.

Suggested stack for the first site: Astro or Next.js static output on Cloudflare Pages, with the index generated by a GitHub Action. No database, no auth, no payments. The app is the client; the site is a catalog and a download page.

### Listing page

- Name, publisher, domain, description, cover, screenshots.
- Version, last updated, compatibility (`requires.ultra`).
- Inputs and outputs.
- Permissions: filesystem, network, exec, secrets, UI windows.
- Environment: package code, setup commands, external tools, platform support.
- Cost estimate and typical runtime.
- Checks and what "verified" means.
- Reviews and run reports.
- Install button with a permission confirmation.

### Publishing

```bash
ultra workflow compile .
ultra workflow test .
ultra workflow pack .
ultra workflow publish .
```

- `compile` writes the lockfile.
- `test` runs fixture and regression suites.
- `pack` creates a deterministic tarball and signs it.
- `publish` uploads the release and updates the index (or opens a PR in static mode).
- The publisher identity is a key pair. The public key is in the profile; the registry verifies signatures.
- A release is immutable. Yanking a version is a separate, signed operation.

### Trust and safety

A workflow is executable supply chain. Treat it that way.

- **Permission card** before install and before a run that adds capabilities or setup commands.
- **Signatures** on every release; verified publisher badge.
- **Source link** and a readable package. No obfuscated scripts, no minified checks.
- **Secret scan** and **dangerous API scan** in CI.
- **Setup consent** for every install/update that runs code or installs a system tool.
- **Sandbox** for panels; workspace confinement for package tools; container/VM for untrusted packages later.
- **Harness-generated windows** are treated as untrusted content, even when the package is signed. The package is not trusted to generate safe UI.
- **Reviews** only from users who completed a run.
- **Run reports** are opt-in and redacted.
- **Revocation list** for compromised versions.
- **Kill switch** in the app for a publisher or a package family.

Do not claim a security boundary the implementation does not have. The UI should say "runs in an isolated workspace with declared permissions," not "safe."

### Licensing and money

- Manifest `license`: `free`, `paid`, `internal`.
- Optional price, currency, and entitlement fields.
- v1: free and paid links only. No payments, no DRM.
- Paid workflows need a license server and entitlement checks; that is a later phase.
- Asset licenses (fonts, images, 3D models) must be declared. A workflow that ships unlicensed assets is rejected.
- Revenue share is a business decision, not a runtime feature.

## UI surfaces

This is how the app becomes a tool surface, not just a terminal host.

There are two UI sources with different provenance:

1. **Package-authored panels** (`ui/*.html`) — signed with the package, deterministic, used for declared gates and run dashboards.
2. **Harness-authored windows** — generated at runtime by the harness through a `ui` tool, ephemeral, untrusted, used for visual interaction the package author did not predefine.

Both use the same sandbox technology. The difference is trust, lifecycle, and who writes the content.

### Package-authored panels

- **Gate panel:** a decision. It receives artifacts and submits an action + values.
- **Run panel:** an optional workflow dashboard. It receives run status and can request actions, but cannot mutate artifacts directly.

Host contract:

The host renders the panel in a sandboxed iframe or a dedicated `WebContentsView` with:

- no Node integration,
- no app preload (a minimal bridge preload exposes only the UI protocol),
- no same-origin access to the app,
- a strict CSP,
- a unique origin per run,
- a `MessageChannel` for the bridge.

Panel bootstrap:

```html
<script src="/__ultra/panel.js"></script>
<script>
  const panel = UltraPanel.connect()
  panel.onContext((ctx) => {
    // ctx: { run, step, theme, artifacts: [{ name, mediaType, bytes }] }
  })
  panel.getArtifact('screenshot-desktop').then((blob) => { /* render */ })
  panel.submit({ action: 'approve', values: { notes: '' } })
</script>
```

Host API:

| Method | Purpose |
| --- | --- |
| `connect()` | Establish the message channel and receive context. |
| `onContext(fn)` | Run metadata, step metadata, theme, artifact metadata. |
| `getArtifact(name)` | Fetch an artifact as bytes or text, host-mediated. |
| `getRun()` | Status, step states, cost. Read-only. |
| `submit({ action, values })` | Submit a gate decision. Only valid for a gate panel. |
| `requestFile({ accept, multiple })` | Host-mediated file picker. Returns artifact handles. |
| `openExternal(url)` | Host confirms and opens the system browser. |
| `resize(height)` | Ask the host to fit the panel. |
| `log(message)` | Append to the step log, redacted. |

Rules:

- Panels never get a filesystem path, a secret, or a raw harness handle.
- Binary artifacts are served through a short-lived, run-scoped URL, not a global file URL.
- `connect-src 'none'` by default. A panel that needs network must declare it and the host proxies the request after consent.
- The same panel API works in Studio preview and Runner. Studio injects fixture artifacts.
- A panel that fails to load falls back to the built-in form, so a gate is never unpassable.
- The built-in gate form covers approve/revise, text, number, boolean, select, file, image, and color. Custom HTML is for visual decisions, not for basic forms.

### Harness-authored UI windows

This is the "visual generation" capability: the harness builds an HTML application at runtime, opens it in a window, and reacts to what the person does. It is a tool, not a gate. The run does not pause as a workflow step; the harness is mid-turn and asks the host for interaction.

Tool registration:

- The runtime exposes a `ui` tool to a step only when the package declares the `ui` capability and the step includes it in `tools`.
- For harnesses with MCP, the runtime provides a per-run MCP tool server. For native tool protocols, the adapter maps the same tool schema. This is not a global registration and not the old agent bus: it is a host tool, scoped to one run.
- The tool server is hosted by `run-host`, not by the renderer. The renderer is a display surface.

Tool API:

The MCP tool names are `ui_open`, `ui_update`, `ui_wait`, `ui_screenshot`, and `ui_close`. The dotted calls below are shorthand.

```ts
ui_open({ html, title, width?, height?, resizable? }) -> { id }
ui_update({ id, html?, title?, width?, height? }) -> { ok }
ui_wait({ id, timeoutMs? }) -> { type: 'click'|'input'|'submit'|'file'|'close'|'timeout', ... }
ui_screenshot({ id }) -> { artifact: { name, mediaType, sha256 } }
ui_close({ id }) -> { ok }
```

- `html` is a complete document or a fragment. The host wraps it in a sandboxed document with a strict CSP.
- Events initially supported: `click` (selector + coordinates), `input` (selector + value), `submit` (form data), `file` (host-mediated file handle), `close`, `timeout`.
- The harness can call `ui_screenshot` and receive an image artifact. It can use that to iterate on layout and visual quality.
- `ui_open` returns a window id. The host caps concurrent windows (start at 4), size (1600×1200), and lifetime (30 minutes). Exceeding a cap returns a typed error, not a crash.
- The same tool can render as a separate window, a docked panel, or an inline card in Chat. The view container changes; the protocol does not.
- When the harness turn ends, every window it opened closes. A window is not a durable workflow artifact.
- A harness can write an artifact from the interaction by including the result in its step output. The window itself is not trusted as an artifact.

Security:

- Unique origin per window, `sandbox="allow-scripts allow-forms"` without `allow-same-origin`, no Node, no app preload (minimal bridge preload only), no popups, no top navigation.
- `default-src 'none'`, `connect-src 'none'`, `frame-src 'none'`, `img-src 'self' data: blob:`, `style-src 'self' 'unsafe-inline'`. Assets are embedded as data URLs or passed through a host-mediated handle.
- No filesystem access. If the harness wants the user to pick a file, it calls `requestFile`; the host returns a handle and the bytes only after the user chooses.
- No network. If a generated interface needs an API, the harness must call its own tool and pass data into the HTML.
- The renderer never executes harness HTML in its own context. It is always a separate sandboxed view.
- The host does not expose `getArtifact` to a harness window by default. The harness already has the data; it embeds what it needs. This keeps the generated page from reading the run.

Lifecycle and UX:

- Studio can show the window while testing a step. Runner shows it as a floating window or a modal over the run checklist.
- The person can close the window; the harness receives `close` and should handle it.
- If the person ignores it, `wait` times out; the harness decides whether to continue or ask again.
- Multiple windows are allowed for compare/choose workflows, but the cap keeps it sane.
- The window is not a gate: it does not create a gate artifact, does not appear in the audit trail as an approval, and does not resume a paused run. If the package needs an auditable decision, use a gate step.

### Shell: Electron or Tauri

The current app is Electron. A harness-authored window maps to a `BrowserWindow` or `WebContentsView` with a dedicated session partition, `sandbox: true`, no app preload (only a minimal bridge preload), and a custom protocol for the generated document.

Tauri is a possible shell, but it is a port, not a feature. The UI tool protocol is shell-agnostic: HTML in, events out, screenshots back. Do not build both shells. If the product moves to Tauri, keep the protocol and replace the host.

### Why this matters

The author's HTML-first method becomes a first-class capability:

1. The harness generates HTML.
2. The host opens it in a sandboxed window at a real viewport.
3. The person clicks, types, annotates, or chooses.
4. The events and a screenshot return to the harness.
5. The harness updates the page, or writes the approved result as an artifact.
6. A separate port step turns the approved HTML and schema into Expo code.

The same mechanism serves non-code domains: a video trimmer, a storyboard board, a 3D scene preview, a brand picker. The package can predefine a gate panel when the interaction is known; the harness can generate one when the interaction is discovered. That is the difference between a workflow runner and a visual agent tool.

## Chat

Chat is the workflow copilot, not the product.

- It can scaffold a workflow from a description, add a step, add a check, or explain a failure.
- It edits the package through the same validated compiler path. It does not write arbitrary files outside the package.
- It can propose a graph diff; the author accepts it.
- It does not start runs or approve gates.
- It uses the same harness adapters as Studio.

The current Chat surface and its JSON plan are a useful prototype. Retarget it from "add agents to a canvas" to "propose a package change."

## Memory

Memory is a knowledge layer, not a hidden prompt.

- A workflow can require a memory pack: approved facts, brand rules, architecture decisions.
- Packs are versioned and can be shipped with a workflow or installed separately.
- A step declares which pack it uses. The prompt includes only the declared facts.
- Memory is never a silent dump of the whole vault.
- Run transcripts are not facts. A run can propose a fact; a person approves it.

The current Memory surface can become the pack editor and browser. It is not on the critical path for the first workflow.

## What the current surfaces become

| Current | Target |
| --- | --- |
| Graph | Studio canvas for steps, not a run view |
| Timeline | Run checklist / event timeline |
| Execution | Step log and optional live terminal |
| Studio | Package IDE + test runs |
| Chat | Workflow copilot |
| Memory | Knowledge packs |
| Run review sheet | Preflight + permission card |
| Title bar Run | Start a run in Runner mode; Studio has Test |

## Design constraints

- One renderer, one IPC discipline. Panels are sandboxed content, not a second app.
- No new state library. MobX stays.
- No raw `fs`, `fetch`, or PTY in the renderer. Main and run-host own effects.
- No hidden network calls. The permission card is the truth.
- No silent installs. Setup and external tools are shown before they run.
- No harness-generated page gets host access. It gets a sandbox and a mediated tool bridge.
- No consumer-facing terminal by default.
- No marketplace feature before a signed package can be installed locally.
