# Shell

Audience: an implementation agent. Read `00-architecture.md` first.

Visual contract: `design/ui/index.html` (`.titlebar`, `.rail`, `#palette`) and `design/ui/styles.css` (`.app`, `.titlebar`, `.rail`, `.palette`, theme tokens). Behavior: `go`, `applyTheme`, `openPalette`, `setPhase`, `openReview` in `design/ui/app.js`.

Do not ship the `.proto` strip.

## Contract

Navigation

- The rail lists Chat, Graph, Timeline, Execution, Studio, Memory, in that order, each with the prototype glyph and a visible label. Chat is `06-chat.md`.
- One surface is mounted. The first surface is Graph.
- The active rail button has `aria-current="true"`. There is no second tab strip in the title bar.
- There is no Forge control and no System control. System must not replace the title bar and the rail.
- Execution shows a 6px green dot while any run row has status `running`, including a mock run.

Title bar

- Left: graph mark, the text "Ultra Ralph", the open graph's basename (the prototype fixture shows `content-pipeline.graph`), then the project control.
- Right: Search with `⌘K`, Light / Dark / Auto, one run control. No token count. No dollar cost.
- The bar is 52px. The rail column is 64px. The app rail today is `w-14` (56px). Change it.
- Search opens the palette. Meta+K and Ctrl+K toggle it. Escape and the dim layer close it.
- Theme labels are Light, Dark, Auto. Stored choice stays `cupertino | midnight | system`. Resolved `data-theme` stays `cupertino | midnight`. Paint stays Cupertino `#f5f5f7` / `#1e3a5f` and Midnight `#0d1220` / `#7a96e8`.
- The project control is a menu. Choosing an entry runs the existing native picker or opens a graph. It does not invent a second project store.
- The run control reads Stop while a run is in progress, Review while review is open, otherwise Run. It does not read "Run ▶" or "Cancel".
- Run click: if running, cancel the run. If review is open, go to Graph and leave the approval checkbox as it is. Otherwise go to Graph and open review.
- Palette rows: Chat, then the other surfaces, then "Open run review". No "Run" row. Filter is a case-insensitive substring. Enter activates the first visible row.
- Escape order: palette, then review (restore the phase from before review), then the project menu, then graph selection. `02-graph.md` owns the graph part of that chain.

Keep these current behaviors. The prototype has no equivalent.

- Run stays disabled when there is nothing to run (`runStore.canRun`). An empty canvas cannot confirm. See `04-runs.md`.
- Title-bar chips for update, persistence error, start error, and cancelled stay.
- Traffic-light inset and `-webkit-app-region: drag` stay. Controls are `no-drag`.

## Current code

| File | Owns |
| --- | --- |
| `app/src/renderer/src/app/app.tsx` | `ThemeProvider` then `ShellLayout` |
| `app/src/renderer/src/components/theme-provider.tsx` | Choice, `localStorage` `ultra.theme`, `dataset.theme`, native background |
| `app/src/renderer/src/components/shell/shell-layout.tsx` | `active` tab, boot of run channel, PTY, terminal pool, hydrate-then-watch. `active === 'system'` replaces the chrome. |
| `tab-ids.ts` | `TABS` includes forge and system. `TITLE_TABS` drops system only. |
| `icon-rail.tsx` | Icon-only buttons, `data-testid=rail-${id}` |
| `rail-glyph.tsx` | Glyphs. Graph, timeline, execution, studio, memory already match the prototype SVGs. |
| `title-bar.tsx` | Drag region, hardcoded filename, center tablist, readout, Run / Cancel |
| `theme-control.tsx` | Light / Dark / Auto, test ids `theme-light`, `theme-dark`, `theme-system` |
| `command-palette.tsx` | Meta/Ctrl+K, every tab, plus `palette-run` |
| `features/system/system-view.tsx` | Static poster. Delete the view and `system-view.test.tsx`. |
| `styles/globals.css` | Tokens already match. `drag-region` / `no-drag` live here. |

`runStore.start` opens review (`run-review-flow.ts`). `projectStore.label` is the directory basename or "Select project". There is no graph-file field yet.

## UI

`ShellLayout` stays a plain function component. `active` stays `useState`. Do not put navigation in MobX.

```
ShellLayout
  CommandPalette
  TitleBar
    Brand          static
    GraphFileName  observer, open graph basename
    ProjectMenu    observer, projectStore + recent list
    SearchButton   local
    StatusChips    observer, the four notices only
    ThemeControl   context, not a run observer
    RunControl     observer, running / reviewOpen / canRun
  IconRail         props only: active, onNavigate
    ExecutionLiveDot   own observer, inside the Execution button
  main
    ReviewOverlay  own observer. Mounted for the whole review. Hidden unless active === 'graph'
    one of GraphView | TimelineView | ExecutionView | StudioView | MemoryView
```

