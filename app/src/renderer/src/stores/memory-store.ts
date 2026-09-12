import { makeAutoObservable } from 'mobx'

export interface MemorySpace {
  name: string
  units: number
}

export interface DreamProposal {
  kind: 'deduction' | 'induction'
  detail: string
}

export interface MemoryBlock {
  id: string
  name: string
  tokens: number
}

export interface RecalledUnit {
  id: string
  text: string
  score: number
}

/**
 * Memory service browser state (memory-context frame, P8). V1 is a read-only
 * browser over a mock service snapshot; the live memory HTTP API arrives with
 * the deployment slice.
 */
class MemoryStore {
  readonly serviceUrl = 'http://memory.local'
  readonly spaces: MemorySpace[] = [
    { name: '#projects', units: 1_204 },
    { name: '#style-guides', units: 86 },
    { name: '#people', units: 42 },
    { name: '#fact-log', units: 3_917 },
  ]
  readonly writePath = ['observe', 'extract', 'decide', 'write']
  readonly dreamProposals: DreamProposal[] = [
    { kind: 'deduction', detail: 'merge duplicate facts' },
    { kind: 'deduction', detail: 'merge duplicate facts' },
    { kind: 'induction', detail: 'new style-guide rule' },
  ]
  readonly recallModes = ['standard', 'deep'] as const
  recallMode: 'standard' | 'deep' = 'standard'
  /** Deep recall reaches further into the fact-log: one extra unit joins the
   *  preview, so the mode toggle has visible compiler effect (P8 review r2). */
  private readonly deepUnit: RecalledUnit = {
    id: 'u-3388',
    text: 'deploys: tue/thu windows',
    score: 0.62,
  }
  readonly budget = 2_000
  readonly budgetBreakdown = [
    { name: 'blocks', tokens: 200, note: 'pinned, always first' },
    { name: 'recall', tokens: 800, note: 'packed from selected spaces' },
    { name: 'upstream', tokens: 300, note: 'typed payload, no transcripts' },
    { name: 'free', tokens: 700, note: 'headroom for expand-on-demand' },
  ]
  readonly compiledNode = 'Summarize'
  readonly compiledAgent = 'codex'
  readonly rules = [
    'pack(): units sorted by score',
    'trim to ≤ 800 tok — keep unit ids inline',
    'conflicts ALWAYS included',
    'recall_more(): agent tool — costs counted',
  ]

  constructor() {
    makeAutoObservable(this)
  }

  setRecallMode(mode: 'standard' | 'deep'): void {
    this.recallMode = mode
  }

  /** The recalled preview follows the recall mode: deep recall packs one more
   *  unit from the fact-log. */
  get preview(): RecalledUnit[] {
    const base: RecalledUnit[] = [
      { id: 'block', text: 'project-brief pinned', score: 1 },
      { id: 'u-4821', text: 'tone: concise, ≤120 ch', score: 0.87 },
      { id: 'u-5102', text: 'audience: platform eng', score: 0.81 },
      { id: 'u-4877', text: 'cite format: link + id', score: 0.74 },
      { id: 'upstr', text: 'Brief b-2941 · 300 tok', score: 0.5 },
    ]
    if (this.recallMode === 'deep') base.splice(4, 0, this.deepUnit)
    return base
  }

  get usedTokens(): number {
    // pinned block 200 + recall preview 800 + upstream 300 = 1,300 of 2,000
    return 1_300
  }

  /** Dream proposals aggregated by kind: `2 deductions — merge duplicate facts`. */
  get dreamSummary(): Array<{ kind: DreamProposal['kind']; count: number; detail: string }> {
    const byKind = new Map<DreamProposal['kind'], DreamProposal[]>()
    for (const p of this.dreamProposals) {
      byKind.set(p.kind, [...(byKind.get(p.kind) ?? []), p])
    }
    return [...byKind.entries()].map(([kind, proposals]) => ({
      kind,
      count: proposals.length,
      detail: proposals.map((p) => p.detail).filter((d, i, a) => a.indexOf(d) === i).join(' · '),
    }))
  }
}

export const memoryStore = new MemoryStore()
