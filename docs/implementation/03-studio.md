# Studio

Audience: an implementation agent. Read `00-architecture.md` and `02-graph.md`.

Visual contract: the Studio section, `#files-panel`, and `#file-window` in `design/ui/index.html`. Behavior: `readPaths`, `agentDocument`, `loadAgent`, `renderLinks`, `renderMeter`, `addToAgent`, `editWithHarness`, `applyHarnessEdit`, `openFinalForm`, `showVersion` in `design/ui/app.js`. Seed shape: `ULTRA.studio` and `ULTRA.library` in `design/ui/data.js`.

The harness is a CLI session in `run-host`. The UI is a transcript and an input. Do not mount xterm here.

## Contract

Editor

- One column is the agent document. The other is the harness.
- The editor shows prose. Paths under `## Reads` render as links, not as a raw heading the user has to maintain by hand.
- The stored document is prose plus, when there are reads, a `## Reads` block of `- path` lines. Empty reads means prose plus a newline.
- No search shelf. No include checkbox. No bundle cap. The meter is `N tok` with thousands separators. No `/`, no `OVER`, no budget.

Files

- Files opens a panel of project markdown. Full text of the selected file. Actions: Add to agent, Edit with harness, a small path form.
- Add to agent writes `- path` under `## Reads` once. The source file is unchanged. The button becomes "On this agent" and is disabled. It is also disabled when the open version is not a draft.
- The path form: a name without `/` becomes `skills/<name>.md`. A name with `/` gains `.md` if missing. A new path is created with a stub body and selected. An existing path is not overwritten.
- A link click opens a window with the file text and "Edit with harness." Compile opens that same window titled "Final form" and hides Edit.
- Missing file copy is `(this file is not in the project)`. An oversize or symlink refusal shows the reason in that window. The path may still sit under `## Reads`.

Harness

- The picker is the harness id: `zcode`, `codex`, `claude`, `gemini`, `grok`. It labels the session. It does not change the graph.
- Status: `Editing ${target}. Knows agent.md, ${files or "no files yet"}, and memory (${names}).`
- Target is `agent.md` or a project path. "Edit agent.md" returns the target to the agent file.
- Send on a draft tells the CLI to edit only that target. The app reloads the file the CLI wrote. Other files stay as they were.
- Send on a frozen or archived version does not start a write. The transcript says `vN is ${label}. The draft is the file I can write.`
- Memory names are context for the CLI. They are not files on the shelf and they are not in the final form.

Versions

- Draft is editable. Frozen and archived are read-only.
- Publish on a draft stores the document, sets that row's label to `frozen` in place, and appends the next draft with the same text. Publish on a non-draft does nothing.
- A harness turn does not create a version.
- The graph node pins a frozen version by `{ version, hash }`. `hashPromptText` stays.

Final form

- `prose.trim()`, then for each read, in order, `---\n<path>\n\n<body.trim()>`, joined by `\n\n`.
- The `## Reads` block is not copied in again.
- Compile only fills the window. It does not publish and it does not refuse on size.
- When a run starts, `GraphNode.prompt` is this string. There is no `<skills-index>` and no `skillsByNode`.

## Current code

Forge dies. It is a different product: skill ids, pinned/available attach, a 2,000-token budget, and `compilePrompt`.

| Delete or stop calling | Why |
| --- | --- |
| `features/forge/**`, `forge-store.ts` | Library, attach, budget, import-as-skills |
| `shared/forge/compiler.ts` | Truncates to a budget |
| `shared/forge/materialize.ts` | Writes `.agents/skills` into the run workspace |
| `shared/forge/skills.ts`, `contracts/skills.ts` | Skill id blobs, not project paths |
| `components/meter/token-meter.tsx` | `used / budget tok · OVER` |
| `components/prompt/merge-diff.tsx`, `shared/prompt-studio/mock-patcher.ts`, `line-diff.ts` | Patch / ask / accept |
| `skillsByNode` on the run request | Run-host materialize |