- `IconRail` does not read `runStore`. The live dot is a child observer.
- `TitleBar` does not call `useTheme` and does not read token or cost getters. Those getters change on usage events.
- Hide review with `hidden` (and the prototype's `[hidden] { display: none !important }` equivalent, a Tailwind `hidden` class). Do not unmount it when leaving Graph, or the approval checkbox resets. Do not leave it visible on other surfaces.
- Palette Escape wins over the review sheet's window Escape listener.
- Boot effect stays: `initRunChannel`, `ptyStore.init`, then `hydratePersistedState` and only afterwards `watchPersistedState`. The xterm pool is lazy: `ExecutionView` calls `getTerminalPool().init()` when the surface mounts, and the run-host ring replays the session bytes.

Project menu contents, since the prototype's three rows are fixture text:

- "Select project" calls `projectStore.select()` (native dialog).
- Recent directories from prefs, at most 8, basename as the label, full path as the accessible name.
- When a project is open, the top-level `*.graph` files in that folder. Choosing one loads it (`02-graph.md`).
- Do not hardcode `~/Codes/content-pipeline` or `~/Codes/ultra-ralph`.

Run control:

| State | Label | Click |
| --- | --- | --- |
| `running` | Stop | `runStore.cancel()` |
| `reviewOpen` | Review | `setActive('graph')` |
| else | Run | `setActive('graph')` then `runStore.start()` |

Disabled when not running and `!canRun`. Stop uses the same `run-button` test id. Do not add a second Cancel button.

Palette placeholder: "Jump to a surface…". "Open run review" navigates to Graph and calls `runStore.start()`.

## Backend

The shell adds no process and no PTY. It reads prefs and the project listing through the channels in `00-architecture.md`.

- `ultra:project-select` stays the only way to choose a directory.
- After a successful select, main prepends the path to `recentProjects` and lists `*.graph`.
- Filename in the title is the basename of `prefs.open.graphFile`, or "No graph" when none is open.

Theme IPC stays: `ultra:appearance-sync`, `ultra:appearance`, `ultra:window-background`. The allowlist is `#f5f5f7` and `#0d1220`.

## Libraries

Keep `cmdk` for the palette, `radix-ui` only where a menu already uses it, `lucide-react` only if a glyph is missing. The five rail glyphs are already inline SVG in `rail-glyph.tsx`. Prefer those over new icon imports. Keep the Tailwind tokens in `globals.css`. Do not add a component library.

## Performance

- A `node-status` event re-renders `RunControl` and `ExecutionLiveDot` only.
- Opening the palette does not re-render the mounted surface. Palette state stays inside `CommandPalette`.
- Do not subscribe the shell to `tokensLabel` or `costLabel` after the readout is gone.

## Delete

- `TITLE_TABS` and the title-bar `role="tablist"`.
- The readout block and any read of `tokensLabel` / `costLabel` in `TitleBar`.
- `forge` and `system` from `TABS`, `Glyph`, `EmptyState`, the rail, and the palette.
- The `active === 'system'` branch and `system-back`.
- `features/system/system-view.tsx` and its test.
- Palette `palette-run`.
- Unmount `ForgeView`. Leave `features/forge/**` for the Studio PR to delete.

## Tests

Keep stable ids: `titlebar`, `titlebar-logo`, `titlebar-name`, `titlebar-filename`, `project-select`, `theme-control`, `theme-light|dark|system`, `icon-rail`, `rail-graph|timeline|execution|studio|memory`, `tab-panel`, `command-palette`, `command-palette-input`, `palette-graph|timeline|execution|studio|memory`, `run-button`, `run-review`.

Retarget:

- `app/e2e/shell.spec.ts` — rail `aria-current`, no `tab-*`, no forge.
- `app/e2e/palette.spec.ts` — Meta+K still opens `palette-studio`. Assert no forge, system, or run row. "Open run review" shows `run-review` on Graph.
- `app/e2e/chrome.spec.ts` — rail width about 64. Drop readout contrast and forge glyph crops. Keep theme and drag-region asserts.
- `app/e2e/frames.spec.ts` — delete the system and forge frames. Keep graph, timeline, studio, memory, review shots, and update them after the chrome matches.
- `title-bar.test.tsx`, `icon-rail.test.tsx`, `command-palette.test.tsx`, `empty-state.test.tsx` — six surfaces, no forge, no system, no readout.
- Every `getByTestId('tab-${id}')` in e2e becomes `rail-${id}`.
- `readout-tokens` / `readout-cost` asserts in `gate.spec.ts` and `mock-run.spec.ts` are deleted, not moved.
- `theme.spec.ts`, `theme-control.test.tsx`, `theme-provider.test.tsx` stay.

`forge.spec.ts` fails closed until the Studio PR removes the feature. Do not add a hidden rail entry to keep it green.

## Do not

- Do not ship the prototype phase buttons.
- Do not put the graph filename in React state that drifts from the file main wrote.
- Do not let the review sheet's Escape handler close review while the palette is open.
