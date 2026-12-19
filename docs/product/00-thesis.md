# Product thesis

Status: draft for review. Audience: product, design, implementation.

## One sentence

Ultra turns expert procedures into versioned, executable **workflow packages**: a graph of narrow expert steps that exchange typed artifacts, prove their work with checks, and pause for human judgment where taste or risk requires it.

## The problem

General agents are impressive in conversation and unreliable in production. The failure is structural, not just a model-quality problem:

1. **Broad context causes drift.** A general agent receives the task, the repo, the brand, the tools, and twenty past messages. The important rule is buried.
2. **The procedure is implicit.** "Build the landing page" does not say which viewport, which stack, which assets, which checks, or what "done" means.
3. **Success is undefined.** A plausible answer is accepted because there is no executable definition of correctness.
4. **The wrong human is in the loop.** People babysit every token, or they walk away and discover the damage later. Neither is a product.
5. **Nothing is portable.** The knowledge lives in one person's prompt history. It cannot be versioned, tested, reviewed, installed, or sold.

The result: capable tools that require expert supervision to be useful. That is the opposite of leverage.

## The insight

Reliability is an engineering property. It comes from:

- **Decomposition** — one narrow job per step, with one clear output.
- **Contracts** — declared inputs and outputs, not a transcript.
- **Verification** — deterministic checks first, model judgment last.
- **Human gates** — taste, ambiguity, money, and irreversible actions are reviewed by a person.
- **Reproducibility** — pinned workflow versions, tool versions, model choices, and recorded runs.
- **Bounded autonomy** — retries, loops, time, and cost all have ceilings.

A better model improves the ceiling. It does not replace the engineering.

## What we are building

Four layers, one product family:

```text
┌─────────────────────────────────────────────────────────────┐
│  Marketplace (web)      discover · inspect · install · rate  │
├─────────────────────────────────────────────────────────────┤
│  Studio (author)        compose · test · verify · publish    │
├─────────────────────────────────────────────────────────────┤
│  Runner (consumer)      install · run · approve · get output │
├─────────────────────────────────────────────────────────────┤
│  Runtime                steps · artifacts · checks · gates   │
├─────────────────────────────────────────────────────────────┤
│  Workflow package       manifest · prompts · schemas · UI    │
└─────────────────────────────────────────────────────────────┘
```

- **Workflow package** — the portable source of truth. Git-friendly, reviewable, signable.
- **Compiler** — validates the package and produces a deterministic lockfile (the IR).
- **Runtime** — executes the IR in an isolated workspace, records every artifact and event, and can resume.
- **Studio** — where authors compose, test, and publish.
- **Runner** — where users install and run, without seeing harness plumbing.
- **Marketplace** — discovery and distribution, starting as a static registry over signed releases.

## What a workflow actually is

A workflow is a program made of expert steps. Each step has:

- a **role** and a procedure (the expert prompt);
- declared **inputs** (artifacts from earlier steps or the run);
- declared **outputs** (artifacts with a schema and a path);
- **tools** and **capabilities** it may use;
- package **code, setup, and dependencies** when the job needs a real environment;
- **checks** that decide whether the output is acceptable;
- a **retry** policy with check feedback;
- optionally a **human gate** before the next step.

Example: a landing-page workflow.

```text
brief gate ──► design agent ──► HTML build ──► visual check
                                                   │
                                                   ▼
                                            revise loop (max 3)
                                                   │
                                                   ▼
                                            export gate ──► site/
```

Artifacts: `brief.json`, `design.json`, `index.html`, `screenshot.png`, `approval.json`.
Checks: JSON schema, link check, accessibility check, visual diff against a baseline.
Gate: a person approves the rendered page at desktop and mobile widths.

This is not a prompt. It is a small, testable program with a person where judgment matters.

A step is also not a function call. It delegates to a **harness** with its own tools, memory, and judgment. The schema is an acceptance contract checked after the harness acts, not an API type enforced at a call boundary. The runtime bounds the harness with a workspace, a toolset, permissions, time, cost, checks, and gates. It does not pretend the harness is a typed function.

That distinction is why verification is the core of the product, not a nice-to-have. A harness can do the right thing in an unexpected way, or the wrong thing in a plausible way. Only checks and human judgment can tell the difference.

## Why this is different

Most agent products optimize one of three things: the chat, the model, or the automation connector. Ultra optimizes the **unit of reliable work**.

| Common approach | What it misses |
| --- | --- |
| A better general agent | Still broad, still supervised, still not portable |
| A no-code automation builder | Great for APIs, weak for taste-heavy creative and code work |
| A prompt marketplace | Sells text, not verified behavior; no checks, no artifacts, no trust |
| An autonomous swarm | More agents, more drift, harder to debug, expensive |
| A coding-agent IDE | One domain, one user, no distribution layer |

