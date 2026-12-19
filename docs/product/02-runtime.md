# Runtime

Status: draft for review. This describes how a compiled workflow becomes a run.

## The shift

The current app runs agents one at a time and treats a clean harness exit as success. That is a good cockpit for watching a CLI. It is not a runtime for marketplace workflows:

- A consumer should not have to quit a TUI to advance a step.
- A successful exit does not prove the output is correct.
- The next step needs an artifact, not the previous terminal buffer.
- A run must be resumable after an app restart or a gate.

The target runtime is **headless-first, artifact-driven, and resumable**. The terminal remains as a debug view and as a fallback for a harness that cannot run headlessly.

## Harness agency

A step is not a function call. It is a **delegation to a harness** that has its own model, tools, memory, and judgment. The runtime cannot assume the harness will produce exactly the declared shape, use only the declared tools, or stop when the prompt says stop. It can read files, run commands, browse, create extra files, or solve the problem a different way.

That changes the runtime's job:

| The runtime is not | The runtime is |
| --- | --- |
| An RPC layer with typed parameters | A briefing layer with declared context |
| A function dispatcher | A supervisor with workspace, tools, limits, and acceptance |
| A return-value validator | An artifact observer and verifier |
| A transaction | A sequence of attempts with retries and checkpoints |

So:

- **Inputs are a briefing.** They include artifacts, a procedure, tool instructions, constraints, and acceptance criteria. They are not function arguments.
- **Outputs are observed.** The runtime reads the declared paths, validates schemas, runs checks, and accepts or rejects. The harness may have written more; that is not an error unless the contract says so.
- **Schemas are acceptance contracts.** A mismatch is `invalid_output`, followed by retry, gate, or failure. It is not a type error at a call boundary.
- **Checks are the real contract.** A schema can pass while the work is wrong. Checks and gates close that gap.
- **The harness gets tools, not raw host access.** The tool list, workspace, network rules, and time/cost budgets bound what it can do. This is a capability boundary, not a guarantee.
- **A retry is a new attempt.** It gets the failure feedback, not the failed attempt's whole transcript. It may try a different approach.

This is why the product is not "typed agents." It is **bounded delegation with verification**.

## Run model

A run is:

```text
workflow package (id, version, irHash)
+ operator inputs
+ an isolated workspace
+ an append-only event log
+ a step state machine
+ artifacts and check results
```

The run manifest is the durable record:

```ts
type RunManifest = {
  runId: string
  workflow: { id: string; version: string; irHash: string }
  status: 'queued' | 'running' | 'waiting' | 'failed' | 'cancelled' | 'done'
  inputs: Record<string, ArtifactRecord>
  resolved: {
    harnesses: Record<string, string>
    models: Record<string, string>
    tools: Record<string, string>
    runtime: string
  }
  steps: Record<string, StepRecord>
  outputs: ArtifactRecord[]
  budgets: { startedAt: number; maxCostUsd?: number; maxDuration?: string }
  cost: { usd: number; tokens: number; calls: number }
  createdAt: number
  finishedAt?: number
}

type StepRecord = {
  id: string
  status: 'pending' | 'ready' | 'running' | 'checking' | 'waiting'
        | 'retrying' | 'done' | 'failed' | 'skipped'
  attempts: number
  visits: number
  startedAt?: number
  finishedAt?: number
  artifacts: ArtifactRecord[]
  checks: CheckResult[]
  error?: RunError
}

type ArtifactRecord = {
  name: string
  mediaType: string
  path: string          // relative to the run workspace
  sha256: string
  stepId: string
  attempt: number
  bytes: number
}
```

## Workspace

The run owns a workspace under app data, not inside the user's project:

```text
<userData>/runs/<runId>/
  run.json                 manifest, atomically replaced
  events.jsonl             append-only event log
  state.json               resume checkpoint
  inputs/                  operator-provided artifacts
  project/                 isolated copy of the working tree (when the workflow edits code)
  work/<step>/attempt-<n>/ step cwd
  artifacts/<step>/<name>  accepted outputs
  logs/<step>/<n>.log      harness stdout/stderr, redacted
  setup.log                resolved tools, setup commands, consent, results
```

