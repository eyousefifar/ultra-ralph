# Agent Bus — MCP-based agent interconnection (Phase E)

> Superseded for the product. Who places a call between agents is not decided. Do not implement this bus from the signed-off UI. The run schedule is `docs/implementation/04-runs.md`.

> Research and decisions for connecting agents to each other. Replaces the
> one-way structured-output drop (`ultra-output.md`) with an MCP tool channel
> the run-host brokers, and gives every agent three tools: report its result
> (`ultra_report`), see the roster (`ultra_agents`), and call a sibling
> (`ultra_consult`). Plan context in
> [execution-integration-plan.md](execution-integration-plan.md); transport
> laws in [pty-engine.md](pty-engine.md).

## Why (first principles, 2026-10-11)

The file protocol's real weakness is not the file — it is the ONE-WAY channel:
the model writes `ultra-output.md`, we fail closed on malformed payloads, and
the agent never knows. An MCP tool call fixes the channel and adds the missing
capability in the same move:

- **Structured by construction** — the model emits JSON as tool arguments
  (function calling), not prose we parse out of a file.
- **Round-trip validation** — a bad payload returns `isError` with the reason;
  the agent corrects and re-calls. Impossible with files.
- **Invocation** — the same channel carries agent→agent calls.

Alternatives considered and rejected:
- **Headless orchestration** (`zcode -p --json`, `grok -p`): deterministic, but
  discards the interactive TUI — the cockpit IS the product. Stays the
  unattended escape hatch (Phase D).
- **Shared-filesystem blackboard**: no registration needed, but no blocking,
  no discovery, and prompt-borne conventions — the fragility we are removing.
- **A2A protocol**: purpose-built but none of these CLIs speak it; HTTP+agent
  cards are overkill for local orchestration.
- **Each CLI's native subagents** (zcode has Task/subagents): same-harness
  only, invisible to the graph, unbudgeted, unkillable from the cockpit. The
  bus exists precisely to make cross-harness calls observable.

## Verified harness capability matrix (2026-10-11, LIVE-VERIFIED)

| Harness | MCP registration point | Per-node isolation | Bus status |
|---|---|---|---|
| zcode 0.16.9 | **`<workspace>/.zcode/config.json`** with `{mcp:{servers:{...}}}` — project config, verified live (the CLI connected to the bridge and completed tool calls) | YES — written into the node workspace | **SHIPPED & LIVE-VERIFIED** (E2/E3). The global `~/.zcode/cli/setting.json` `mcp.servers` schema exists in the bundle but is NOT honored at runtime; `.mcp.json` (claude-compat) is ignored too. No global mutation anywhere. |
| grok | `[mcp_servers.<name>]` in `.grok/config.toml`, PROJECT-scoped (cwd → git root; `~/.grok/README.md`) | YES — written into the node workspace | **SHIPPED** (E4). `tool_timeout_sec = 1800` mandatory (default 60 s kills consults); `startup_timeout_sec = 60` |
| codex | `[mcp_servers]` in per-node `CODEX_HOME/config.toml` | YES (Phase D already plans per-node CODEX_HOME) | later pass |
| claude | `--mcp-config <file>` or `.mcp.json` in cwd | YES | later pass |
| gemini | `.gemini/settings.json` `mcpServers` in workspace | YES | later pass |

zcode names MCP tools `mcp__ultra-ralph__ultra_report` etc.; its project
config merges with settings and supports the same server schema
(`{type:"stdio",command,args?,cwd?,env?,enabled?,timeoutMs?}`). Consult
workspaces additionally set `permission.mode: "yolo"` in the same file — they
are unattended by construction (the caller is blocked on the tool call; nobody
answers their dialogs), mirroring codex's planned `approval_policy = "never"`.
Scheduled nodes stay interactive: the operator answers permission dialogs from
the Execution tab, exactly like today.

