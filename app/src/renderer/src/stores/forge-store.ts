import { makeAutoObservable, runInAction } from 'mobx'
import { Value } from '@sinclair/typebox/value'
import { LibraryImportEnvelope, SkillSpec, type SkillSpecT } from '@shared/contracts/skills'
import { validateSkillFiles, type SkillFileT, type SkillImportResult } from '@shared/forge/skills'
import { compilePrompt, serializeSkillIndex, type CompiledPrompt } from '@shared/forge/compiler'
import { countTokens } from '@shared/forge/token-count'

export type AttachMode = 'pinned' | 'available'

export interface Attachment {
  skillId: string
  mode: AttachMode
}

const DEFAULT_BUDGET = 2_000

const slugify = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

/** Matches the live-start IPC contract (skillsByNode per-node maxItems) — the
 *  single source of the per-node attachment ceiling (P8 review r7). */
export const MAX_ATTACHMENTS_PER_NODE = 20

class ForgeStore {
  /** Skill library (inv.row14). */
  skills: SkillSpecT[] = []
  /** nodeId → attached skills (inv.row15). */
  attachments: Record<string, Attachment[]> = {}
  /** Per-node token budget (inv.row12) — the meter's denominator. */
  nodeBudgets: Record<string, number> = {}
  lastError = ''
  /** Result of the last directory import — rejected files are surfaced (P7 review). */
  lastImport: SkillImportResult | null = null

  constructor() {
    makeAutoObservable(this)
  }

  /** Library CRUD — every skill passes the contract before storage. */
  addSkill(input: { name: string; content: string; description?: string }): string | null {
    const name = input.name.trim()
    if (name === '') {
      this.lastError = 'skill needs a name'
      return null
    }
    const slug = slugify(name)
    let id = `skill-${slug}`
    while (this.skills.some((s) => s.id === id)) id = `${id}-2`
    const candidate: unknown = {
      id,
      name,
      description: input.description?.trim() || name,
      tokens: countTokens(input.content),
      content: input.content,
      source: 'builtin',
    }
    if (!Value.Check(SkillSpec, candidate)) {
      this.lastError = 'skill violates the contract'
      return null
    }
    runInAction(() => {
      this.skills = [...this.skills, candidate as SkillSpecT]
      this.lastError = ''
    })
    return id
  }

  /** Library update (inv.row14 CRUD): contract-validated merge; the id is stable,
   *  so existing attachments keep pointing at the updated skill. */
  updateSkill(id: string, patch: { name?: string; description?: string; content?: string }): boolean {
    const current = this.skills.find((s) => s.id === id)
    if (!current) {
      this.lastError = `unknown skill ${id}`
      return false
    }
    const name = patch.name?.trim() || current.name
    const description = patch.description?.trim() || current.description
    const content = patch.content ?? current.content
    const candidate: unknown = { ...current, name, description, content, tokens: countTokens(content) }
    if (!Value.Check(SkillSpec, candidate)) {
      this.lastError = 'updated skill violates the contract'
      return false
    }
    runInAction(() => {
      this.skills = this.skills.map((s) => (s.id === id ? (candidate as SkillSpecT) : s))
      this.lastError = ''
    })
    return true
  }

  removeSkill(id: string): void {
    runInAction(() => {
      this.skills = this.skills.filter((s) => s.id !== id)
      // detach everywhere: a removed skill cannot stay attached
      for (const nodeId of Object.keys(this.attachments)) {
        this.attachments[nodeId] = this.attachments[nodeId].filter((a) => a.skillId !== id)
      }
    })
  }

