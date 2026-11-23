# Chat

Audience: an implementation agent. Read `00-architecture.md` first. Visual contract: `#view-chat` in `design/ui/index.html` and the `.chat-*` rules in `design/ui/styles.css`. Do not edit `design/ui/`.

Chat is the surface that builds a workflow by conversation. The design file `design/ui/chat.js` is scripted and is not the brain. Electron runs one harness turn. The CLI does not write the project. The renderer applies a JSON plan through the graph store, Studio documents, and `ultra:project-write`.

## Product

- Rail and palette: Chat, Graph, Timeline, Execution, Studio, Memory. First surface on load stays Graph.
- Chat glyph is the speech bubble in the design rail. Labels stay visible. Rail stays 64px. `aria-current` on the active button.
- One surface is mounted. `ShellLayout` stays a plain component. Navigation stays React state.
- Layout: 232px thread sidebar, map of what the assistant sees, centered column `min(720px, 100% - 48px)`, composer. Empty thread shows the four design suggestions. Enter sends. Shift+Enter is a newline. Send becomes Stop while a turn is in flight.
- Sidebar: open graph basename, New chat, filter, thread list, note “Deleting a chat keeps the graph.”
- Map: agent count, memory connected or not, last run phase.
- A reply is one short paragraph, then one work card per write. A card opens that node on the graph, or opens the Studio file window. Follow chips send their sentence.
- Footnote: “Changes land on this graph. Undo puts the canvas back.”
- Composer harness select: `zcode`, `codex`, `claude`, `gemini`, `grok`. Default `grok`. That select is the model that answers. New agents use a harness named in the message, otherwise this select.
- Pins are agents or project files. They are hints in the prompt. They do not grant a new permission.
- “Run it”, “start the run”, “run the graph”, and “run this” do not open review and do not start a run. The reply says Run stays on the title bar. Write nothing.
- Stop during a turn writes nothing.
- Deleting a thread does not change the graph.

## Rules the plan must keep

- A turn adds at most 8 agents. Graph caps stay 40 nodes and 80 edges.
- Purpose is at most 240 characters. Markdown uses the existing 100_000 byte cap. Refuse the write. Do not truncate.
- Do not move cards that were already on the canvas. New row `y` is max existing y + 150. `x` starts at 12 and steps 200. An empty canvas starts at y = 80.
- New markdown names are free. `draft.md` taken means `draft-2.md`. Do not write a path that is already another node’s `md`.
- Neighbor edges only between consecutive agents created in this turn. Existing edges stay.
- Clear the canvas only when the plan says `clear` (the person asked to start over, replace, or clear). Same undo step as the new structure.
- An edge only registers two agents. Procedures stay inside the file. They do not tell an agent to call the next agent or to paste a transcript into the next prompt.
- Do not write an existing file under `skills/`. A skill is adapted into a procedure step.
- A doc is `docs/<slug>.md` and is listed under `## Reads` on that one agent. Use `agentDocument` from `app/src/shared/studio/document.ts`.
- Put the agent body on that node’s Studio draft, publish it, and pin `promptRef` via `graphStore.setNodePromptRef`. `agentRunPrompt` in `app/src/shared/run-host/agent-prompt.ts` uses that frozen pin. Without the pin, a run prompt is only the filename.

## Turn

Channel `ultra:chat-turn`. TypeBox on every payload. Not the Studio session in `studio-session.ts`. Not a graph-run PTY. A run’s `killAll` does not abort this turn. Stop aborts this turn only.

`run-host` calls `resolveAgentRoute`.

- `missing`: tell the renderer the harness is not installed. Write nothing.
- `harness` for grok: one `grok --prompt-file` turn with `--json-schema` set to the plan object, `--max-turns 1`, and `--permission-mode dontAsk`. Working directory is a temp dir, not the project. The agent session is not used. That session looks the schema up, read access cancels the tool, and the turn ends as a sentence with nothing written.
- `harness` for every other agent: `runHarnessTurn` with `access: 'read'`, working directory a temp dir, not the project. The prompt is the schema, the rules, a bounded snapshot, the pins, the recent thread, and the user text.
- `pty` (the `ULTRA_LIVE_CLI_*` override tests already use): spawn that command and args once, pass the prompt on stdin, collect stdout until exit. Do not paste through the Studio PTY dispatcher and do not watch a target file. This is how the Playwright fake returns a plan.

The reply is one JSON object:

```ts
{
  reply: string
  clear?: boolean
  agents?: { label: string, purpose: string, body: string, harness?: 'zcode' | 'codex' | 'claude' | 'gemini' | 'grok' }[]
  docs?: { path: string, body: string, label: string }[]
  follows?: string[]
}
```

`agents` max 8, `docs` max 4, `follows` max 3, `reply` max 2_000, each body max 100_000. Additional properties are refused. If the text is not that object, show the text as a read-only answer and write nothing. Do not stream JSON into the bubble. Status while waiting is local: “Laying down the workflow…”, “Starting over…”, “Rewriting the agent…”, “Adding the doc…”, otherwise “Reading the graph…”.

Snapshot in the prompt, bounded: graph name, each node’s id, label, harness, model, md, purpose, edges, order, whether memory is connected, up to 36 fact names, last run phase, pin text, and the recent thread. No vectors. No PTY bytes.

## Apply

New renderer module. Do not add lines to `graph-store.ts` (ratchet ceiling 249), `run-store.ts`, or `run-engine.ts`.

One batch:

1. Capture the canvas (`capture` in `graph-history.ts`).
2. Set `graphStore.applying` so `addNode`, `connect`, and `setPurpose` do not push their own history entries.
3. Clear only when `clear` is true.
4. Match an existing label to rewrite that node in place. A new label is a new node at the next free row, with a free md name.
5. Connect consecutive new ids only.
6. Write markdown through `ultra:project-write`.
7. Draft, `publish()`, pin `promptRef`.
8. Push the captured canvas once, then clear `applying`.

A rewrite changes that agent’s purpose and markdown only. Other files stay.

## Undo and threads

The chat Undo button stores the previous text of each path that turn wrote, and the history depth (`past.length`) after the batch. The button works only while `past.length` is still that depth. It runs one graph undo and writes the previous bodies back. A path that did not exist is removed by `deleteMarkdown`: regular `.md` file, no symlink, realpath stays under the project. Chat undo is the only caller. Redo does not bring the button back. Do not intercept ⌘Z.

Threads persist as `<graph-basename>.chat.json` beside the graph, same destination checks as `studioDestination` in `app/src/main/studio-file.ts`. Not a field on `CanvasGraph`. Cap the file at 200_000 bytes. Missing or invalid JSON starts as one empty thread.

## Notes to update

- `00-architecture.md` and `01-shell.md`: rail and palette include Chat first. Load stays Graph. No Forge. No System. No Prototype bar.
- Do not edit `design/ui/`.

## Tests

- Unit: plan accept and reject. One history step. Old positions stay. Free filename. Reads on one agent. An existing `skills/` file is not written. Frozen pin makes `agentRunPrompt` return the procedure.
- Unit: undo restores the canvas and the previous markdown. `deleteMarkdown` refuses a path outside the project.
- Unit: rail and palette include Chat. First surface is Graph.
- Playwright: `ULTRA_LIVE_CLI_GROK` points at a script that prints one scaffold plan. Cards show. Graph shows the new agents. Undo removes them. “Run it” does not open review.
- No live model call in the gate.
