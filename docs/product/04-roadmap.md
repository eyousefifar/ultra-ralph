# Roadmap

Status: draft for review. Build the package and runtime before the marketplace. Prove one vertical end to end before widening.

## Sequencing rule

Do not build:

- a marketplace before a signed package can be installed locally;
- a consumer UI before a headless workflow can finish without a terminal;
- a general graph editor before one real workflow passes checks;
- fan-out or cloud execution before the sequential core is correct.

## Phase 0 — Decisions and proof

Goal: make the thesis concrete and de-risk the harness layer.

Deliverables:

- Review and accept these docs.
- Pick two design-partner workflows: the HTML-to-Expo UI port and a landing page. Media comes later.
- Write both as packages on paper: steps, artifacts, checks, gates, permissions.
- Spike a headless harness turn that writes a declared artifact and validates it. Use the existing adapters.
- Spike a gate panel that renders an HTML artifact and submits an approval.
- Spike a harness UI tool: the harness emits HTML, the app opens it in a sandboxed window, the user clicks, and the click returns to the harness.
- Spike package code and setup: a wrapper in `tools/`, an external `ffmpeg` requirement, and a preflight that reports the missing binary.
- Record the actual harness behavior: which adapters can write files, which expose a tool loop or MCP, which need a PTY, what timeout/auth failure looks like.
- **First real tool adapter: Grok ACP.** `session/new` already accepts `mcpServers`; the descriptor is per-run. Keep Claude and zcode as later targets. The fake harness is the CI gate.

Acceptance:

- A three-step workflow (gate → agent → check) runs from a script with a fake harness.
- The same three steps run once with a real harness and produce a valid artifact.
- A harness opens a generated HTML window and receives one user event.
- A package with a tool and an external dependency fails preflight with a readable install command.
- The team can name every artifact, check, setup step, and UI window for the two verticals.

Non-goals: UI redesign, marketplace, paid workflows, media.

## Phase 1 — Workflow core

Goal: a package compiler and a runtime that can run a real workflow headless.

Deliverables:

