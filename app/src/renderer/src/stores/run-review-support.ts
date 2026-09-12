import type { RunStore } from './run-store'
import { graphStore } from './graph-store'
import { forgeStore } from './forge-store'
import { compiledAuthoredGraph, type CompiledAuthored } from './live-graph'

/** Review-sheet + attempt-comparison support, split out of run-store to honor
 *  the file-length ratchet (P8 outcome-1 closure). */

export interface ReviewInfo {
  label: string
  version: number
  cards: string[]
  budgets: Record<string, number>
  gates: number
  live: boolean
  /** Context-pack lines: per-node budget inspection for the review sheet. */
  packs: string[]
  /** Mock runs keep replay-certified checkpoints; live authored runs do not yet. */
  checkpointNote: string
  /** Live: each compiled node prompt from shipped compiledAuthoredGraph. Mock: empty. */
  compiled: string[]
}

function promptsOf(compiled: CompiledAuthored): string[] {
  const nodes = (compiled.graph as { nodes?: Array<{ prompt: string }> }).nodes ?? []
  return nodes.map((n) => n.prompt)
}

/** Live compiled input is the shipped artifact confirm will run. Mock reviews
 *  never invent skill bodies. Omitted live compile calls compiledAuthoredGraph;
 *  null or a refused compile yields []. */
function compiledLines(liveAvailable: boolean, compiled?: CompiledAuthored | null): string[] {
  if (!liveAvailable) return []
  const artifact = compiled === undefined ? compiledAuthoredGraph(() => {}) : compiled
  if (artifact === null) return []
  return promptsOf(artifact)
}

function agentCard(label: string, agent: string, model: string): string {
  return model ? `${label} · ${agent} · ${model}` : `${label} · ${agent}`
}

/** What the review sheet presents: the graph about to run, per-node cards and
 *  budgets (authored) or the scripted fixture summary (mock). */
export function buildReviewInfo(liveAvailable: boolean, compiled?: CompiledAuthored | null): ReviewInfo {
  const compiledPrompts = compiledLines(liveAvailable, compiled)
  // Mock mode reviews THE FIXTURE IT WILL RUN — authored cards would review an
  // artifact the confirm button never executes (P8 outcome-1 review r2).
  if (liveAvailable && graphStore.nodes.size > 0) {
    const budgets: Record<string, number> = {}
    const cards: string[] = []
    for (const n of graphStore.nodes.values()) {
      if (n.kind !== 'agent' || !n.agent) continue
      budgets[n.id] = forgeStore.budgetFor(n.id)
      cards.push(agentCard(n.label, n.agent, n.model))
    }
    const gates = [...graphStore.edges.values()].filter((e) => e.kind === 'check').length
    const packs = Object.entries(budgets).map(([nodeId, tokens]) => {
      const label = graphStore.nodes.get(nodeId)?.label ?? nodeId
      return `${label} — ${(tokens / 1000).toFixed(1)}k tok · compiled at review`
    })
    return {
      label: liveAvailable ? 'authored graph' : 'authored graph · mock playback',
      version: graphStore.version,
      cards,
      budgets,
      gates,
      live: liveAvailable,
      packs,
      checkpointNote: 'replay-certified checkpoints: not retained for live runs',
      compiled: compiledPrompts,
    }
  }
  return {
    label: 'graph-run (mock fixture)',
    version: 1,
    cards: ['scripted fixture playback'],
    budgets: { 'mock-run': 2000 },
    gates: 0,
    live: liveAvailable,
    packs: ['graph-run fixture — scripted playback · compiled at review'],
    checkpointNote: 'replay-certified checkpoints: mock fixtures',
    compiled: compiledPrompts,
  }
}

export interface AttemptSnapshot {
  attempt: number
  status?: string
  score?: number
  tokens?: number
  gatePassed?: boolean
  gateScore?: number
}

/** Per-attempt execution snapshot for a node (inv.row10 attempt comparison),
 *  read from the ingestion-time summary — immune to event-ring trimming. */
export function attemptSnapshots(store: RunStore, nodeId: string): Array<AttemptSnapshot> {
  const summary = store.attemptSummary[nodeId] ?? {}
  return Object.entries(summary)
    .map(([attempt, snap]) => ({ attempt: Number(attempt), ...(snap as Partial<AttemptSnapshot>) }))
    .sort((a, b) => a.attempt - b.attempt)
}

export interface AttemptDiff {
  scoreBefore: number
  scoreAfter: number
  tokensDelta: number
}

/** Attempt 1 vs attempt 2 comparison (inv.row10), by exact attempt index; null
 *  when no scored pair exists. */
export function attemptDiff(store: RunStore, nodeId: string): AttemptDiff | null {
  const summary = store.attemptSummary[nodeId] ?? {}
  const first = summary[1]
  const second = summary[2]
  if (first?.score === undefined || second?.score === undefined) return null
  return {
    scoreBefore: first.score,
    scoreAfter: second.score,
    tokensDelta: second.tokens - first.tokens,
  }
}
