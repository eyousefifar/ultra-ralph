# Workflow package

Status: draft for review. This is the portable unit authors publish and users install.

## Why a package, not a prompt file

A prompt file can describe a procedure. It cannot declare inputs, outputs, checks, permissions, tools, setup, UI, or a version. Those are what make a workflow runnable, testable, and trustworthy.

A **workflow package** is a directory with:

```text
workflow.json          manifest: identity, graph, acceptance contracts, capabilities
workflow.lock.json     generated: hashes + resolved IR (committed for release)
steps/*.md             expert procedures (the prompts)
schemas/*.json         JSON Schema used to accept structured artifacts
checks/*.json|*.mjs|*  executable checks
ui/*.html              optional package-authored panels for gates and run views
tools/*                package-owned scripts, wrappers, helpers, small binaries
setup/*                install/bootstrap scripts and platform notes
assets/*               fonts, images, templates, fixtures
README.md              human documentation
LICENSE                license for the package (and asset licenses in the manifest)
```

A package is not only prompts. It is a **reproducible environment plus a procedure**: the code, setup, assets, and checks travel with the workflow and are signed together.

Git-friendly. Reviewable in a PR. No database required to author.

## Manifest

`workflow.json` validates against `ultra.workflow/1` with `additionalProperties: false`. Unknown fields are refused; the compiler never silently drops author intent.

