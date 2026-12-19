# Ultra product docs

Status: draft for review. These docs define the product the current Electron app should grow into. They supersede the parts of `docs/implementation/` that assume a linear, no-handoff cockpit.

Read in order:

1. [`00-thesis.md`](00-thesis.md) — the problem, the insight, the product, the non-goals.
2. [`01-workflow-package.md`](01-workflow-package.md) — the portable workflow format and compiler.
3. [`02-runtime.md`](02-runtime.md) — execution, artifacts, checks, gates, isolation, replay.
4. [`03-surfaces-and-marketplace.md`](03-surfaces-and-marketplace.md) — Studio, Runner, Marketplace, publishing, trust.
5. [`04-roadmap.md`](04-roadmap.md) — build order, milestones, acceptance, risks, open decisions.

The short version:

- A workflow is a **versioned program**, not a long prompt. It has steps, artifacts, acceptance contracts, checks, gates, capabilities, and a lockfile.
- A step **delegates to a harness**, not an API. The harness has tools and judgment; schemas and checks accept the result after it acts.
- Reliability comes from **narrow context + verification + human judgment + bounded agency**, not from a better graph drawing.
- A package is also an **environment**: it can ship code, setup, external tool requirements, UI, and assets, all signed together.
- A harness can **generate a UI window at runtime** as a tool: it emits HTML, the app opens it sandboxed, and the person's actions return to the harness.
- The current app is the right shell and harness layer. The run engine is the wrong shape: it must become **headless-first**, artifact-driven, and resumable.
- The marketplace is a distribution layer over a package format. Build the package and runtime first; the registry can start static.

## Glossary

- **Harness** — an agent runtime (Claude Code, Codex, Grok, etc.) with its own tools, model, and judgment. A step delegates to it; it is not an API.
- **Expert** — a tested step template: role, procedure, tools, output acceptance, checks, fixtures.
- **Artifact** — a named, typed output observed after a step. The only handoff.
- **Acceptance contract** — the schema, checks, and criteria applied after the harness acts. Not a function signature.
- **Gate** — a step that pauses for a person and produces an auditable decision artifact.
- **Panel** — package-authored HTML for a gate or run view. Signed with the package.
- **Harness window** — HTML generated at runtime by a harness through the `ui` tool; ephemeral and sandboxed.
- **Package** — the signed unit of distribution: manifest, prompts, schemas, checks, code, setup, assets, UI.
