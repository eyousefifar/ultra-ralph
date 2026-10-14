import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BUS_TOOL_REPORT } from '../../shared/contracts/bus'
import type { EmitInput } from '../../shared/run-host/run-engine-types'
import type { LiveRoute } from '../live-routing'
import type { createPtyRegistry, PtySpawnSpec } from '../pty-registry'
import { createPtyDriver } from '../pty-driver'
import { seedIsolatedWorkspace } from '../project-workspace'
import { materializeSkills } from '../../shared/forge/materialize'
import type { SkillSpecT } from '../../shared/contracts/skills'
import { createBusBroker, type BusRosterEntry } from './broker'
import { createBusHub } from './hub'
import { createConsultManager, type ConsultManager, type ConsultSegmentRequest, type ConsultSegmentResult } from './consult'
import { busEnvFor, ensureGrokBusConfig, ensureZcodeBusConfig, resolveBridgePath } from './harness-config'

/**
 * Per-run agent-bus lifecycle (docs/platform/agent-bus.md, E1/E3): the glue
 * between a live run and the broker — bridge path resolution, harness
 * registration, the consult segment spawner, and teardown. Everything here
 * FAILS SOFT: any bus setup problem degrades the run to the file protocol
 * (the bus is an upgrade, never a gate). Extracted from run-host/main.ts to
 * keep the host entry readable; the transport itself lives in broker.ts.
 */

type PtyRegistry = ReturnType<typeof createPtyRegistry>

export interface LiveBusDeps {
  runId: string
  env: Record<string, string | undefined>
  projectRoot: string
  /** Root under which consult scratch workspaces are created (swept at settle). */
  wsRoot: string
  manifestRoot: string
  skillsByNode: Record<string, SkillSpecT[]>
  registry: PtyRegistry
  agentOf: (nodeId: string) => string
  routeFor: (nodeId: string) => LiveRoute | null
  statusOf: (nodeId: string) => string
  /** Compiled-prompt preview for the roster (role visibility for agents). */
  roleOf: (nodeId: string) => string
  labelOf: (nodeId: string) => string
  /** Every agent node id on the graph — roster + consult targets. */
  agentNodeIds: string[]
  /** The engine's external admission path — wired as soon as the engine exists. */
  emitExternal(event: EmitInput): boolean
  /** Aborts with the run: pending consult tool calls wake, server closes. */
  signal: AbortSignal
}

export interface LiveBus {
  /** Null when the bridge is unavailable — callers must skip bus wiring. */
  readonly available: boolean
  readonly socketPath: string
  readonly token: string
  readonly hub: ReturnType<typeof createBusHub>
  readonly consults: ConsultManager
  readonly broker: ReturnType<typeof createBusBroker>
  /** Whether a node's harness has the bus registered (bus env + prompt suffix). */
  nodeEnabled(nodeId: string): boolean
  /** The ULTRA_BUS_* env for a bus-enabled node's PTY. */
  agentEnv(nodeId: string): Record<string, string>
  /** Called by the workspace factory right after a node workspace is seeded. */
  attachWorkspace(nodeId: string, dir: string): void
  start(): Promise<void>
  stop(): Promise<void>
}

