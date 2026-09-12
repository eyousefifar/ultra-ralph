import { countTokens } from './token-count'
import type { SkillSpecT } from '../contracts/skills'

export interface CompileInput {
  /** The node's task text (its prompt). */
  task: string
  /** Per-node token budget (inv.row12). */
  budgetTokens: number
  /** L2 — pinned skills are inlined in full. */
  pinnedSkills: SkillSpecT[]
  /** L3 — available skills appear in the index by path; the agent loads them on demand. */
  availableSkills: SkillSpecT[]
}

export interface CompiledSection {
  name: string
  tokens: number
  text: string
  truncated: boolean
  /** Stable identity for UI testids/keys — derived from the SKILL id when the
   *  section corresponds to one, so duplicate display names stay unambiguous. */
  key?: string
}

export interface CompiledPrompt {
  sections: CompiledSection[]
  totalTokens: number
  budgetTokens: number
  withinBudget: boolean
  /** Canonical serialized prompt text — the one artifact a node receives. */
  promptText: string
}

const TRUNCATION_MARKER = '…[truncated]'

/** The native skill-package layout materialization writes (inv.row13). */
export function skillPackagePaths(id: string): string[] {
  return [`.agents/skills/${id}/SKILL.md`, `.grok/skills/${id}/SKILL.md`]
}

/** The single source of the L1 index line — the budget meter charges exactly
 *  this, so meter and compiled prompt can never disagree (P7 review). */
export function skillIndexLine(skill: SkillSpecT): string {
  const [agentsPath, grokPath] = skillPackagePaths(skill.id)
  return `- ${skill.name} — path: ${agentsPath}, ${grokPath}`
}

/** Canonical L1 index serializer: id-sorted (order-insensitive), joined. Both the
 *  meter and the compiler count THIS string. */
export function serializeSkillIndex(available: SkillSpecT[]): { text: string; dropped: number } {
  const sorted = [...available].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return { text: sorted.map(skillIndexLine).join('\n'), dropped: 0 }
}

/**
 * Context compiler (inv.row12): assembles the exact prompt a node receives from
 * L1 (skill index — always present), L2 (pinned skills inlined) and the task.
 *
 * Overflow policy, in priority order:
 *   1. drop AVAILABLE-skill index lines (L3 is on-demand anyway) — the index
 *      section is marked truncated;
 *   2. truncate the task from the tail with a `[truncated]` marker;
 *   3. pinned skill content is NEVER truncated — if it alone exceeds the budget
 *      the result reports withinBudget: false (honest over-budget).
 */
export function compilePrompt(input: CompileInput): CompiledPrompt {
  const sections: CompiledSection[] = []
  const available = [...input.availableSkills]

  // Eviction is deterministic: canonical id order, LAST id dropped first
  // (P6/P7 reviews — order-insensitive compilation for the same skill set).
  available.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  const draft = (indexText: string, taskText: string): CompiledSection[] => {
    // an exhausted (empty) index contributes nothing — no wrapper tokens either
    const sections: CompiledSection[] = []
    if (indexText !== '') {
      sections.push({ name: 'skills-index', tokens: 0, text: indexText, truncated: false })
    }
    for (const p of input.pinnedSkills) {
      sections.push({ name: `skill: ${p.name}`, tokens: 0, text: p.content, truncated: false })
    }
    sections.push({ name: 'task', tokens: 0, text: taskText, truncated: false })
    return sections
  }
  const serializedTotal = (indexText: string, taskText: string): number =>
    countTokens(serializeSections(draft(indexText, taskText)))

  // L1 index: available skills by path; dropped line-by-line under pressure.
  let indexText = available.map(skillIndexLine).join('\n')
  let indexTruncated = false
  let droppedAny = false
  if (serializedTotal(indexText, input.task) > input.budgetTokens) {
    while (available.length > 0 && serializedTotal(indexText, input.task) > input.budgetTokens) {
      available.pop()
      droppedAny = true
      indexTruncated = true
      indexText = available.map(skillIndexLine).join('\n')
    }
    if (available.length === 0) {
      // an exhausted index stays EMPTY — a charged placeholder would create
      // false overflow (P7 review)
      indexText = ''
    }
  }
  void droppedAny
  sections.push({
    name: 'skills-index',
    tokens: countTokens(indexText),
    text: indexText,
    truncated: indexTruncated,
  })

  // L2 pinned skills: inlined in full, never truncated.
  for (const pinned of input.pinnedSkills) {
    sections.push({
      name: `skill: ${pinned.name}`,
      key: pinned.id,
      tokens: countTokens(pinned.content),
      text: pinned.content,
      truncated: false,
    })
  }

  // Task: truncated from the tail, but ONLY when the unmodified task overflows —
  // the marker's own tokens are reserved only after truncation is necessary, so a
  // fitting prompt is never pushed out of budget by the marker itself (P7 review).
  let taskText = input.task
  let taskTruncated = false
  if (serializedTotal(indexText, taskText) > input.budgetTokens) {
    taskTruncated = true
    // binary search the LONGEST prefix whose marked serialization fits — the
    // 0.8-step shrink discarded far more context than necessary (P7 review r7)
    let lo = 0
    let hi = taskText.length
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      // predicate counts the COMPLETE marked candidate — rounding boundaries of
      // prefix vs marker are accounted exactly (P7 review r8)
      const candidate = `${taskText.slice(0, mid).trimEnd()} ${TRUNCATION_MARKER}`
      if (serializedTotal(indexText, candidate) <= input.budgetTokens) {
        lo = mid
      } else {
        hi = mid - 1
      }
    }
    // never split a UTF-16 surrogate pair (P7 review r10): back off to a
    // code-point boundary
    while (lo > 0) {
      const code = taskText.charCodeAt(lo - 1)
      const next = taskText.charCodeAt(lo)
      if (code >= 0xd800 && code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) lo -= 1
      else break
    }
    taskText = `${taskText.slice(0, lo).trimEnd()} ${TRUNCATION_MARKER}`
  }
  sections.push({
    name: 'task',
    tokens: countTokens(taskText),
    text: taskText,
    truncated: taskTruncated,
  })

  // Canonical accounting (P7 review): the total is the token count of the EXACT
  // serialized prompt. Serialization overhead (wrapper tags/separators) is
  // attributed explicitly so section counts + overhead reconcile to the total.
  const promptText = serializeSections(sections)
  const totalTokens = countTokens(promptText)
  const bodyTokens = sections.reduce((sum, s) => sum + s.tokens, 0)
  const overhead = totalTokens - bodyTokens
  if (overhead > 0) {
    sections.push({
      name: 'serialization overhead',
      tokens: overhead,
      text: '(wrapper tags and section separators)',
      truncated: false,
    })
  }
  return {
    sections,
    totalTokens,
    budgetTokens: input.budgetTokens,
    withinBudget: totalTokens <= input.budgetTokens,
    /** Canonical serialized prompt — the dry-run renders exactly this artifact. */
    promptText,
  }
}

function serializeSections(sections: CompiledSection[]): string {
  // an emptied section (e.g. an exhausted index) contributes nothing — not even
  // its wrapper tags (P7 review: no false overflow)
  return sections
    .filter((s) => s.text !== '' || s.name === 'task')
    .map((s) => (s.name === 'task' ? s.text : `<${s.name}>\n${s.text}\n</${s.name}>`))
    .join('\n\n')
}