Key mechanism: per-run socket + token + node id ride the **PTY environment**
(`ULTRA_BUS_SOCKET/TOKEN/NODE/ROLE/TOOLS/REF`), inherited by the bridge through
the CLI. Config files stay static and secret-free. The bridge runs the
**Electron binary as plain node** (`ELECTRON_RUN_AS_NODE=1`) — no dependency on
the system `node` (which on this machine is a bun shim).

## Architecture

```
renderer ── ultra:event ── main (relay) ── run-host utility process
                                            ├─ run-engine (unchanged spine; owns every seq)
                                            ├─ pty-registry (agent PTYs + consult PTYs)
                                            └─ BUS BROKER (bus/broker.ts, per-run UDS)
                                                 ↑ stdio (MCP JSON-RPC)   ↑ hello{token,node,role,ref}
                                           resources/ultra-mcp-bridge.cjs
                                           (spawned by each harness as its "ultra-ralph" MCP server)
```

Modules: `bus/broker.ts` (UDS server, hello law, tool dispatch, circuit
breaker), `bus/consult.ts` (consult lifecycle + caps), `bus/hub.ts` (report
registry, first-report-wins), `bus/harness-config.ts` (bridge path, bus env,
zcode/grok injectors), `bus/live.ts` (per-run wiring, fails soft),
`resources/ultra-mcp-bridge.cjs` (dependency-free CJS bridge).

## Locked decisions

1. **Consult-bus model for v1.** The engine keeps driving the graph spine
   deterministically (topo order, payload joins, replay). Agents get tools;
   they do not get the scheduler. Orchestrator-mode (`on-call` nodes,
   `ultra_delegate`) is the next round's centerpiece, not a v1 feature.
2. **The broker is the authority; the bridge is a dumb pipe.** The bridge
   validates nothing and decides almost nothing (it filters its advertised
   tools by env as a client-side courtesy). Token, roster membership, role
   scoping, caps and payload validation are all server-side.
3. **Depth law by construction.** Consult segments run with role `consult`:
   the bridge advertises only `ultra_report`, AND the broker refuses
   `ultra_consult` on consult connections. Recursion is impossible even if a
   harness tampers with its env.
4. **Report-first settling.** A node settles when `ultra_report` arrives (bus
   payload wins), with the file + exit/sentinel rules as the fail-closed
   fallback. For `json` output ports, `data` becomes the downstream payload;
   otherwise `summary` is. Consult reports do not emit `node-report` — they
   travel inside the consult tool result.
5. **Engine owns every sequence.** Broker events (`node-report`,
   `node-consult`) enter the SAME dense-seq stream via `engine.emitExternal`
   — no second sequence space, the renderer's run-fencing stays intact.
   External admission works through the cancel grace window (teardown must
   render) and never after settle.
