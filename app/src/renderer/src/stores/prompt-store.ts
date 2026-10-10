import { makeAutoObservable, runInAction } from 'mobx'
import { Value } from '@sinclair/typebox/value'
import {
  PatchProposal,
  type PatchProposalT,
  type PromptVersionT,
  hashPromptText,
} from '@shared/contracts/prompt'
import { mockPatch } from '@shared/prompt-studio/mock-patcher'
import { MAX_DIFF_LINES, countLines, lineDiff, type DiffRow } from '@shared/prompt-studio/line-diff'

const AGENT_MD_V7 = `---
agent: content-summarizer
model: gpt-5.2-codex
tools: [fs:read, web:off]
---

# Content summarizer

## Procedure

1. Read the brief and extract the audience.
2. Render the outline from the pinned style block.
3. On failure, retry the render.
4. Emit the summary with cite format: link + id.

\`\`\`output
{ "summary": "string", "cites": ["url"] }
\`\`\`
`

const seed = (version: number, label: PromptVersionT['label'], text: string): PromptVersionT => ({
  version,
  label,
  hash: hashPromptText(text),
  text,
  createdAt: 1725300000000 + version,
})

const V4_TEXT = `${AGENT_MD_V7}<!-- v4: initial extraction rules -->\n`
const V5_TEXT = AGENT_MD_V7.replace('tools: [fs:read, web:off]', 'tools: [fs:read]')
const V6_TEXT = AGENT_MD_V7.replace('4. Emit the summary with cite format: link + id.', '4. Emit the summary with cite format: link only.')

function seedVersions(): PromptVersionT[] {
  return [
    seed(4, 'archived', V4_TEXT),
    seed(5, 'frozen', V5_TEXT),
    seed(6, 'frozen', V6_TEXT),
    seed(7, 'draft', AGENT_MD_V7),
  ]
}

class PromptStore {
  versions: PromptVersionT[] = seedVersions()
  selectedVersion = 7
  proposal: PatchProposalT | null = null
  diffRows: DiffRow[] = []
  diffAdded = 0
  diffRemoved = 0
  lastError = ''

  constructor() {
    makeAutoObservable(this)
  }

  get selectedText(): string {
    return this.versions.find((v) => v.version === this.selectedVersion)?.text ?? ''
  }

  /** Highest-version frozen (published) prompt text. Live compile uses this
   *  as the node task; drafts and archived copies are not live. */
  get latestFrozenText(): string | undefined {
    let latest: PromptVersionT | undefined
    for (const version of this.versions) {
      if (version.label !== 'frozen') continue
      if (!latest || version.version > latest.version) latest = version
    }
    return latest?.text
  }

  /** Frozen (published) row at `version`, or undefined for draft/archived/unknown. */
  frozenByVersion(version: number): PromptVersionT | undefined {
    const row = this.versions.find((v) => v.version === version)
    if (!row || row.label !== 'frozen') return undefined
    return row
  }

  get diffStats(): { added: number; removed: number } {
    return { added: this.diffAdded, removed: this.diffRemoved }
  }

  select(version: number): void {
    if (!this.versions.some((v) => v.version === version)) {
      this.lastError = `unknown prompt version v${version}`
      return
    }
    this.selectedVersion = version
    // A proposal is bound to the version it was asked against (P6 review).
    this.clearProposal()
    this.lastError = ''
  }

  /** Mock AI patch (inv.row11): a validated proposal against the selected version.
   *  Live mode replaces mockPatch with the CLI patch model (P8). */
  requestPatch(instruction?: string): void {
    // A new request supersedes any pending proposal (P6 review r5): clear first
    // so a failed regeneration cannot leave the old patch acceptable.
    this.clearProposal()
    const base = this.versions.find((v) => v.version === this.selectedVersion)
    if (!base) {
      this.lastError = 'no version selected'
      return
    }
    if (countLines(base.text) > MAX_DIFF_LINES || countLines(mockPatch(base.text)) > MAX_DIFF_LINES) {
      this.lastError = `patch too large to diff (>${MAX_DIFF_LINES} lines)`
      return
    }
    const proposal: unknown = {
      baseVersion: base.version,
      newText: mockPatch(base.text),
      ...(instruction !== undefined && instruction !== '' ? { instruction } : {}),
      groundedIn: ['skill: pdf §retries', 'ADR-0008 ¶4'],
    }
    // Boundary: the patch source is untrusted input (inv.stack.boundaries).
    if (!Value.Check(PatchProposal, proposal)) {
      this.lastError = 'patch proposal violates the contract'
      return
    }
    this.ingestProposal(proposal)
  }