Keep from `prompt-store.ts`: version rows, draft vs frozen, `hashPromptText`, `graphStore.setNodePromptRef`. Change publish. Today `freezeDraft` appends a frozen copy and leaves the old row as draft. The contract freezes the selected row in place and appends a new draft.

`PromptEditor` is read-only because the edit path was the patch. The draft is editable. `studio-extensions.ts` already sets `EditorView.editable` and `EditorState.readOnly`.

`countTokens` is `Math.ceil(length / 4)`, empty is 0 (`shared/forge/token-count.ts`). Move that function to `shared/text/token-count.ts` before deleting the forge folder. Display `count.toLocaleString('en-US') + ' tok'`. The prototype's `Math.round` minimum-1 helper is the fixture. The app uses `countTokens`.

Leave the memory screen's 2,000-token compiler until `05-memory.md`. Do not wire Studio to it.

## Modules

```
app/src/shared/studio/document.ts       readPaths, agentDocument, finalForm
app/src/shared/text/token-count.ts
app/src/shared/contracts/prompt.ts      PromptVersion. Drop PatchProposal.
app/src/shared/contracts/project-file.ts
app/src/main/project-files.ts           list / read / write
app/src/renderer/src/stores/studio-store.ts
app/src/renderer/src/features/studio/   studio-view, files-panel, file-window, harness-pane
app/src/renderer/src/components/prompt/prompt-editor.tsx
```

`studio-store` does not import `forgeStore`. One document per version, including `## Reads`. Reads are derived with `readPaths`, not a second array that can drift.

```ts
function readPaths(markdown: string): string[]
function agentDocument(prose: string, reads: string[]): string
function finalForm(prose: string, files: { path: string; text: string }[]): string
```

`readPaths` takes the first `## Reads` heading and the `- <token>` lines until the next `## `.

Raise `PromptVersion.text` `maxLength` from 20_000 to 100_000. `GraphNode.prompt` stays `maxLength: 400_000`. A final form past that fails `Value.Check` at run start. Studio still shows it.

Versions live in `<graph-basename>.studio.json` beside the `.graph` file. Main writes it with the same atomic temp + fsync + rename helper. They travel with the project. They are not in `userData` and they are not inside `CanvasGraph`. The graph node stores only `{ md, promptRef: { version, hash } }`.

## UI

CodeMirror 6, not a textarea. The dependencies are already in `app/package.json` (`@codemirror/view`, `state`, `lang-markdown`).

- The document in the editor is the full agent markdown.
- A `ViewPlugin` finds `## Reads` and marks each `- path` with `Decoration.mark({ class: 'cm-file-link', attributes: { 'data-path': path } })`.
- Click on `data-path` opens the file window. Pass `onOpenPath` through a `Facet` so the plugin does not import the store.
- `RangeSetBuilder` order is document order. Rebuild the set when `docChanged` touches the Reads region.
- A `Compartment` reconfigures `EditorState.readOnly` and `EditorView.editable` when the selected version changes. Do not destroy the `EditorView`.
- Dispatch store text into the view only when it differs, which `PromptEditor` already does.

File bodies render in a `<pre>`. Do not mount a second CodeMirror for them.

Meter: `countTokens(document) + sum(countTokens(body) for each resolved read)`. A missing or refused file adds 0. Debounce the label 150 ms. Do not call `finalForm` on each key.

Harness column: the picker, the status line, the message list, one input. Placeholder `Edit ${target}…`. Sending appends the operator line immediately. The CLI lines append as the session prints text. Strip ANSI for this column. Execution still shows the raw terminal.

## Backend

File IPC (`00-architecture.md` path rules):

- `ultra:project-list` returns at most 200 relative `.md` paths, skipping `node_modules` and symlink components.
- `ultra:project-read` returns `{ path, text }` or `{ path, reason }`.
- `ultra:project-write` creates the stub from the path form and writes harness results. Refuse a symlink. Cap 100_000 bytes. Oversize is a refusal, not a truncate.

Studio session, in `run-host`, one per open draft:

