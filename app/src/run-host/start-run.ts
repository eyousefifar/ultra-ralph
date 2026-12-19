import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Value } from '@sinclair/typebox/value'
import { CanvasGraph, canvasGraphRefusal, type CanvasGraphT } from '../shared/contracts/graph'
import { RunEvent } from '../shared/contracts/run'
import { StudioFile, type StudioFileT } from '../shared/contracts/studio'
import type { StartRunRequestT } from '../shared/contracts/protocol'
import { agentRunPrompt } from '../shared/run-host/agent-prompt'
import { framesFor, loadMockScript } from '../shared/run-host/mock-script'
import { createRunEngine, type RunEngine } from '../shared/run-host/run-engine'
import { readMarkdown } from '../shared/studio/project-files'
import { createLiveDriver } from './harness/live-driver'
import { resolveLivePtyRoute, type RouteEnv } from './live-routing'
import type { createPtyRegistry } from './pty-registry'
import { seedIsolatedWorkspace } from './project-workspace'

type Registry = ReturnType<typeof createPtyRegistry>

function safeGraphName(name: string): boolean {
  if (name.length < 1 || name.length > 255) return false
  if (name.includes('/') || name.includes('\\') || name.includes('\0')) return false
  if (name === '.' || name === '..') return false
  return name.toLowerCase().endsWith('.graph')
}

function readCanvas(root: string, graphFile: string): CanvasGraphT | string {
  if (!safeGraphName(graphFile)) return 'graph file is not in the project'
  const full = path.join(root, graphFile)
  let text: string
  try {
    const stat = fs.lstatSync(full)
    if (stat.isSymbolicLink() || !stat.isFile()) return 'graph file is not a regular file'
    text = fs.readFileSync(full, 'utf8')
  } catch {
    return 'graph file is not in the project'
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return 'graph file is not valid JSON'
  }
  const refusal = canvasGraphRefusal(parsed)
  if (refusal) return refusal
  if (!Value.Check(CanvasGraph, parsed)) return 'graph file does not match CanvasGraph'
  return parsed
}

function readStudio(root: string, graphFile: string): StudioFileT | null {
  const dest = path.join(root, graphFile.replace(/\.graph$/i, '.studio.json'))
  if (!fs.existsSync(dest)) return { version: 1, agents: {} }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(dest, 'utf8'))
    return Value.Check(StudioFile, parsed) ? parsed : null
  } catch {
    return null
  }
}

function readBody(root: string, rel: string): string {
  const got = readMarkdown(root, rel)
  return 'text' in got ? got.text : got.reason
}

export interface BeginGraphRun {
  engine: RunEngine
  runId: string
  done: Promise<void>
}

/**
 * One isolated copy. Mock plays a handoff fixture. Live runs order[0], then
 * the next agent only after that driver reports the turn finished.
 */
function freshRunId(): string {
  const tail = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.replace(/[^a-z0-9]/g, '')
  return `run-${tail}`
}

export async function beginGraphRun(
  req: StartRunRequestT,
  deps: { post: (msg: unknown) => void; registry: Registry; env: RouteEnv },
): Promise<BeginGraphRun | null> {
  if (req.approved !== true) {
    deps.post({ kind: 'error', message: 'run refused: operator review approval missing' })
    return null
  }
  await deps.registry.killAll()
  deps.registry.reset()
  let projectStat: fs.Stats
  try {
    projectStat = fs.statSync(req.projectRoot)
  } catch {
    deps.post({ kind: 'error', message: 'Select a project before starting a live run' })
    return null
  }
  if (!projectStat.isDirectory()) {
    deps.post({ kind: 'error', message: 'Select a project before starting a live run' })
    return null
  }
  const runId = freshRunId()
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), `ultra-ws-${runId}-`))
  let graph: CanvasGraphT
  try {
    seedIsolatedWorkspace(req.projectRoot, dest)
    const loaded = readCanvas(dest, req.graphFile)
    if (typeof loaded === 'string') {
      fs.rmSync(dest, { recursive: true, force: true })
      deps.post({ kind: 'error', message: loaded.slice(0, 300) })
      return null
    }
    graph = loaded
  } catch (err) {
    fs.rmSync(dest, { recursive: true, force: true })
    deps.post({ kind: 'error', message: String(err instanceof Error ? err.message : err).slice(0, 300) })
    return null
  }
  const nodes = graph.order.map((id) => graph.nodes.find((node) => node.id === id)).filter((node) => node !== undefined)
  if (nodes.length === 0) {
    fs.rmSync(dest, { recursive: true, force: true })
    deps.post({ kind: 'error', message: 'the canvas has no agents' })
    return null
  }

  const release = (): void => {
    fs.rmSync(dest, { recursive: true, force: true })
  }

  if (req.transport === 'mock') {
    let script
    try {
      const file = req.fixturePath ?? path.resolve(process.cwd(), 'fixtures', 'graph-run.json')
      script = loadMockScript(JSON.parse(fs.readFileSync(file, 'utf8')))
    } catch (err) {
      release()
      deps.post({ kind: 'error', message: String(err instanceof Error ? err.message : err).slice(0, 300) })
      return null
    }
    const frames = framesFor(script, nodes.map((node) => ({ id: node.id, label: node.label })))
    const engine = createRunEngine(nodes.map((node) => node.id), { runNode: async () => {} }, {
      runId,
      transport: 'mock',
    })
    engine.onEvent((event) => {
      if (Value.Check(RunEvent, event)) deps.post(event)
    })
    const done = engine.play(frames, script.afterMs ?? 40).finally(() => {
      release()
    })
    return { engine, runId, done }
  }

  const routes = new Map<string, { command: string; args: string[] }>()
  for (const node of nodes) {
    const route = resolveLivePtyRoute(deps.env, node.agent)
    if (route.kind === 'pty') routes.set(node.id, { command: route.command, args: route.args })
  }
  const studio = readStudio(dest, req.graphFile)
  const prompts = new Map<string, string>()
  for (const node of nodes) {
    prompts.set(node.id, agentRunPrompt(node, studio, (rel) => readBody(dest, rel)))
  }
  const first = routes.get(nodes[0]!.id)
  const driver = createLiveDriver({
    registry: deps.registry,
    runId,
    agent: nodes[0]!.agent,
    command: first?.command ?? '',
    args: first?.args ?? [],
    agentOf: (id) => nodes.find((node) => node.id === id)?.agent ?? nodes[0]!.agent,
    commandOf: (id) => routes.get(id)?.command ?? '',
    argsOf: (id) => routes.get(id)?.args ?? [],
    prompts: (id) => prompts.get(id) ?? '',
    workspaces: () => dest,
    models: (id) => nodes.find((node) => node.id === id)?.model ?? '',
  })
  const engine = createRunEngine(nodes.map((node) => node.id), driver, { runId, transport: 'live' })
  engine.onEvent((event) => {
    if (Value.Check(RunEvent, event)) deps.post(event)
  })
  const done = engine.start().finally(async () => {
    await deps.registry.killAll()
    release()
  })
  return { engine, runId, done }
}