The original project is not mutated during a run. Export is an explicit step or a user action with a diff.

## Step lifecycle

```text
pending ──► ready ──► running ──► checking ──► done
                         │            │
                         │            ├── retry ──► running (attempt + 1)
                         │            └── fail
                         ├── gate ──► waiting ──► ready (route)
                         └── error ──► retry / fail
```

For each step:

1. **Prepare the briefing.** Verify input artifacts exist and their hashes match. Input schemas are checked as a sanity rail, not as a call signature. A missing input is a `contract_error`, not a model failure.
2. **Compile the prompt.** Procedure + declared inputs + tool instructions + output acceptance criteria + checks + relevant memory. No prior transcript.
3. **Run.** Agent step: a headless harness turn with the declared toolset. Tool step: an allowlisted executable. Gate step: pause and render UI. The harness may use tools, iterate, and produce more than the declared outputs.
4. **Observe outputs.** Read the declared paths, validate media type and schema, hash them, and write artifact records. Extra files stay in the attempt workspace; they are not promoted.
5. **Check.** Run blocking checks against the observed artifacts. On failure, build bounded feedback and retry if allowed.
6. **Accept.** Move outputs to the accepted artifact set, checkpoint state, emit `step.done`.
7. **Continue.** Schedule newly ready steps. v1 runs one at a time in topological order.

A step that produces no declared output fails acceptance. The harness may have done useful work in other files; that does not make the step pass. The author must declare what matters.

## Headless-first harness strategy

The runtime needs a structured result, not a screen scrape. Use the adapters the app already has:

| Agent | Preferred runtime path | Fallback |
| --- | --- | --- |
| `claude` | stream-json turn | PTY |
| `gemini` | stream-json turn | PTY |
| `codex` | app-server client | PTY |
| `grok` | ACP / chat plan | PTY |
| `zcode` | `droid exec`-style headless turn | PTY |

Rules:

- A normal run uses a headless turn with `access: write` when the step declares file outputs, otherwise `access: read`.
- The TUI is opened only when the operator chooses "watch this step," or when no headless route exists. An interactive step is marked `mode: 'interactive'` in the run manifest and the run pauses until the operator completes it.
- Completion is the structured turn result plus artifact validation. It is not the process exit code.
- A missing harness fails the step with `missing_harness`, not a silent mock.
- A model/harness substitution is recorded. The workflow can require a family, but the run records the exact resolved model.

This inverts the current live behavior. It is necessary for a consumer product: nobody should install a workflow and discover they must babysit five terminals.

## Setup, tools, and package code

Before a run starts, the runtime resolves the environment:

1. **Harness.** Resolve the installed CLI for the step. If none, `missing_harness`.
2. **External tools.** Check every `requires.tools` entry with its `check` command and minimum version. Missing tools are a preflight failure with the install instructions. The app never silently installs a system package.
3. **Package tools.** Resolve `tools/*` entries, their runtime, and their platform support. A package tool is code from the signed package, not a shell string.
4. **Setup.** Run `setup.steps` that have not run for this package version, with consent, platform filters, and an idempotent `check`. A failed required setup step stops the run before any model call.
5. **Capabilities.** Confirm that the run's declared filesystem, network, exec, secret, and UI capabilities are granted.

Rules:

- Setup is not a step in the workflow graph. It prepares the environment and is logged with the run.
- A package cannot run a hidden postinstall. The setup commands, reason, and platform are shown before consent.
- Package tools run with an argv array, not a shell, unless the tool explicitly declares `shell: true` and the user consents.
- A tool server is per-run and scoped. It is not a global MCP registration. It is not the old agent bus: it does not let agents call each other. It lets a harness call host tools.
- The tool resolver registers three kinds into the harness loop: built-in host tools (`ui`, `browser`, `filesystem`), package tools (a `tools/*` script with a JSON Schema), and MCP tools (a declared server command). Arguments are validated before execution; large results come back as artifact handles, not model text.
- A harness that cannot accept tools runs prompt-only and records that in the manifest. Do not simulate a tool call.
- A package update that adds a setup step or an external tool shows a diff before the new version runs.
- Tool versions are recorded in the run manifest for reproducibility.