- cwd is the real project. Not the isolated run copy.
- An env CLI route (`ULTRA_LIVE_CLI` / `ULTRA_LIVE_CLI_<AGENT>`) still spawns that command and bracket-pastes, the same way a live node does (`pty-driver.ts`). Do not use the sentinel, `ultra-output.md`, or `ultra_report`.
- With no env route, one write-access turn runs on the installed CLI: `droid` for zcode, `grok` for grok, and `codex`, `claude`, or `gemini` when that binary is on PATH. The transcript gets the reply text once. The target is statted when that turn finishes. A follow-up is another turn. Do not open a PTY for that path.
- The instruction names the target path and includes the agent document, the linked bodies that were successfully read, and the memory `{ name, text }` pairs. Tell the CLI to edit only that file.
- On the paste path, after PTY output has been quiet for the driver's existing ready-gate, stat the target. If mtime or size changed, read it with the same checks and emit `file-changed` with the text. Watch that one path. Do not watch the project tree.
- The renderer replaces the draft document when the target is the agent file, or replaces the open file buffer when the target is a project path. It does not rewrite other files.
- Frozen and archived versions never call start. The refusal transcript is local.
- Graph-run `killAll` does not kill this session. Closing the draft or switching the frozen version ends it.
- If no env route is set and the binary is not on PATH, the transcript says `The route is missing for <agent>. Nothing was written.` Do not fake a file edit.

`compileAuthoredGraph` stops calling `forgeStore.compileForNode`. For each agent it loads the pinned frozen document, asks main for the read bodies, and sets `prompt` to `finalForm(...)`. `nodeWorkspace` stops calling `materializeSkills`. The project files are already in the isolated copy.

Memory context for the prompt is the names and texts the Memory screen has marked for this agent. Until `05-memory.md` lands, pass an empty list. Do not read `memory-store.ts`.

## Libraries

| Use | Why |
| --- | --- |
| CodeMirror 6, already depended | Decorations for links, read-only compartment, markdown language |
| Existing PTY driver | Spawn, bracketed paste, quiet gate, kill. Already isolated from the renderer |
| `countTokens` | Same count the rest of the app uses |

Do not add Monaco, ProseMirror directly, or an LSP. Do not add a diff viewer. The file the CLI wrote is the result.

## Performance

- No `stat` and no IPC on the editor key path. Token counts of linked files are cached at read time.
- One `<pre>` for the selected file, not one editor per row.
- Library bodies are not fields the editor component observes.
- A 100_000 character document is the ceiling. A decoration scan of that size on an edit that touches Reads is cheap. Skip the scan when the edit is outside that region.
- Studio must not subscribe to `ultra:pty:data`. That channel is the Execution byte stream. Studio events are small text notices.

## Tests

The sentences in Contract are the suite. These current tests assert the old product and should be deleted or rewritten, not patched to stay green:

- `app/e2e/forge.spec.ts`, `features/forge/forge-pipeline.test.tsx`, `forge-store.test.ts`, `compiler.test.ts`, `skills.test.ts`
- `app/e2e/studio.spec.ts` — replace patch/generate/diff/accept with the contract sentences
- `prompt-store.test.ts` — drop `requestPatch`. Keep draft, frozen, and `hashPromptText`
- `prompt-editor.test.tsx` — read-only flips with the compartment
- `live-graph.test.ts` — drop `withinBudget` and `skillsByNode`
- `token-meter.test.tsx`, `merge-diff.test.tsx`
- Shell tests that still mention `tab-forge`

Add unit tests for `readPaths`, `agentDocument`, and `finalForm` with the MobX fixture from `design/ui/library/docs/the-gist-of-mobx.md` only as a string fixture, not a network fetch.

## Do not

- Do not restore a search box, a checkbox shelf, or a token cap.
- Do not put memory units on the file list.
- Do not let the harness write a frozen version.
- Do not apply a model patch in the app. The CLI writes the file. The app reads it back.
- Do not mount xterm in Studio.
- Do not decide how a running graph calls another agent.