6. **Consult = ephemeral sibling session.** Own scratch workspace (project
   seeded, target's skills materialized, permissions auto-approved), own PTY
   (visible in the Execution tab; reaped with a graceful kill once its result
   resolves — sessions stay replayable), result file written into the CALLER's
   workspace (`consult-<id>.md`). It consumes none of the target's scheduled
   run and contributes nothing to the graph payload flow. Caps: 1 per caller,
   2 concurrent per run, 24 total per run, 15 min default timeout.
7. **Fails soft, always.** Bridge unresolvable, registration refused, broker
   socket failure — the run proceeds file-only. The bus is an upgrade, never
   a gate.
8. **No global config mutation.** Every registration is project-scoped into
   the throwaway node workspace (zcode `.zcode/config.json`, grok
   `.grok/config.toml`). A bridge without `ULTRA_BUS_*` env serves zero tools
   (personal-session no-op law) and no user-owned file is ever touched.
9. **Circuit breaker per connection**: five consecutive internal errors →
   every further call answers with a fast `isError` ("use the file protocol").
   A failing bus must degrade, never wedge a harness turn. Every tool call
   has a broker-side deadline; the bridge adds a watchdog above it.

## Live verification (2026-10-11, real zcode 0.16.9)

`src/run-host/bus/live-verify.test.ts` (gated behind `ULTRA_LIVE_ZCODE=1`,
transcript at `/tmp/bus-live-transcript.log`):

- **E2 — report settles the node** (~15 s): real zcode TUI → project-config
  registration → bridge → broker → `ultra_report("BUS VERIFY OK",
  {ok:true})` → hub → driver settle, payload = report summary. No
  `ultra-output.md` involved.
- **E3 — agent-to-agent consult** (~45 s): caller ran `ultra_agents`,
  `ultra_consult(node-b, "Reply PONG")`; node-b spawned in a yolo consult
  workspace, reported through the bus; consult returned summary + result
  file in the caller's workspace; caller's `ultra_report` carried PONG.
- Test shims (product does this interactively): a registry-level watcher
  answers permission dialogs with the first option, and the transcript sink
  attaches every session.

## Milestones

- **E1 — bus core (SHIPPED)**: bridge, broker, hub, consult manager,
  harness-config, `bus.ts`/`run.ts` contracts, `emitExternal`, wiring in
  `bus/live.ts` + `run-host/main.ts`. Protocol-law tests: broker (raw-socket
  hello/caps/depth/dup-report/circuit), bridge (REAL process: no-op law, lazy
  connect, end-to-end forward), consult (caps/events/result file), harness
  config (idempotent registrations), engine external emission.
- **E2 — zcode vertical (SHIPPED, LIVE-VERIFIED)**: report settle end-to-end
  with real zcode.
- **E3 — consult + renderer (live-verified; renderer in flight)**:
  node-consult events on the timeline, consult PTYs in the Execution tab,
  e2e with a scripted MCP-speaking fake harness through the real bridge.
- **E4 — grok (report LIVE-VERIFIED, consult open)**: project-scoped
  `.grok/config.toml` in node workspaces. Verified live (~70 s): folder-trust
  dialog ("Yes, proceed **y**"), MCP load, `ultra_report` settle. grok notes:
  its `-p` headless mode skips MCP entirely (verified — useless for the bus);
  scheduled nodes need the folder-trust answer once per node (operator, Execution
  tab); consult segments get `--always-approve`. **Known issue**: grok→grok
  consult hung — the consultee saw the tools and called one, but the result
  never reached the hub in 15 min (`MCP (0/2)` in its spinner; suspected
  per-user MCP-init contention when two grok instances share `~/.grok`).
  zcode→zcode consult is verified; cross-harness consult (zcode↔grok) untested.
- **E5 — gates unlock (cut-line)**: checker nodes report `{score, verdict}` in
  `ultra_report.data`; the engine consumes it as the gate verdict; the blanket
  live-gates refusal is lifted for bus-capable graphs. This resolves the
  "interactive live runs do not support gates" limitation with the SAME
  mechanism the bus introduced — no verdict-line scraping convention needed.

## Risks / open items

- **Two consults, same target**: disambiguated by the hello `ref` (= consultId);
  report keys are `consult:<id>`.
- **Payload size**: consult tool results are capped (8 KB summary) with the
  full text handed over as a workspace file; grok's `max_mcp_output_bytes`
  respected.
- **TUI boot latency**: the bridge answers `initialize` without the broker
  (lazy connect on first call) — MCP init adds ~node startup, not a broker
  round-trip. grok's documented MCP-init lag is unaffected.
- **v2 (explicitly out of scope)**: `on-call` node execution semantics /
  orchestrator-as-scheduler, `ultra_delegate`, async task tools (spawn/wait),
  depth > 1, graph call-tree overlay, shared memory/blackboard, non-localhost
  brokers, per-edge content policy (cross-agent prompt injection is in the
  same trust domain as today's downstream payload pasting — disclosed, not
  yet filtered).