  /** Import from a local directory (inv.row14): the main process reads the *.md
   *  files read-only; validation and storage happen here. The source directory
   *  is never written to. */
  async importFromDir(dir: string): Promise<SkillImportResult> {
    const ultra = window.ultra as unknown as {
      library?: {
        importFromDir(dir: string): Promise<{ files: SkillFileT[]; rejected: Array<{ name: string; reason: string }> }>
      }
    } | undefined
    if (!ultra?.library) {
      this.lastError = 'library import is unavailable in this build'
      return { imported: [], rejected: [{ name: dir, reason: 'unavailable' }] }
    }
    let files: SkillFileT[]
    let mainRejected: Array<{ name: string; reason: string }> = []
    try {
      const envelope: unknown = await ultra.library.importFromDir(dir)
      // Runtime contract on the IPC response too (P7 review r6/r7).
      if (!Value.Check(LibraryImportEnvelope, envelope)) {
        throw new Error('malformed import response')
      }
      files = envelope.files
      mainRejected = envelope.rejected
    } catch (err) {
      const failed: SkillImportResult = {
        imported: [],
        rejected: [{ name: dir, reason: String(err).slice(0, 200) }],
      }
      runInAction(() => {
        this.lastImport = failed
        this.lastError = failed.rejected[0].reason
      })
      return failed
    }
    const result = this.importSkillFiles(files)
    const merged = {
      imported: result.imported,
      rejected: [...mainRejected, ...result.rejected],
    }
    runInAction(() => {
      this.lastImport = merged
      // a successful import supersedes any earlier failure UI (P7 review r9)
      if (merged.imported.length > 0) this.lastError = ''
    })
    return merged
  }

  /** Import candidate files (inv.row14): validated copies enter the library;
   *  the source directory is never touched. */
  importSkillFiles(files: SkillFileT[]): SkillImportResult {
    const result = validateSkillFiles(files)
    const existing = new Set(this.skills.map((s) => s.id))
    const fresh = result.imported.filter((s) => !existing.has(s.id))
    runInAction(() => {
      this.skills = [...this.skills, ...fresh]
    })
    return {
      imported: fresh,
      rejected: [
        ...result.rejected,
        ...result.imported.filter((s) => existing.has(s.id)).map((s) => ({ name: s.name, reason: 'already in library' })),
      ],
    }
  }

  /** Attach (inv.row15): one attachment per node+skill. */
  attach(nodeId: string, skillId: string, mode: AttachMode): void {
    if (!this.skills.some((s) => s.id === skillId)) {
      this.lastError = `unknown skill ${skillId}`
      return
    }
    const list = this.attachments[nodeId] ?? []
    // The live-start IPC contract (skillsByNode) caps a node at 20 skills —
    // enforce that ceiling HERE so authoring can never produce state the run
    // request cannot carry (P8 review r7).
    if (list.length >= MAX_ATTACHMENTS_PER_NODE) {
      this.lastError = `a node carries at most ${MAX_ATTACHMENTS_PER_NODE} skills`
      return
    }
    if (list.some((a) => a.skillId === skillId)) {
      this.lastError = `${skillId} is already attached to ${nodeId}`
      return
    }
    runInAction(() => {
      this.attachments[nodeId] = [...list, { skillId, mode }]
      this.lastError = ''
    })
  }

  setMode(nodeId: string, skillId: string, mode: AttachMode): void {
    runInAction(() => {
      this.attachments[nodeId] = (this.attachments[nodeId] ?? []).map((a) =>
        a.skillId === skillId ? { ...a, mode } : a,
      )
    })
  }

  detach(nodeId: string, skillId: string): void {
    runInAction(() => {
      this.attachments[nodeId] = (this.attachments[nodeId] ?? []).filter((a) => a.skillId !== skillId)
    })
  }

  budgetFor(nodeId: string): number {
    return this.nodeBudgets[nodeId] ?? DEFAULT_BUDGET
  }

  /** Per-node budget write path (inv.row12): validated integer, 50..100_000 tok. */
  setBudget(nodeId: string, tokens: number): void {
    if (!Number.isInteger(tokens) || tokens < 50 || tokens > 100_000) {
      this.lastError = 'budget must be an integer between 50 and 100000 tokens'
      return
    }
    runInAction(() => {
      this.nodeBudgets[nodeId] = tokens
      this.lastError = ''
    })
  }

