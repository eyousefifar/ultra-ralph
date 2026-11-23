# Goal anchor

Read this file and `docs/implementation/GOAL-STATE.md` before any other action on every turn, including the turn after a compaction. The state file wins over chat memory. If they disagree with this anchor, this anchor wins. If this anchor disagrees with `00-architecture.md`, `00-architecture.md` wins.

## Product lock

- UI contract: `design/ui/`. Do not edit `design/ui/`.
- Notes: `00-architecture.md`, `01-shell.md`, `02-graph.md`, `03-studio.md`, `04-runs.md`, `05-memory.md`.
- Rail: Graph, Timeline, Execution, Studio, Memory. No Forge. No System. No Prototype bar.
- A node is an agent markdown file. Edges are unlabeled. Who places a call is not decided. Do not pipe one agent's output into the next. Do not add a bus tool.
- No token budget, no title-bar tok or cost, no `ultra-output.md`, no `@@ULTRA:DONE@@`.
- Graph file lives in the project. Studio writes through a harness CLI. Memory is SQLite in `memory-host`.
- Keep Electron, React 19, MobX, Tailwind, TypeBox, xyflow 12, xterm 6, node-pty in `run-host`.
- Do not commit. Do not push. Do not open a PR.

## Order

One slice at a time. Do not start the next slice until the current slice's `evidence` in the state file is `pass`.

1. `shell` — `01-shell.md`
2. `graph` — `02-graph.md`
3. `studio` — `03-studio.md`
4. `runs` — `04-runs.md`
5. `memory` — `05-memory.md`
6. `finish` — full `npm run verify`

## Subagents

The parent orchestrates. The parent does not edit `app/` itself.

- One implementer at a time, shared workspace, not a worktree. Two writers will collide.
- Then one read-only reviewer. The reviewer does not edit files. The reviewer was not the implementer.
- Put the whole slice doc path, this anchor path, the state path, and "do not edit design/ui" in every implementer prompt.
- Resume a failed implementer with `resume_from`. Do not spawn a second implementer for the same slice.
- Record the subagent id in the state file before you wait for it.

## Slice pass rule

A slice is `pass` only when the state file quotes a command the parent ran and its exit code. A subagent's claim that tests passed is not evidence. The parent re-runs the slice command.

| Slice | Parent re-runs |
| --- | --- |
| shell, graph, studio, runs, memory | `cd app && npm run typecheck && npm run test:unit` |
| finish | `cd app && npm run verify` |

Use real Node, not Bun. From `app/`: the `verify` script is typecheck, ratchet, unit, build, and source e2e.

## Done

Claim the goal complete only when all of these are in the state file as `pass`, with the command output the parent just produced:

- Every slice, including `finish`, is `pass`.
- `git diff -- design/ui` is empty.
- `git diff --stat -- app docs/implementation README.md` is recorded.
- The reviewer for `finish` says pass.

Until then, write the gap into the state file and continue the current slice.

## Reseed

If the session todo list is missing or does not match the state file, rebuild it from the Todos section before any edit. Mark done only the boxes that are `[x]` in the state file.