```ts
type WorkflowManifest = {
  schema: 'ultra.workflow/1'
  id: string                    // publisher/slug, e.g. "acme/landing-page"
  version: string               // semver
  name: string
  description: string
  domain: 'code' | 'web' | 'media' | 'motion' | 'writing' | 'custom'
  entry: string                 // step id; usually the first gate or agent
  inputs: ArtifactDecl[]        // provided by the operator at run start
  outputs: ArtifactDecl[]       // the run's deliverable
  steps: Step[]
  capabilities: Capabilities
  platforms?: Platform[]        // default: all supported
  tools?: PackageTool[]         // executable code shipped inside the package
  agentTools?: AgentTool[]      // tools registered into a harness tool loop
  setup?: SetupSpec             // install/bootstrap, run before the first step
  ui?: { run?: string }         // optional package-authored run panel
  license: 'free' | 'paid' | 'internal'
  requires?: Requirements
}

type Platform = 'darwin' | 'linux' | 'win32'

type PackageTool = {
  id: string                    // referenced by a tool step or an agent tool
  path: string                  // tools/*, inside the package
  runtime: 'node' | 'python' | 'binary' | 'shell'
  platforms?: Platform[]
  description?: string
}

type AgentTool = {
  id: string                    // referenced by AgentStep.tools; built-in ids may be implicit
  title: string
  description: string           // what the harness sees; keep it precise
  kind: 'host' | 'package' | 'mcp'
  schema?: string               // JSON Schema for the arguments
  tool?: string                 // PackageTool id when kind = "package"
  command?: string              // MCP server command when kind = "mcp"
  args?: string[]
  capabilities?: string[]       // e.g. "net:api.example.com", "fs:write:site/"
}


type SetupSpec = {
  instructions?: string         // setup/INSTALL.md; shown before running anything
  steps: SetupStep[]
}

type SetupStep = {
  id: string
  title: string
  run: string                   // executable, e.g. "node", "npm", "brew"
  args?: string[]
  platforms?: Platform[]
  optional?: boolean            // a failure is a warning, not a hard stop
  check?: string                // command that exits 0 when already installed
}

type ArtifactDecl = {
  name: string                  // ^[a-z][a-z0-9-]*$
  mediaType: string             // text/markdown, application/json, text/html,
                                // image/png, video/mp4, application/zip, directory
  path?: string                 // output path, relative to the step workspace
  schema?: string               // JSON Schema path, required for application/json outputs
  from?: 'file' | 'response'    // agent output source; default file
  required?: boolean
}

type Step = AgentStep | ToolStep | GateStep

type StepBase = {
  id: string                    // ^[a-z][a-z0-9-]*$, unique in the package
  type: 'agent' | 'tool' | 'gate'
  title: string
  needs?: string[]              // control dependencies; inferred from inputs when omitted
  when?: Condition              // optional guard
  inputs?: string[]             // artifact names available to this step
  outputs?: ArtifactDecl[]
  budget?: Budget
  maxVisits?: number            // cycles only; default 1, hard cap 20
}

type AgentStep = StepBase & {
  type: 'agent'
  agent: {
    role: string                // short label, e.g. "designer"
    harness?: 'zcode' | 'codex' | 'claude' | 'gemini' | 'grok'
    model?: string              // empty means the harness default
  }
  prompt: string                // path to steps/*.md
  tools?: string[]              // built-in ids or AgentTool ids: "browser", "ui", ...
  access?: 'read' | 'write'     // default read
  checks?: string[]             // check files; failures feed the retry prompt
  retry?: { max: number; on: 'check' | 'error' | 'any'; feedback?: boolean }
}

type ToolStep = StepBase & {
  type: 'tool'
  tool?: string                 // PackageTool id from tools/*
  run?: string                  // external executable, e.g. "node", "ffmpeg"
  args?: string[]               // no shell by default
  checks?: string[]
  retry?: { max: number; on: 'check' | 'error' | 'any'; feedback?: boolean }
}

type GateStep = StepBase & {
  type: 'gate'
  ui?: string                   // ui/*.html; built-in form when omitted
  form?: FormField[]
  actions: GateAction[]         // at least one
  timeout?: string              // e.g. "24h"; default no timeout
}

type GateAction = {
  id: string                    // "approve", "revise", "reject"
  label: string
  kind: 'primary' | 'secondary' | 'danger'
  route?: string                // step id to continue at; omit to follow dependents
}

type Condition = {
  artifact: string
  path: string                  // dot path, e.g. "decision" or "review.score"
  op: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'exists' | 'matches'
  value?: unknown
}

type Budget = {
  maxDuration?: string          // "10m"
  maxModelCalls?: number
  maxCostUsd?: number
}

type Capabilities = {
  fs?: { read?: string[]; write?: string[] }   // globs relative to the workspace
  net?: string[]                                // host allowlist; empty means none
  exec?: string[]                               // binary allowlist
  secrets?: string[]                            // names the operator must provide
  ui?: { windows?: number }                     // harness-authored UI windows; default 0
}

type Requirements = {
  ultra?: string                // semver range
  harnesses?: string[]          // preferred order; runtime records what it used
  tools?: ExternalTool[]        // system dependencies, not bundled
}

type ExternalTool = {
  name: string                  // e.g. "ffmpeg"
  min?: string
  check?: string                // e.g. "ffmpeg -version"
  install?: Partial<Record<Platform, string>>  // command/instructions to offer
}
```

`FormField` is the built-in gate form: `text`, `textarea`, `number`, `boolean`, `select`, `file`, `image`, `color`. A custom `ui` panel replaces the form but still submits the same artifact shape.

There are two UI sources, and they are not the same trust level:

