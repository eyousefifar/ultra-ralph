# Consumer workflow layer

Status: implemented in `app/`. This note records what shipped, the trust
boundaries, and the known limits so the next change starts from facts.

## Surfaces and flow

- **Runner** is a seventh rail surface (`rail-runner`). It has three tabs:
  Marketplace, Library, and Run.
- **Marketplace** lists bundled first-party packages (and installed local
  packages): name, domain, verified/installed badges, description, permission
  chips, step/input/output counts, harness need, and install/run actions.
  Users can also install a local folder or a signed `.ultra` release through
  native file pickers.
- **Library** lists installed workflows with uninstall and recent run history.
  Opening a history row loads its manifest and artifacts.
- **Run wizard** generates inputs from the manifest's input declarations, shows
  the step plan, permission list, setup commands, and optional harness warning.
  Setup commands require an explicit checkbox (consent) before start.
- **Run detail** shows a step checklist, durable gate panel, context artifacts,
  output/artifact previews, and a compact event log. Stop cancels an active run;
  opening a waiting run again after restart works because pending gates live in
  `state.json` and `run.json`.

## Workflow runtime integration

```
renderer ──ultra:workflow-*──► main WorkflowService ──parentPort──► run-host WorkflowHost
   ▲                                  │                                │
   └──── ultra:workflow-event ◄───────┴──── ultra:workflow-event ◄─────┤ WorkflowRuntime
                                                                       ├─ Harness/Pkg/VM executor
                                                                       └─ CheckRunner
```

- Main owns library paths, package copy/extract/signature checks, run dirs,
  metadata, artifact reads, and the trust decision (`host` vs `vm`).
- `run-host` owns execution. `WorkflowRuntime` pauses on a gate with status
  `waiting` and persists `pendingGate`; a gate submission starts a resume run
  with `resume: true, gate: {...}`. This survives an app restart.
- Gate routing resets the target and its descendants while preserving visit
  counts; only gates default to one visit, non-gate route targets are bounded
  by the gate's `maxVisits` unless they declare their own.
- Every declared JSON output is validated against its schema before checks.
- Agent retries include bounded check/schema feedback.
- Main validates gate form values server-side (`gate-values.ts`) before sending
  the submission to run-host. One workflow run at a time is admitted; a waiting
  run can be cancelled without offering a reject action.
- Installed records store the full file-hash map; every start/gate/cancel
  re-verifies manifest identity, `irHash`, and all file hashes, and record
  directories are collision-free (`publisher/slug/version`).
- Run directories are written atomically; artifact accept/work-dir/event log
  paths refuse symlinked components.
- On app startup and on run-host exit, runs left `running`/`queued` are marked
  `interrupted` and persisted.

## Generative UI and host tools

One per-run MCP server (`UltraToolServer`) is exposed to tool-capable harnesses
(Grok ACP is verified). Tools:

| Tool | Behavior |
| --- | --- |
| `ask_user` | Structured host-rendered question form; returns validated values |
| `ui_render` / `ui_wait_surface` / `ui_close_surface` | Declarative catalog surfaces rendered by React in the host; safe, themed, accessible, no generated JS/CSS |
| `ui_open` / `ui_update` / `ui_wait` / `ui_screenshot` / `ui_close` | Sandboxed HTML `BrowserWindow` with unique origin, strict CSP, no Node/preload API, caps |
| `open_external` | http(s) only, host confirmation dialog, then `shell.openExternal` |

Ask requests and declarative surfaces travel main → renderer over
`ultra:ui-request`; the renderer answers through `ultra:ui-response` to
run-host. Main does not trust the renderer payload and validates both sides.
Harness HTML windows and transient surfaces are closed/cleared when a step or
run ends. Harness turns that request `ui` get a 30-minute window instead of the
ordinary 180-second timeout.