## Harness UI tool

A harness can be given a `ui` tool. This is a first-class visual interaction channel, not a gate:

The MCP tool names are `ui_open`, `ui_update`, `ui_wait`, `ui_screenshot`, and `ui_close`. The dotted calls below are shorthand.

- The harness generates HTML at runtime and calls `ui_open({ html, title, width, height })`.
- The host opens it in a sandboxed window or panel and returns a window id.
- The harness can call `ui_update({ id, html })`, `ui_screenshot({ id })`, `ui_wait({ id, timeout })`, and `ui_close({ id })`.
- User events (click, input, submit, file drop, close) return to the harness as tool results. The harness can iterate on the interface.
- The window is ephemeral. It is not part of the package, not signed, and not a gate artifact unless the harness writes an artifact from the result.
- The host enforces a window cap (start at 4), a size cap, and a lifetime cap. A closed window returns a `closed` event; a timeout returns `timeout`.
- The harness never gets a raw `BrowserWindow`, filesystem path, or Node handle. It gets a tool result with user events and screenshots.

This is the "ChatGPT visual generation" idea applied to a local agent runtime: the harness can build a small interface for the user, show it, and react to what the user does. It is also how a workflow can ask for a visual decision without the package author predefining every screen.

The same host can render package-authored gate panels. The difference is provenance:

| | Package-authored panel | Harness-authored window |
| --- | --- | --- |
| Source | `ui/*.html` in a signed package | Generated at runtime by the harness |
| Lifecycle | Declared gate/run step | Tool call, ephemeral |
| Trust | Reviewed with the package | Untrusted content, sandboxed hardest |
| Output | Gate artifact with an action | Tool result events; artifact only if the harness writes one |
| Reproducibility | Same HTML every run | Different UI each run |