  ingestProposal(raw: unknown): void {
    if (!Value.Check(PatchProposal, raw)) {
      throw new Error('prompt-studio: patch proposal violates the contract')
    }
    // The proposal must target the version it diffs against (P6 review).
    if (raw.baseVersion !== this.selectedVersion) {
      throw new Error(`prompt-studio: proposal targets v${raw.baseVersion}, but v${this.selectedVersion} is selected`)
    }
    const base = this.selectedText
    if (countLines(base) > MAX_DIFF_LINES || countLines(raw.newText) > MAX_DIFF_LINES) {
      throw new Error(`prompt-studio: patch too large to diff (>${MAX_DIFF_LINES} lines)`)
    }
    const { rows, stats } = lineDiff(base, raw.newText)
    // A no-op patch (identical or EOF-only change) must not consume a version slot.
    if (stats.added === 0 && stats.removed === 0) {
      this.lastError = 'patch produced no changes'
      return
    }
    runInAction(() => {
      this.proposal = raw
      this.diffRows = rows.filter((r) => r.kind !== 'same')
      this.diffAdded = stats.added
      this.diffRemoved = stats.removed
      this.lastError = ''
    })
  }

  private clearProposal(): void {
    this.proposal = null
    this.diffRows = []
    this.diffAdded = 0
    this.diffRemoved = 0
  }

  /** Accept → new draft version (v(n+1)), selected; the proposal is consumed. */
  accept(): void {
    if (!this.proposal) {
      this.lastError = 'no patch proposal to accept'
      return
    }
    // Revalidate at the last moment: the proposal must still target the selected base.
    if (this.proposal.baseVersion !== this.selectedVersion) {
      this.lastError = `proposal targets v${this.proposal.baseVersion}, but v${this.selectedVersion} is selected`
      return
    }
    const nextVersion = (this.versions.at(-1)?.version ?? 0) + 1
    const version: PromptVersionT = {
      version: nextVersion,
      label: 'draft',
      hash: hashPromptText(this.proposal.newText),
      text: this.proposal.newText,
      createdAt: Date.now(),
    }
    runInAction(() => {
      this.versions = [...this.versions, version]
      this.selectedVersion = version.version
      this.clearProposal()
      this.lastError = ''
    })
  }

  reject(): void {
    this.clearProposal()
  }

  /** Test/demo seed: a new FROZEN version straight from text (the operator
   *  path is Studio → freeze; this is the bridge for e2e and demos). Becomes
   *  `latestFrozenText` — the task live compiles use. Returns the version. */
  seedFrozen(text: string): number {
    const nextVersion = (this.versions.at(-1)?.version ?? 0) + 1
    const version: PromptVersionT = {
      version: nextVersion,
      label: 'frozen',
      hash: hashPromptText(text),
      text,
      createdAt: Date.now(),
    }
    runInAction(() => {
      this.versions = [...this.versions, version]
    })
    return nextVersion
  }

  /** Restore copies a frozen/archived version into a NEW draft (published
   *  versions are immutable hashes — design VERSIONS panel note). */
  restore(version: number): void {
    this.clearProposal()
    const source = this.versions.find((v) => v.version === version)
    if (!source) {
      this.lastError = `unknown prompt version v${version}`
      return
    }
    if (source.label === 'draft') {
      this.lastError = 'restore applies to frozen or archived versions — the draft is already current'
      return
    }
    const nextVersion = (this.versions.at(-1)?.version ?? 0) + 1
    const copy: PromptVersionT = {
      version: nextVersion,
      label: 'draft',
      hash: hashPromptText(source.text),
      text: source.text,
      createdAt: Date.now(),
    }
    runInAction(() => {
      this.versions = [...this.versions, copy]
      this.selectedVersion = copy.version
      this.lastError = ''
    })
  }

  /** Publish (design status strip: "Publish → v8"): freezes the selected draft's
   *  text as the next version — published versions are immutable hashes. */
  freezeDraft(): void {
    const source = this.versions.find((v) => v.version === this.selectedVersion)
    if (!source || source.label !== 'draft') {
      this.lastError = 'only a draft can be published'
      return
    }
    const nextVersion = (this.versions.at(-1)?.version ?? 0) + 1
    const frozen: PromptVersionT = {
      version: nextVersion,
      label: 'frozen',
      hash: hashPromptText(source.text),
      text: source.text,
      createdAt: Date.now(),
    }
    runInAction(() => {
      this.versions = [...this.versions, frozen]
      this.selectedVersion = frozen.version
      // publishing changed the selected version — any pending patch base is stale
      this.clearProposal()
      this.lastError = ''
    })
  }

  /** Persistence hydration (inv.row18): restore contract-valid prompt versions. */
  restoreVersions(restored: PromptVersionT[]): void {
    runInAction(() => {
      const existing = new Set(this.versions.map((v) => v.version))
      this.versions = [...this.versions, ...restored.filter((v) => !existing.has(v.version))]
      this.versions.sort((a, b) => a.version - b.version)
    })
  }

  resetForTest(): void {
    this.versions = seedVersions()
    this.selectedVersion = 7
    this.clearProposal()
    this.lastError = ''
  }
}

export const promptStore = new PromptStore()