The catalog (`features/generative/catalog.ts`) has 22 components: layout/text,
cards, alerts, stats, tables, charts, progress, images, comparisons, code,
diff, file tree, gallery, form, button, and tabs. Unknown or malformed
components render a safe fallback; unsafe image URLs are refused. Artifacts are
resolved through the run store; bytes never travel through model context.

## Package execution and sandboxing

- **Host tier (trusted):** declared package `tools/*` run with argv (no shell),
  bad executable declarations are refused, timeouts kill the process group.
  `run` steps and command checks must be listed in `capabilities.exec`. Setup
  commands require the wizard checkbox plus a native main-process confirmation
  dialog and are idempotent when a `check` command passes. Package tools, setup,
  and command checks receive only basic OS variables plus explicitly declared
  `capabilities.secrets` values; harness CLIs keep their own auth environment.
- **VM tier:** `QemuSandbox` boots a deterministic headless busybox initramfs
  with QEMU (`-nodefaults -display none -monitor none -serial stdio -sandbox
  on -nic none`), preferring KVM and falling back to TCG. No disk, no 9p or
  virtiofs host shares, no host-forwarded ports, no network configuration.
  Inputs/files/outputs cross a bounded base64 line protocol over the serial
  console. Shell/static package tools and setup commands run inside; Node and
  Python tools fail `vm_unavailable` in this minimal image.
- Main chooses the VM for executable (`tool`/`setup`/check) packages that are
  signed archives but not in the trusted publisher ring; local folder installs
  are explicit developer trust. The renderer cannot request a weaker sandbox;
  `sandbox` is mandatory in stored run metadata and gate/cancel resumes reuse
  it (missing metadata fails closed). Host-side command checks are disabled in
  the VM tier; untrusted command checks fail the check instead of executing on
  the host. VM tool steps receive declared input artifacts under `inputs/` and
  `ULTRA_INPUTS_JSON`.
- Signed releases verify Ed25519 signatures, archive digest, key id, metadata,
  and deterministic archive contents. A release is marked verified only if its
  public key matches `<userData>/workflows/trusted-publishers.json` and is not
  revoked. Any valid self-signed release can still be inspected/installed only
  after explicit archive picker action; its packages do not receive the
  verified badge.

## CLI and release tooling

`npm run workflow --` supports `compile`, `run`, `test`, `keygen`, `pack`,
`verify`, `publish`, and `yank`. Archives are deterministic (sorted ustar,
fixed timestamps/owners, normalized gzip header, 25 MB cap); the static registry
index is deterministic and supports merge, search, and yank/revocation.

## Known limits

- Bundled catalog is first-party supply; the remote static index is generated
  by the CLI but the app does not fetch a remote index yet.
- Verified tool loop exists only for Grok ACP. Other harnesses remain
  prompt-only for tool steps until adapter tests prove tool calls.
- The minimal VM guest has busybox only. A full distro image (Node/Python,
  package installs, GUI/browser VNC) is the next VM step; boot assets are built
  with `scripts/build-vm-initramfs.sh` from a readable kernel and static busybox
  and are intentionally not committed. `electron-builder.yml` does not yet ship
  VM assets; on non-Linux or without assets an untrusted executable archive
  fails closed with `vm_unavailable`.
- Harness/model onboarding is still a PATH/auth preflight warning, not a
  bundled runtime pack or keychain-backed model account.
- No payments, entitlements, or cloud execution.

## Verification

`npm run verify` runs typecheck, ratchet, unit tests, build, and headless e2e.
New suites cover gate durability/routing/cycle limits, schema validation, gate
value validation, package archive/signing/registry, library install/uninstall
and trust ring, workflow host + VM executor, generative catalog/forms/surface
rendering, UI store races, and a Runner e2e (install → gates → revise →
approve → artifact preview → history; deterministic package tool).

Real QEMU checks are opt-in:
`ULTRA_VM_IT=1 npx vitest run src/run-host/vm/qemu-sandbox.integration.test.ts src/run-host/workflow/vm-executor.test.ts src/run-host/workflow/host.test.ts`.