See [`03-surfaces-and-marketplace.md`](03-surfaces-and-marketplace.md#harness-authored-ui-windows) for the host protocol and sandbox rules.

## Prompt compilation

A step prompt is assembled, not accumulated. Sections, in order:

```text
1. Role             who you are, in one paragraph
2. Objective        the one job, in one paragraph
3. Inputs           declared artifacts, text inline / binary paths
4. Procedure        the expert instructions from steps/<id>.md
5. Tools            what is available, how to use it, what not to do
6. Acceptance       names, paths, media types, schemas, checks
7. Constraints      architecture rules, brand rules, safety rules
8. Retry feedback   only on a retry; bounded check output
9. Memory           optional knowledge pack, names and text
```

Rules:

- The prompt includes only the step's declared inputs. No earlier step's transcript.
- Acceptance criteria, paths, and check criteria are never truncated. If the token budget is tight, trim examples, memory, and prose first.
- Prompt text is hashed in the lockfile. A run records the hash it used.
- A retry gets the same role/objective/acceptance criteria plus the failure feedback. It does not get the failed attempt's whole transcript.
- The prompt tells the harness what will be checked, but it cannot force compliance. The runtime verifies afterwards.
- The compiler can include package assets by path; the runtime inlines text and passes binary paths.
- Memory is optional and scoped. A memory pack is not a dumping ground for the whole vault.

## Checks and retries

- Deterministic checks run in the step workspace after artifact observation.
- The runtime records every check result with id, status, duration, message, and details.
- `retry.on: 'check'` retries only check failures, `'error'` retries harness/runtime errors, and `'any'` retries either.
- Feedback is bounded to 8 KB and includes the check id, message, and the smallest useful detail.
- Retry attempts are separate directories. The accepted attempt is explicit in the manifest.
- Exhausted retries fail the run at that step. Downstream steps become `skipped`, not silently successful.
- A step that is non-deterministic by nature (creative generation) should still have at least a schema or presence check. "Human gate only" is allowed but must be explicit.

## Gates

- A gate pauses the run. The checkpoint is written before the UI opens.
- The renderer receives the gate step, its input artifacts, and the UI descriptor. It never receives the full run transcript.
- Submitting a gate writes the gate artifact and resumes at the route or the next dependent step.
- A gate can time out; the default is no timeout. A timed-out gate fails the run with `gate_timeout`.
- Gate decisions are events with actor, action, artifact hash, and notes.
- Studio can open a gate with fixture artifacts for preview. It does not mutate a real run.

The panel and harness-window protocols are in [`03-surfaces-and-marketplace.md`](03-surfaces-and-marketplace.md#ui-surfaces).

## Budgets and bounded autonomy

Every run has ceilings:

- `maxDuration` per run and per step.
- `maxModelCalls` per step and per run.
- `maxCostUsd` per run (estimated from the provider's pricing table; unknown models are counted as calls only).
- `maxVisits` per step, enforced by the runtime, not just the compiler.
- `retry.max` hard cap 5.
- A gate cycle that exceeds `maxVisits` stops with `cycle_limit`.

On a budget breach the run stops at the step with `budget_exceeded` and keeps all artifacts. It does not silently downgrade the model.

## Isolation and permissions

There are two trust modes, and they should not be conflated:

- **Local trusted.** The user runs their own harness against their own project. The harness may have broad workspace access. The runtime still isolates the run copy and records what happened, but it does not pretend to sandbox a tool the user already trusts.
- **Packaged / marketplace.** The package is executable supply chain. It declares capabilities, ships code and setup, and gets a stricter envelope, consent screens, and eventually a container or VM. A signed package is not automatically safe.

The rules below apply to both; the marketplace mode enforces them harder.

- **Workspace.** Each run gets an isolated copy. Skip `node_modules`; the destination must not nest the source. The existing rules stay.
- **Filesystem.** A step reads its inputs and writes its outputs. Extra reads/writes require declared globs. Paths are relative, symlink-checked, and realpath-confined.
- **Network.** Empty by default. A step may declare host allowlists. The app shows the list at install and at run.
- **Exec.** Only declared binaries. Arguments are passed as an array, not through a shell, unless the package explicitly declares `shell: true` and the user consents.
- **Secrets.** Stored in the OS keychain, injected as environment variables only into steps that declare them, redacted from logs and artifacts. A secret is never written to `run.json`.
- **Package code.** `tools/*` and `setup/*` are code from the package. They run with declared capabilities, argv arrays, and logged setup consent. They are signed and reviewed with the package. They are not a new privilege boundary.
- **Package-authored panels.** Signed `ui/*.html`, sandboxed iframe or dedicated `WebContentsView`, no Node, no app preload (a minimal bridge preload exposes only the UI protocol), strict CSP, host APIs mediated by postMessage.
- **Harness-authored windows.** Generated at runtime, unique origin, no package files unless explicitly passed, no host APIs except the declared UI tool, hard lifetime and window caps.
- **Packages.** Signed releases for the marketplace. Unsigned packages are allowed only in developer mode with a warning.

This is not a complete security boundary for arbitrary code. It is a clear capability model plus workspace confinement. Untrusted marketplace packages, and harness-generated UI, should eventually run in a container or VM; the docs and UI should not pretend otherwise. A workflow that ships FFmpeg wrappers and Python installers is a software installer, and the consent screen must say so.

## Events, checkpoints, resume

Event types (append-only, monotonic `seq`):

```text
run.started        run.waiting        run.done        run.failed
step.ready         step.started       step.output     step.check
step.retry         step.done          step.failed     step.skipped
gate.opened        gate.submitted     gate.timed_out
budget.warning     budget.exceeded    run.cancelled
```

Each event carries `runId`, `seq`, `at`, `stepId?`, and a small typed payload. Artifact bytes do not ride the event channel; the renderer gets metadata and fetches content on demand.

Checkpointing:

- After every accepted step, write `state.json` atomically (temp + fsync + rename).
- `state.json` contains the step states, artifact hashes, gate state, budgets, and the next ready set.
- Resume verifies artifact hashes; a missing or changed artifact fails resume with `checkpoint_mismatch`.
- Replay is a separate mode: re-run the workflow with recorded inputs and recorded harness outputs where available. A live run is not claimed to be bit-for-bit replayable.

The existing run-host crash fence stays. A dead run-host is not auto-restarted mid-run; the run is marked `interrupted` and can be resumed by the operator.

## Concurrency

v1 is sequential. That is a feature: deterministic order, simple budgets, readable logs.

Later, a ready-set scheduler can run independent steps in parallel with:

- a global concurrency cap,
- per-step budget checks,
- artifact write isolation,
- deterministic merge of events.

Do not add concurrency before the sequential core is correct.

## Error taxonomy

| Code | Meaning | UI action |
| --- | --- | --- |
| `missing_harness` | No installed route for the step | Install/choose a harness |
| `auth_failed` | The harness rejected credentials | Open harness auth |
| `harness_error` | A turn failed for another reason | Retry, view log |
| `missing_tool` | An external dependency is absent | Show install command |
| `setup_failed` | A required setup step failed | Inspect setup log, retry |
| `platform_unsupported` | The package does not support this OS | Pick another package/version |
| `timeout` | Step or run exceeded its budget | Extend or stop |
| `invalid_output` | Missing file or schema mismatch | Retry, inspect output |
| `check_failed` | A blocking check failed | Retry with feedback, edit gate |
| `tool_failed` | A package tool or external command failed | Inspect log, retry |
| `ui_failed` | A harness window could not open or render | Fall back, inspect log |
| `gate_rejected` | The reviewer rejected | Stop or route |
| `gate_timeout` | No decision in time | Resume or stop |
| `permission_denied` | A capability was not granted | Review permissions |
| `budget_exceeded` | Cost/time/call limit | Raise limit or stop |
| `contract_error` | Inputs or graph are inconsistent | Fix the package |
| `cancelled` | The operator stopped the run | None |

Every error is a typed value, not a string scraped from a terminal.

## Observability

A run screen shows:

- step graph or checklist with status;
- current step, attempt, and elapsed time;
- input and output artifacts with previews;
- check results and retry feedback;
- cost and token counters;
- gate decisions;
- a raw log drawer for the current step.

The event log is the source of truth for the UI. The renderer can reconnect and replay from `seq`, like the current PTY ring does for terminals.

## Testing

- **Compiler unit tests:** valid package, unknown field, duplicate id, cycle without gate, missing artifact, path escape, capability gap, undeclared setup command, missing tool path, platform mismatch, hash determinism.
- **Runtime unit tests:** step state machine, retry feedback, gate route, budget stop, resume, checkpoint mismatch, setup idempotency, missing-tool preflight.
- **Fake harness:** reads a prompt file and writes fixture artifacts. Runs the full runtime without a model.
- **Fake UI harness:** opens a generated HTML window, returns a user event, captures a screenshot, and respects the window/lifetime cap.
- **Golden workflows:** `landing-page`, `ui-port`, and `media-render` with fixture artifacts and checks.
- **E2E:** headless Electron run of a workflow with a gate, a retry, a harness window, and an export. No visible window on Linux (the existing Xvfb wrapper).
- **Live matrix:** opt-in, real models, like `test:e2e:harness`. Never part of `verify`.

## Migration from the current app

Keep the shell, IPC discipline, harness adapters, PTY stack, Studio editor, persistence, and Memory. Add the workflow runtime beside the current run engine, behind a feature flag.

1. Add `shared/contracts/workflow.ts` and the compiler as a pure module.
2. Add a runtime that can execute a package with `agent` steps and artifacts.
3. Make the current `.graph` v2 a compatibility input: linear agent steps, no checks, no gates.
4. Switch the Run control to the new runtime only when the package path is valid.
5. Keep the old engine until the new one passes the same e2e suits.
6. Retire the "completion is exit" path last.

Do not rewrite the renderer or the process split. The current architecture is a good host for the new core.