export function createLiveBus(deps: LiveBusDeps): LiveBus {
  const busRoot = path.join(os.tmpdir(), `ultra-bus-${deps.runId.slice(4)}`)
  const socketPath = path.join(busRoot, 'bus.sock')
  const token = crypto.randomBytes(24).toString('hex')
  let bridgePath = ''
  try {
    bridgePath = resolveBridgePath(deps.env)
  } catch {
    bridgePath = ''
  }

  const hub = createBusHub()
  /** Nodes whose harness actually has the bus registered — only they get the
   *  bus env + prompt suffix (a lying suffix would send the harness hunting
   *  for tools it does not have). */
  const busOkNodes = new Set<string>()
  const wsByNode = new Map<string, string>()

  const busOkFor = (workspace: string): boolean => {
    // Both injectors are project-scoped into the throwaway workspace — no
    // global config is ever touched (agent-bus.md, verified 2026-10-11).
    return ensureZcodeBusConfig({ workspace, bridgePath, execPath: process.execPath }).ok
  }

  /** Consult workspaces are unattended by construction (the caller is blocked
   *  on the tool call — nobody answers this PTY's dialogs), so permissions are
   *  auto-approved in the throwaway config. Same rationale as codex's
   *  `approval_policy = "never"` for unattended nodes. */
  const consultOkFor = (workspace: string): boolean => {
    return ensureZcodeBusConfig({ workspace, bridgePath, execPath: process.execPath, permissionMode: 'yolo' }).ok
  }

  const runConsultSegment = async (segReq: ConsultSegmentRequest): Promise<ConsultSegmentResult> => {
    const route = deps.routeFor(segReq.nodeId)
    if (!route) throw new Error(`no CLI configured for consult target "${segReq.nodeId}"`)
    // Consult segments are unattended (the caller is blocked on the tool call):
    // zcode gets permission yolo in its workspace config; grok gets
    // --always-approve. Scheduled nodes stay interactive.
    const args = deps.agentOf(segReq.nodeId) === 'grok' ? [...route.args, '--always-approve'] : route.args
    const parent = fs.mkdtempSync(path.join(deps.wsRoot, 'c-'))
    const dir = fs.mkdtempSync(path.join(parent, 'w-'))
    seedIsolatedWorkspace(deps.projectRoot, dir)
    const targetAgent = deps.agentOf(segReq.nodeId)
    const attached = deps.skillsByNode[segReq.nodeId] ?? []
    if (attached.length > 0) {
      materializeSkills(dir, attached, { manifestDir: path.join(deps.manifestRoot, `bus-${segReq.consultId}`) })
    }
    if (targetAgent === 'zcode') {
      consultOkFor(dir)
    } else if (targetAgent === 'grok') {
      ensureGrokBusConfig({ workspace: dir, bridgePath, execPath: process.execPath })
    }
    let settleSegment: (r: ConsultSegmentResult | null) => void = () => {}
    const settled = new Promise<ConsultSegmentResult | null>((resolve) => {
      settleSegment = resolve
    })
    let consultSessionId: string | null = null
    const inner = createPtyDriver({
      registry: deps.registry,
      runId: deps.runId,
      agent: targetAgent,
      command: route.command,
      args,
      prompts: () => segReq.prompt,
      workspaces: () => dir,
      timeoutMs: segReq.timeoutMs,
      env: busEnvFor({
        socketPath,
        token,
        nodeId: segReq.nodeId,
        role: 'consult',
        tools: [BUS_TOOL_REPORT],
        ref: segReq.consultId,
      }),
      bus: {
        hub,
        key: () => segReq.busKey,
        silent: true,
        onSession: (sessionId) => {
          consultSessionId = sessionId
          segReq.onSpawned(sessionId)
        },
        onSettled: (_nodeId, payload) => {
          settleSegment(payload === null
            ? null
            : {
                summary: payload.summary,
                ...(payload.data !== undefined ? { data: payload.data } : {}),
                full: payload.full,
                via: payload.via,
              })
        },
      },
    })
    void inner
      .runNode(() => {}, segReq.signal, segReq.nodeId, 1, [])
      .catch(() => settleSegment(null))
    const result = await settled
    // The consult TUI does not exit on its own — once the result is in (or the
    // segment failed), the ephemeral PTY is reaped. Sessions stay replayable.
    // Deferred a beat: the broker's tool reply may still be in flight to the
    // bridge when the hub resolves, and killing the group first would sever it.
    if (consultSessionId !== null) {
      const doomed = consultSessionId
      setTimeout(() => deps.registry.kill(doomed), 500)
    }
    if (result === null) throw new Error('consult ended without a report')
    return result
  }

  const consults = createConsultManager({
    runId: deps.runId,
    segment: runConsultSegment,
    callerWorkspace: (nodeId) => {
      const dir = wsByNode.get(nodeId)
      if (dir === undefined) throw new Error(`caller workspace missing for "${nodeId}"`)
      return dir
    },
    emitExternal: deps.emitExternal,
  })

  const roster = (): { agents: BusRosterEntry[]; known: Set<string> } => ({
    agents: deps.agentNodeIds.map((id) => ({
      id,
      label: deps.labelOf(id),
      agent: deps.agentOf(id),
      status: deps.statusOf(id),
      role: deps.roleOf(id),
    })),
    known: new Set(deps.agentNodeIds),
  })

  const broker = createBusBroker({ socketPath, token, roster, hub, consults, emitExternal: deps.emitExternal, signal: deps.signal })

  return {
    available: bridgePath !== '',
    socketPath,
    token,
    hub,
    consults,
    broker,
    nodeEnabled(nodeId) {
      return busOkNodes.has(nodeId)
    },
    agentEnv(nodeId) {
      return busEnvFor({ socketPath, token, nodeId, role: 'agent' })
    },
    attachWorkspace(nodeId, dir) {
      wsByNode.set(nodeId, dir)
      if (bridgePath === '') return
      const agent = deps.agentOf(nodeId)
      if (agent === 'zcode' && busOkFor(dir)) busOkNodes.add(nodeId)
      if (agent === 'grok' && ensureGrokBusConfig({ workspace: dir, bridgePath, execPath: process.execPath }).ok) {
        busOkNodes.add(nodeId)
      }
    },
    async start() {
      if (bridgePath === '') return
      await broker.start()
    },
    async stop() {
      if (bridgePath === '') return
      await broker.stop()
      try {
        fs.rmSync(busRoot, { recursive: true, force: true })
      } catch {
        /* best effort */
      }
    },
  }
}

export type { PtySpawnSpec }