  /** Budget meter (inv.row15): pinned skills cost their full content; available
   *  skills cost an index line only. */
  meterFor(nodeId: string): { used: number; budget: number; within: boolean } {
    const budget = this.budgetFor(nodeId)
    const attached = this.attachments[nodeId] ?? []
    let used = 0
    const available: SkillSpecT[] = []
    for (const attachment of attached) {
      const skill = this.skills.find((s) => s.id === attachment.skillId)
      if (!skill) continue
      if (attachment.mode === 'pinned') {
        used += skill.tokens
      } else {
        available.push(skill) // index lines are counted JOINED, like the compiler
      }
    }
    if (available.length > 0) used += countTokens(serializeSkillIndex(available).text)
    return { used, budget, within: used <= budget }
  }

  /** Dry-run (inv.row16): the exact compiled prompt the node would receive. */
  compileForNode(nodeId: string, task: string): CompiledPrompt {
    const attachments = this.attachments[nodeId] ?? []
    const specOf = (a: Attachment): SkillSpecT | undefined =>
      this.skills.find((s) => s.id === a.skillId)
    return compilePrompt({
      task,
      budgetTokens: this.budgetFor(nodeId),
      pinnedSkills: attachments.flatMap((a) => {
        const s = specOf(a)
        return a.mode === 'pinned' && s ? [s] : []
      }),
      availableSkills: attachments.flatMap((a) => {
        const s = specOf(a)
        return a.mode === 'available' && s ? [s] : []
      }),
    })
  }

  /** Persistence hydration (inv.row18): restore contract-valid attachments. */
  restoreAttachments(
    restored: Record<string, Array<{ skillId: string; mode: 'pinned' | 'available' }>>,
  ): void {
    runInAction(() => {
      for (const [nodeId, list] of Object.entries(restored)) {
        const valid = list.filter(
          (a) => this.skills.some((s) => s.id === a.skillId) && (a.mode === 'pinned' || a.mode === 'available'),
        )
        // R9-02: restoration honors the same per-node ceiling as interactive
        // attach — a hydrate must not smuggle in state the live-start IPC
        // contract cannot carry.
        const capped = valid.slice(0, MAX_ATTACHMENTS_PER_NODE)
        if (capped.length > 0) this.attachments[nodeId] = capped
      }
    })
  }

  /** Drops attachments AND per-node budgets whose node no longer exists — a
   *  reused id must not inherit stale state (P7 review r3). */
  pruneAttachments(validNodeIds: string[]): void {
    const valid = new Set(validNodeIds)
    runInAction(() => {
      for (const nodeId of Object.keys(this.attachments)) {
        if (!valid.has(nodeId)) delete this.attachments[nodeId]
      }
      for (const nodeId of Object.keys(this.nodeBudgets)) {
        if (!valid.has(nodeId)) delete this.nodeBudgets[nodeId]
      }
    })
  }

  /** Full Forge state removal for a deleted node — a reused node id must not
   *  inherit stale skills or budgets (P7 review r2). */
  removeNodeState(nodeId: string): void {
    runInAction(() => {
      delete this.attachments[nodeId]
      delete this.nodeBudgets[nodeId]
    })
  }

  /** Persistence hydration (inv.row18): restore contract-valid skills. */
  restoreSkills(restored: SkillSpecT[]): void {
    runInAction(() => {
      const existing = new Set(this.skills.map((s) => s.id))
      this.skills = [...this.skills, ...restored.filter((s) => !existing.has(s.id))]
    })
  }

  resetForTest(): void {
    this.skills = []
    this.attachments = {}
    this.nodeBudgets = {}
    this.lastError = ''
    this.lastImport = null
  }
}

export const forgeStore = new ForgeStore()