- `shared/contracts/workflow.ts`: TypeBox schemas for the manifest, steps, artifacts, checks, gates, tools, setup, budgets, capabilities, and run events.
- `shared/workflow/compiler.ts`: validation, graph resolution, capability check, deterministic `irHash`, lockfile writer.
- `shared/workflow/prompt.ts`: prompt assembly with declared inputs, acceptance criteria, and bounded retry feedback.
- `run-host/workflow/`: scheduler, artifact store, check runner, harness executor, setup runner, tool resolver, run manifest, event log, checkpoint/resume.
- Package tools (`tools/*`) and external tool preflight (`requires.tools`).
- A small CLI: `ultra workflow compile`, `ultra workflow run`, `ultra workflow test`.
- Fake harness fixture that writes declared artifacts.
- Run workspace under app data; no project mutation.
- Typed error taxonomy from [`02-runtime.md`](02-runtime.md#error-taxonomy).
- Unit tests for compiler and runtime; one e2e that runs a package with a retry.

Acceptance:

- `ultra workflow test fixtures/landing-page` passes with no model.
- `ultra workflow run fixtures/landing-page` produces `run.json`, `events.jsonl`, artifacts, and check results.
- A failed check retries once with feedback and then succeeds.
- A package ships a wrapper in `tools/`, declares FFmpeg in `requires.tools`, and fails preflight with the install command when FFmpeg is absent.
- A setup step runs once with consent and is skipped on the second run.
- Killing the process and resuming continues from the last checkpoint.
- A path escape, unknown field, cycle without a gate, missing artifact, and undeclared setup command are refused with a readable reason.

Non-goals: Studio graph, gate UI, harness-authored windows, marketplace, parallel steps.

## Phase 2 — Studio package mode

Goal: authors can build and test a package without hand-editing everything.

Deliverables:

- Open a package directory in Studio.
- Step graph with type badges (agent, tool, gate), edges for `needs`/artifacts.
- Step inspector: role, prompt, inputs, outputs, tools, checks, retry, budget.
- Tool inspector: built-in, package, and MCP tools; argument schema; capabilities.
- Package file tree with CodeMirror for Markdown, JSON, `tools/`, and `setup/`.
- Compiler problems panel with field paths.
- Dry run: show the exact compiled prompt and registered tool schemas for a step.
- Step run: execute one step with fixture or live inputs.
- Artifact inspector: text, Markdown, HTML preview, image, video, JSON, diff.
- Fixture/regression runner with pass/fail per step and check.
- Test-run history per package.

Acceptance:

- Create a package from a template, add a step, declare an artifact, add a check, run it, and see the result.
- Add a package tool, register it on an agent step, and see the tool call in the step log.
- A compiler error points to the offending file and field.
- A step run shows the prompt, the output artifact, and the check result.
- The existing `.graph` v2 opens as a compatibility package with agent steps and a linear order.

Non-goals: custom gate HTML, harness-authored windows, publishing, Runner mode.

## Phase 3 — Gates and UI surfaces

Goal: human judgment becomes a first-class, testable step, and a harness can build a visual interface at runtime.

Deliverables:

- Gate runtime: pause, checkpoint, submit, route, resume, timeout, audit event.
- Built-in gate form (approve/revise, text, number, boolean, select, file, image, color).
- Sandboxed package panel host: unique origin, strict CSP, `MessageChannel` bridge, artifact access, submit, resize.
- `UltraPanel` client library and a starter template.
- Studio gate editor and preview with fixture artifacts.
- Route/cycle enforcement with `maxVisits`.
- Panel fallback to the built-in form when a panel fails.
- **Harness UI tool:** a per-run `ui` tool server, a sandboxed window host, open/update/wait/screenshot/close, user event bridge, window/lifetime caps.
- The same host renders package panels and harness windows; provenance and permissions differ.

Acceptance:

- A gate pauses a run, the panel shows the HTML at desktop and mobile widths, approve resumes, revise routes back, and the audit log records both.
- A harness opens a generated HTML window, the user clicks a control, the event returns to the harness, and the harness can update the page or capture a screenshot.
- A panel or harness window cannot read the filesystem, network, or Node; a generated page cannot call the host except through the tool bridge.
- A broken panel falls back to a form and the run can still finish. A broken harness window returns a typed error to the harness.
- A cycle without `maxVisits` fails compilation; a cycle with it stops at the limit.
- Closing the app or ending the turn closes every harness window.

Non-goals: a full drag-and-drop UI builder, arbitrary network panels, a general web browser for the harness, collaborative review.

## Phase 4 — Runner mode and local library

Goal: a user can install a local package and run it without a terminal.

Deliverables:

- Mode switch: Studio / Runner.
- Library of installed packages with version, publisher, domain, last run.
- Install from a local `.tgz`; verify hash and signature (signature required for non-dev).
- Workflow detail: inputs, outputs, permissions, cost estimate, checks.
- Run wizard: inputs from schemas, preflight, start, checklist, gates, outputs, history.
- Permission card and consent.
- Output export/open; run history; rerun; resume.
- Typed error UI with an action for each error code.

Acceptance:

- Install a local package, provide inputs, run headless, approve a gate, and export the output.
- A missing harness is caught in preflight with an install/choose action.
- A permission change on update is shown before the new version runs.
- A consumer never needs to open Studio or a terminal.

Non-goals: public registry, payments, cloud runs.

## Phase 5 — Marketplace (static registry)

Goal: publish and install signed workflows across machines.

Deliverables:

- `ultra workflow pack` and `ultra workflow publish`.
- Deterministic tarball, Ed25519 signature, publisher key management.
- Static registry index generated by CI from GitHub releases.
- Marketplace site: search, domain filter, detail, versions, permissions, checks, reviews.
- App install from the index with signature and `irHash` verification.
- Update flow with changelog and permission diff.
- Verified publisher badge.
- Revocation list and yank flow.
- Basic reviews tied to completed runs.

Acceptance:

- Publish a package from a clean repo; the CI validates it and updates the index.
- Install it on a clean machine from the marketplace; verify the signature and run it.
- A tampered tarball or wrong hash is refused.
- A permission increase is visible before install/update.
- A revoked version cannot be installed.

Non-goals: payments, revenue share, hosted analytics, private teams.

## Phase 6 — Domain depth and scale

Only after phases 1–5 are trustworthy:

- **Media pack:** script, storyboard, Blender/Remotion, render, visual/audio QA, asset licenses.
- **Motion/3D:** scene artifacts, preview panels, render farm integration.
- **Code pack:** typecheck/tests, diff review, multi-file port, architecture checks.
- **Fan-out/map:** batch variants with concurrency and cost control.
- **Cloud runner:** reproducible container execution, remote artifacts, team sharing.
- **Paid workflows:** entitlements, license server, revenue share.
- **Collaboration:** comments, shared libraries, team permissions.

Do not start these before the core loop has real usage.

## Code map

| Area | New or changed |
| --- | --- |
| Contracts | `app/src/shared/contracts/workflow.ts`, `run.ts` additions |
| Compiler | `app/src/shared/workflow/compiler.ts`, `prompt.ts`, `conditions.ts`, `hash.ts` |
| Runtime | `app/src/run-host/workflow/runtime.ts`, `scheduler.ts`, `artifact-store.ts`, `check-runner.ts`, `gate-store.ts`, `harness-executor.ts`, `setup-runner.ts`, `tool-resolver.ts` |
| Harness UI | `app/src/run-host/ui/tool-server.ts`, `window-registry.ts`; `app/src/renderer/src/features/windows/` host |
| Main IPC | `app/src/main/workflow/` package read/write/install, `preload-api.ts` additions |
| Studio | `app/src/renderer/src/features/studio/` package mode, step graph, inspector, artifacts |
| Runner | `app/src/renderer/src/features/runner/` library, wizard, run, gates, outputs |
| Panels | `app/src/renderer/src/features/panels/` host, bridge, fallback form |
| Package code | `compiler` validation for `tools/`, `setup/`, external requirements; setup consent UI |
| CLI | `app/cli/` or a small `packages/cli` for compile/test/pack/publish |
| Registry | `registry/` static index generator + site |
| Tests | compiler/runtime unit suites, fake harness, golden workflows, headless e2e |

Constraints:

- Keep the process split: renderer → preload → main → run-host.
- No renderer `fs`, `fetch`, or PTY.
- New store files, not additions to `run-store.ts` or `graph-store.ts` beyond their ceilings.
- Keep the existing `npm run verify` gate green at every milestone.
- Headless tests only on Linux; the Xvfb wrapper stays.

## What to build first

The walking skeleton, in one week:

```text
package with one gate, one agent, one check
  → compile
  → run with fake harness
  → produce artifact
  → check passes
  → run.json + events.jsonl
```

Then repeat with a real harness. Then add the second step and artifact handoff. Then add retry. Then add a package tool and a preflight dependency. Then add the gate UI. Then add the harness UI window.

This is the smallest path that proves the thesis. Everything else is leverage on top.

## Risks

| Risk | Why it matters | Mitigation |
| --- | --- | --- |
| Scope creep into marketplace | Distribution without a trustworthy core is a demo | Static registry last; local install first |
| Model variance | The same workflow can produce different quality | Checks, retries, gates; model recorded, not hidden |
| Security of executable packages | Workflows ship code, setup scripts, and tools | Permissions, signing, setup consent, sandbox, container later, honest copy |
| Harness-generated UI | The harness can produce hostile HTML at runtime | Unique origin, strict sandbox, no network, no host access, lifetime caps, treat as untrusted |
| Setup becomes a supply-chain installer | A package can ask for system-level changes | Show every command, require consent, never silent install, log and diff on update |
| Harness churn | Vendor CLIs change flags and auth | Adapter layer, matrix tests, TUI fallback |
| Consumer environment variance | Missing runtimes, fonts, tools | Preflight, tool requirements, clear errors |
| Cold start | An empty marketplace is useless | Two first-party verticals, design partners |
| The current app's assumptions | "No handoff" and "exit = done" block the vision | Feature-flag the new runtime; migrate `.graph` as a subset |
| Cost blowups | Loops and agents can spend without limit | Budgets and hard caps in the runtime |
| Shell churn | Electron vs Tauri is a port, not a feature | Keep Electron for now; keep the UI tool protocol shell-agnostic |
| Legal/assets | Fonts, images, 3D models have licenses | Asset license fields; reject unlicensed packs |

## Open decisions

Recommended defaults are in parentheses. These change the implementation, so decide before Phase 1.

1. **Evolve the current app or start a new one?** (Evolve. The shell, harness adapters, PTY, Studio editor, and persistence are real assets.)
2. **Headless-first runs?** (Yes. TUI is debug/fallback. Otherwise a marketplace cannot work.)
3. **One app with two modes or two apps?** (One app, clear Studio/Runner switch. A separate consumer app can come later.)
4. **Electron or Tauri?** (Stay Electron for now. Tauri is a port; the UI tool protocol stays the same.)
5. **Static registry or hosted backend first?** (Static index over signed GitHub releases. Add a backend only for search/analytics/payments.)
6. **Local-only or cloud runner?** (Local-first. Cloud is an optional reproducibility layer later.)
7. **First vertical?** (HTML-to-Expo UI port, because it exercises harness-authored HTML, schema edits, code artifacts, and gates. Landing page second.)
8. **How much UI can a harness generate?** (Sandboxed HTML windows with a small event bridge and screenshots. Not a general browser, not arbitrary network, not a second app.)
9. **Dependency policy?** (Declare, preflight, consent. Never silently install system packages. Bundle only small, licensed tools.)
10. **Paid workflows in v1?** (No. Free/signed first. Add entitlements after trust.)
11. **Open marketplace or curated beta?** (Curated beta. Invite 10–20 authors, review every package, then open.)

## Execution status

M0 is in progress:

- [x] Grok ACP accepts a per-run `mcpServers` descriptor (`HarnessTurn.mcpServers` → `session/new`).
- [x] `ui` MCP tool server: `ui_open`, `ui_update`, `ui_wait`, `ui_screenshot`, `ui_close`.
- [x] Deterministic fake host + fake harness round-trip: open → click → screenshot → close.
- [x] Per-run Unix-socket broker and stdio bridge; bundle writes `out/main/ui-bridge.cjs`.
- [x] Package path rules with symlink/escape checks.
- [x] Main-process sandboxed window host; real Electron e2e: open → click → screenshot.
- [x] Workflow contracts + compiler with 35 unit tests and a fixture package.
- [x] Sequential runtime core: artifacts, checks, retries, resume (6 tests).
- [x] Headless harness executor with the `ui` session (Grok ACP, fake-harness tested).
- [x] Studio package mode: open, tree, edit, save, compile, problems.
- [x] CLI: `npm run workflow -- compile|run <package>` with the fake executor.
- [ ] Runtime IPC and run-host integration.
- [ ] Runner mode, local install, marketplace.

## Definition of done for the product bet

A person who did not write the workflow can:

1. install it,
2. provide inputs,
3. approve one or two gates,
4. get a correct, checked output,

without opening a terminal, reading a prompt, or knowing which model ran. If that is true for two different domains, the thesis holds.