- **Package-authored UI** (`ui/*.html`): signed with the package, deterministic, used for declared gates and run panels.
- **Harness-authored UI** (the `ui` tool): generated at runtime by the harness, ephemeral, used for visual interaction the author did not predefine. A step must list `ui` in `tools`, and the package must declare `capabilities.ui.windows`. This is covered in [`03-surfaces-and-marketplace.md`](03-surfaces-and-marketplace.md#harness-authored-ui-windows).

Both use the same sandboxed host. The difference is provenance and lifecycle, not rendering technology.

## Harness, not API

This is the most important correction to the early framing: **a step does not call an API. It delegates to a harness.**

A harness is an agent runtime with its own model, tool loop, memory, and judgment. It can read files, run commands, browse, install things, create extra files, or decide to do the job differently. We do not get a function signature and a return value. We get a process that acts.

So:

- A **schema is an acceptance contract**, not an RPC type. It says what a valid artifact looks like. It is checked after the harness acts, not before the call. Workflow inputs are a form contract for the operator; step outputs are an acceptance contract for the runtime.
- An **input is a briefing**, not a parameter list. It includes declared artifacts, the procedure, the tool contract, and the constraints. The harness may interpret it.
- An **output is observed**, not returned. The runtime reads the declared paths, validates them, hashes them, and either accepts, retries, or opens a gate.
- A **failure is a failed attempt**, not a thrown exception. The runtime can retry with feedback, ask a person, or stop.
- **Constraints are enforced around the harness**, not inside it: workspace confinement, tool allowlists, network rules, timeouts, budgets, checks, and gates. We cannot force the harness to "be a function." We can bound the blast radius and verify the result.

This is why checks and gates matter more than schemas, not less. A schema catches a malformed artifact. A check catches a plausible but wrong one. A gate catches a matter of taste or risk.

The same applies to packages. A package that ships code or a tool is not a declarative config; it is an environment with executable behavior. It needs setup, permissions, signatures, and review.

## Artifacts

Artifacts are the only handoff. A step never receives the previous step's transcript. An artifact is an observed output, not a function return value: the harness writes it, the runtime reads and validates it, and a check decides whether it is acceptable.

- A workflow input is an artifact supplied at run start.
- A step output is written under the run workspace at `.ultra/artifacts/<step>/<name>`.
- The manifest records `{ name, mediaType, path, sha256, stepId, attempt }`.
- Downstream steps receive only the artifacts named in `inputs`.
- Text artifacts are inlined into the prompt up to a per-step budget. Binary artifacts are passed as paths.
- Artifacts are immutable per attempt. A retry writes a new attempt directory; the accepted attempt is the one downstream steps see.

Agent output modes:

- `from: "file"` (default): the prompt tells the agent to write the declared path. The runtime validates the file exists and matches the schema.
- `from: "response"`: the runtime writes the final response text to the declared path. Use this for harnesses without file tools, or for small structured results.

Every JSON artifact is validated against its JSON Schema before checks run. A missing or invalid artifact fails the step as `invalid_output`, not as a generic harness failure. The harness may have done something else entirely; the runtime does not pretend the call was well-typed. It observes the result, then accepts, retries with feedback, or opens a gate.

Extra files the harness creates are kept in the attempt workspace but are not artifacts. A package cannot silently promote them. If a step needs them, the author declares them.

## Experts

An expert is the reusable unit of quality: a role, a procedure, a tool contract, an output schema, checks, and a fixture suite. It is not a persona string.

- In v1, an expert lives inside a package as an `agent` step. The package can reuse it in multiple steps by copying the step, but the prompt and checks are local.
- In v1.1, expert packs can be shared and versioned separately, then referenced by a step. A pack is itself a small package with a contract and a fixture suite.
- An expert is accepted only when its fixture suite passes. "The prompt sounds good" is not acceptance.
- The marketplace can list experts separately from workflows. A workflow that uses a shared expert pins its version in the lockfile.

This matters because the user's insight is correct: a narrow expert with the right references is more stable than a broad agent. The docs make that unit testable and distributable instead of leaving it as a prompt-writing style.

## Package code and setup

A real workflow often needs code that is not a model call: an FFmpeg wrapper, a Blender scene builder, a screenshot harness, a schema compiler, a small local server, a font subsetter. The package must be able to ship that code and the instructions to install its environment.

### Package-owned code

- `tools/` holds scripts, wrappers, and small binaries. They are part of the signed package.
- A `PackageTool` declares its runtime and supported platforms. A `tool` step or an agent's tool list references it by id.
- Code runs in the step workspace with declared capabilities. No shell by default; arguments are arrays.
- Package code is reviewed and signed like everything else. A package cannot download and execute arbitrary code at run time without declaring it as a network/exec capability and getting consent.
- Checks can be package tools. A visual-diff checker, a link checker, or a Blender render checker is normal package code.

### Registered tools

An agent step can be given tools, not just a prompt. A tool is how the harness reaches outside its own context: open a UI window, take a screenshot, run a renderer, query a local service, read a declared file.

Three kinds:

- **Host tools** (`kind: "host"`): built into the runtime. Start with `ui` (harness-authored window), `browser` (sandboxed preview), and `filesystem` (declared workspace paths).
- **Package tools** (`kind: "package"`): a `tools/*` script wrapped as a tool call. The runtime validates arguments against the tool schema, runs the script, and returns the result. A Blender or FFmpeg helper is a package tool.
- **MCP tools** (`kind: "mcp"`): a declared MCP server command. The runtime starts it per run and registers it into the harness tool loop.

Rules:

- An agent step lists tool ids in `tools`. The compiler resolves each id to a built-in, a package tool, or an MCP tool. Unknown ids fail.
- Every tool has a JSON Schema for its arguments. The runtime validates the call before executing it.
- A tool declares the capabilities it needs. The package capability block must cover them.
- A tool returns text, structured JSON, or an artifact handle. Large bytes never ride the model context.
- The tool server is per-run and scoped. It is not a global MCP registration, and it is not an agent-to-agent bus. It lets a harness call host capabilities, not siblings.
- The harness may ignore a tool or use it badly. The prompt describes when to use it; the checks and gates judge the result. Registering a tool is not a guarantee of correct use.
- A harness that cannot accept tools gets the prompt-only path and a warning in the run manifest. Do not fake tool use.

This is the mechanism behind "experts with tools": the package declares what the expert can do, and the runtime makes that capability available in a bounded way.

### External dependencies

- `requires.tools` declares system dependencies such as FFmpeg, Blender, ImageMagick, or a browser.
- Each entry can include a `check` command, a minimum version, and per-platform install instructions.
- The app **preflights** these before a run. It does not silently install system packages. It offers the command, opens the docs, or lets the user point at an existing binary.
- A workflow that needs FFmpeg fails at preflight with a readable reason, not halfway through a render.

### Setup

- `setup.steps` run once per install/update, before the first workflow step. They are idempotent and platform-aware.
- Setup is shown to the user with the commands, the reason, and a consent button. A package cannot run a hidden postinstall.
- A setup step can be optional. A failed optional step is a warning, not a hard stop.
- Setup logs are kept with the run, redacted.
- Setup is not a workflow step; it does not consume artifacts and it does not call a model. It prepares the environment.
- A package update that adds a setup step or a new external tool shows a diff before it runs.

Example:

```json
{
  "requires": {
    "tools": [
      {
        "name": "ffmpeg",
        "min": "6",
        "check": "ffmpeg -version",
        "install": {
          "darwin": "brew install ffmpeg",
          "linux": "sudo apt install ffmpeg"
        }
      }
    ]
  },
  "setup": {
    "instructions": "setup/INSTALL.md",
    "steps": [
      {
        "id": "python-deps",
        "title": "Install the render helper",
        "run": "python3",
        "args": ["-m", "pip", "install", "-r", "setup/requirements.txt"],
        "platforms": ["darwin", "linux"]
      }
    ]
  },
  "tools": [
    {
      "id": "render-scene",
      "path": "tools/render-scene.py",
      "runtime": "python",
      "platforms": ["darwin", "linux"]
    }
  ],
  "agentTools": [
    {
      "id": "render-blender",
      "title": "Render a Blender scene",
      "description": "Render the scene at a resolution and return the image path.",
      "kind": "package",
      "tool": "render-scene",
      "schema": "schemas/render-scene.json",
      "capabilities": ["exec:blender", "fs:write:renders/"]
    }
  ]
}
```

This is how a workflow becomes a real tool, not a prompt with a wish list. The package owns its environment, declares it, and proves it with checks.

## Checks

Checks turn "looks good" into a pass/fail. Deterministic checks come first.

Supported check types:

| Type | What it does |
| --- | --- |
| `command` | Runs an executable in the step workspace. Exit 0 passes. stdout/stderr become retry feedback. |
| `json-schema` | Validates a JSON artifact. Usually redundant with `schema`, useful for nested artifacts. |
| `file-exists` | Asserts a path exists, is non-empty, and stays under the workspace. |
| `regex` | Asserts a pattern is present or absent in a text artifact. |
| `visual-diff` | Compares an image artifact against a baseline with a tolerance. |
| `llm-judge` | Scores an artifact against a rubric. Blocking only when the author sets `blocking: true`. |

Check file:

```json
{
  "id": "links",
  "type": "command",
  "run": "node",
  "args": ["checks/links.mjs"],
  "blocking": true,
  "timeout": "60s"
}
```

Visual check:

```json
{
  "id": "home-desktop",
  "type": "visual-diff",
  "artifact": "screenshot-desktop",
  "baseline": "baselines/home-desktop.png",
  "tolerance": 0.02,
  "blocking": true
}
```

Rules:

- A step with `checks` must pass all blocking checks before its outputs are accepted.
- On failure, the retry prompt includes the check id, message, and a bounded detail block. The original contract is never truncated.
- `retry.max` counts additional attempts. The hard cap is 5.
- A failing check with no retries left fails the run at that step. It does not silently continue.
- `llm-judge` is recorded with the model, rubric hash, and score. It is advisory unless `blocking: true`.

## Gates

A gate is a step that waits for a person. It has inputs, outputs, an optional UI, and actions.

```json
{
  "id": "approve-design",
  "type": "gate",
  "title": "Approve the design",
  "needs": ["design"],
  "inputs": ["design", "screenshot-desktop", "screenshot-mobile"],
  "outputs": [
    {
      "name": "design-approval",
      "mediaType": "application/json",
      "schema": "schemas/approval.json"
    }
  ],
  "ui": "ui/approve-design.html",
  "actions": [
    { "id": "approve", "label": "Approve", "kind": "primary", "route": "build" },
    { "id": "revise", "label": "Revise", "kind": "secondary", "route": "design" },
    { "id": "reject", "label": "Reject", "kind": "danger" }
  ],
  "maxVisits": 3
}
```

- The gate output artifact always includes `{ action, values, notes, submittedAt, submittedBy }`.
- `route` is the step to continue at. Omitting it follows the normal dependents.
- A route that creates a cycle is legal only when the gate has `maxVisits` and the compiler can prove the cycle passes through it.
- A gate can be approved from Runner or Studio. Studio can preview it with fixture artifacts.
- Built-in gate copy is boring on purpose: title, context, artifacts, form, actions. Custom HTML is for when the decision needs a visual tool.
- Every gate decision is in the event log with the actor, timestamp, and artifact hash.

## Control flow

v1 is deliberately small:

- The graph is a DAG via `needs`, with cycles only through gates that declare `maxVisits`.
- Steps run in topological order. v1 runs one step at a time. Parallel ready steps are a later optimization, not a v1 requirement.
- `when` supports one condition object, not an expression language. This is enough for approve/revise branches and avoids a sandboxed JS evaluator.
- A step with `retry` is the v1 loop: generate, check, feed the failure back, try again.
- A `loop` container (a bounded subgraph) and `subflow` (calling another package) are v1.1. Their schemas are reserved here so packages do not need a breaking change later.
- `map`/fan-out is v2. It needs concurrency, cost control, and aggregation semantics that v1 should not fake.

## Compiler

The compiler is a pure function over the package directory. No network, no model calls.

Input: package directory.
Output: `workflow.lock.json`.

```json
{
  "lockfileVersion": 1,
  "compiler": "0.1.0",
  "workflow": { "id": "acme/landing-page", "version": "1.2.0" },
  "irHash": "sha256:...",
  "files": {
    "workflow.json": "sha256:...",
    "steps/design.md": "sha256:...",
    "schemas/brief.json": "sha256:..."
  },
  "ir": {
    "steps": [],
    "artifactGraph": [],
    "capabilities": {},
    "requirements": {}
  }
}
```

Compiler rules:

1. **Schema.** Manifest validates; unknown fields fail.
2. **Identity.** `id` is `publisher/slug`; `version` is semver; `entry` exists.
3. **Graph.** Step ids are unique; `needs` and routes exist; `entry` is reachable; no undeclared cycles.
4. **Artifacts.** Every input resolves to a workflow input or an upstream output; names are unique per scope; output paths are relative, contain no `..`, and stay under the workspace.
5. **Files.** Every prompt, schema, check, UI, and baseline path exists and stays inside the package.
6. **Capabilities and tools.** Every tool, network host, filesystem path, and secret used by a step is declared. Every agent tool id resolves to a built-in, a package tool, or an MCP definition; every tool schema exists. Unknown ids fail.
7. **Requirements.** `requires.ultra` is satisfied by the compiler; declared harnesses are known; external tool requirements are known and have a `check` command.
8. **Package code.** Every `tools/*` path exists, stays inside the package, has a declared runtime, and is covered by a platform declaration. Every `tool` step names a declared `PackageTool` and has no `run`; a `run` step has no `tool`. Every `setup.steps` command is declared; there is no hidden postinstall.
9. **Determinism.** File hashes and normalized JSON produce `irHash`. Two identical packages produce the same hash.
10. **No secrets.** Manifest, prompts, and checks contain no literal API keys, tokens, or absolute user paths. The compiler scans for common patterns and refuses.
11. **Size.** Package tarball is capped (start at 25 MB, excluding declared large assets). Prompt and artifact caps are explicit. Large assets are content-addressed and listed in the lockfile.

A package that fails compilation is not installable and cannot be published. Studio shows the refusal with the field and reason.

## Versioning

- Workflow versions are semver. A published version is immutable.
- Breaking changes: a step id removed or renamed, an artifact removed or its schema narrowed, an input made required, a capability added, a setup command added, a package tool removed or renamed, a platform dropped.
- Compatible changes: prompt wording, new optional artifact, new check with a default, new non-breaking step, a new optional setup check.
- `requires.ultra` is a semver range. The app refuses a package that needs a newer runtime.
- `requires.harnesses` is a preference order, not a hard vendor lock. The run manifest records the actual harness and model.
- A project pins `{ id, version, irHash }`. It does not float to `latest` silently.

## Flagship example: HTML-first UI port

This is the author's own method, and the best first workflow:

1. **Brief gate** — the operator provides the screen, audience, and constraints.
2. **HTML sketch agent** — writes a static `index.html` and a `schema.json` for the UI state. It can also open a harness-authored window to show the page while it works.
3. **Preview gate** — renders the HTML in a sandboxed panel at desktop and mobile widths; the reviewer can annotate.
4. **Feature agent** — edits the HTML and schema until the interactions and URLs are right.
5. **Port agent** — reads the approved HTML + schema and writes Expo/React Native code.
6. **Check** — typecheck, lint, and a component snapshot.
7. **Export gate** — approves the diff and writes the final files.

The important part is not the graph drawing. It is that each step has an accepted output, and the reviewer sees the actual HTML, not a description of it.

## What is deliberately out of v1

- Arbitrary JavaScript in `when` conditions.
- Unbounded agent-to-agent chat or a transcript bus.
- A harness registering arbitrary new host tools at runtime. Declared tools are registered by the runtime; that is the v1 boundary.
- Dynamic graph mutation at runtime.
- Fan-out/map/reduce.
- Cloud execution.
- Payments and entitlements.
- Multi-user collaborative editing.
- Arbitrary network access from UI panels.
- Silent auto-install of system dependencies. Consented setup is in v1; a hidden postinstall is not.

These are not rejections. They are deferred until the core loop is trustworthy.