Ultra's bet:

1. **Artifacts over transcripts.** The handoff is a file with a schema, not a conversation.
2. **Checks over vibes.** Every step has an executable definition of acceptable.
3. **Experts over generalists.** A narrow role with the right references beats a broad role with everything.
4. **Gates over supervision.** People review a few decisions, not every token.
5. **Packages over prompts.** A workflow is versioned, tested, signed, and installable.
6. **Domain packs, one runtime.** Code, web, video, motion, and writing share the engine but not the artifacts or checks.
7. **Harness-authored interfaces.** A harness can build a small HTML app at runtime, open it, and react to the person using it. The UI is a tool, not only a predefined screen.

## Personas

### Author

A developer, designer, or technical creative who knows a procedure and wants to encode it. They live in Studio. They care about the graph, the prompts, the checks, the test runs, and the publish flow.

### Operator

A professional or hobbyist who wants the outcome, not the machinery. They live in Runner. They install a workflow, provide inputs, approve gates, and collect outputs. They may never see a terminal.

### Reviewer

Anyone who approves a gate. They need context, a diff or preview, a clear decision, and a way to leave notes. They are the quality mechanism, not a fallback.

### Publisher

An author or team that distributes workflows. They care about versions, compatibility, permissions, licensing, and reputation.

## Non-goals

- **Not a general chatbot.** Chat is a way to build and repair workflows, not the product.
- **Not an autonomous swarm.** No unbounded agent-to-agent chatter. Handoffs are declared artifacts.
- **Not a Zapier clone.** Integrations matter, but the core is expert procedure and verification.
- **Not a model provider.** Ultra routes to harnesses and models; it does not train them.
- **Not a cloud IDE.** Local-first is the default. Cloud execution is an optional reproducibility layer.
- **Not a no-code tool for everything.** Authors can write files and checks. The consumer experience is no-code; the author experience is pro-code.

## Principles

1. **The artifact is the interface.** If a step matters, it produces a named, typed output.
2. **The prompt is compiled, not accumulated.** Each step sees its procedure, its declared inputs, and its acceptance criteria. Not the run's whole history.
3. **Delegation, not RPC.** A step is a harness with agency. Schemas are acceptance contracts, not function signatures.
4. **Every step is verifiable.** At least one deterministic check; model judges are explicit and advisory unless configured otherwise.
5. **Gates are first-class steps.** They have inputs, outputs, UI, and audit history.
6. **Autonomy is bounded.** Retries, loops, time, cost, and fan-out all have limits.
7. **The graph is an authoring view.** Consumers see a run checklist or wizard, not a node canvas.
8. **Local-first, cloud-optional.** The user's files and keys stay on the user's machine by default.
9. **Package everything.** Prompts, schemas, checks, UI, code, setup, assets, and capabilities travel together.
10. **Version and sign.** A workflow release is immutable and verifiable.
11. **A workflow can be inspected.** No hidden prompt, no opaque binary, no unlisted network call.
12. **The UI can be generated.** A harness may build a visual interface at runtime; the host sandboxes it and mediates every capability.

## Success metrics

Early:

- Time from install to first successful run.
- Workflow completion rate (run reaches `done`).
- Check pass rate on first attempt, and after retry.
- Gate edit rate (how often a reviewer changes the output).
- Author publish rate after a successful local run.
- Rerun rate (does the output get used?).

Later:

- Install-to-run conversion by workflow.
- Retention of operators and authors.
- Marketplace paid conversion (only after trust exists).
- Share of runs that finish without an operator rescue.

## What changes in the current app

The current Electron app already has the hard parts of a local cockpit: sandboxed renderer, typed IPC, harness adapters, PTY/terminal, isolated workspace, Studio editor, persistence, and Memory.

What must change:

| Current | Target |
| --- | --- |
| A run is a linear list of agents | A run is a workflow graph with typed steps |
| No agent-to-agent handoff | Declared artifact handoff only |
| Completion is the harness exit | Completion is validated outputs + checks |
| Live means a visible TUI the operator quits | Headless by default; TUI is a debug view |
| Graph nodes are all agents | Steps can be agents, tools, checks, or gates |
| Harnesses only produce text | Harnesses produce artifacts, tool calls, and UI windows |
| Packages are prompt bundles | Packages ship code, setup, dependencies, assets, and checks |
| Studio edits one agent document | Studio edits a workflow package |
| No package, lockfile, or registry | Package, compiler, lockfile, signed releases |
| No verification | Checks, retries, budgets, run manifests |
| No consumer mode | Runner mode with install, run, gates, outputs |

The existing `.graph` v2 format can survive as a compatibility subset: agent steps with a linear order. New work should be additive until the workflow runtime passes the same gate.
