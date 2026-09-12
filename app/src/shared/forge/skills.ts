import { Value } from '@sinclair/typebox/value'
import { SkillSpec, type SkillSpecT } from '../contracts/skills'
import { countTokens } from './token-count'

// re-exported so consumers of the import pipeline see one module surface
export { SkillSpec, type SkillSpecT }

/** A candidate file for library import: name + verbatim content. The library
 *  copies what it needs and never writes back to the source (never mutate
 *  originals — inv.row14). */
export interface SkillFileT {
  name: string
  content: string
}

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/

export interface SkillImportResult {
  imported: SkillSpecT[]
  rejected: Array<{ name: string; reason: string }>
}

/**
 * Parses candidate files into library skills. `filename.md` → id `skill-<slug>`;
 * the first markdown heading is the display name; the full content is copied
 * verbatim. Unparsable files are rejected with a reason — never silently dropped,
 * never written back to the source directory.
 */
export function validateSkillFiles(files: SkillFileT[]): SkillImportResult {
  const imported: SkillSpecT[] = []
  const seenIds = new Set<string>()
  const rejected: SkillImportResult['rejected'] = []
  for (const file of files) {
    // .md only — the materialized artifacts are markdown skills by contract
    if (!/\.md$/i.test(file.name)) {
      rejected.push({ name: file.name, reason: 'only .md files are importable' })
      continue
    }
    const base = file.name.replace(/\.md$/i, '')
    // The filename must already be a slug — it becomes the id verbatim, so no
    // silent normalization (a mangled id would break skill lookup by path).
    if (!SLUG_RE.test(base)) {
      rejected.push({ name: file.name, reason: `filename "${base}" is not a usable slug` })
      continue
    }
    const slug = base
    const name = firstHeadingOutsideFences(file.content)
    if (!name) {
      rejected.push({ name: file.name, reason: 'no markdown heading (# name) found' })
      continue
    }
    const candidate: unknown = {
      id: `skill-${slug}`,
      name,
      description: name,
      tokens: countTokens(file.content),
      content: file.content,
      source: 'imported',
    }
    // batch-internal dedupe: two files with the same slug would create
    // duplicate library ids (P7 review). The id is reserved only AFTER the
    // contract check, so an invalid first file never blocks a valid second.
    if (seenIds.has(`skill-${slug}`)) {
      rejected.push({ name: file.name, reason: `duplicate skill id skill-${slug} in import batch` })
      continue
    }
    if (!Value.Check(SkillSpec, candidate)) {
      rejected.push({ name: file.name, reason: 'content violates the skill contract' })
      continue
    }
    seenIds.add(`skill-${slug}`)
    imported.push(candidate as SkillSpecT)
  }
  return { imported, rejected }
}

/** First real markdown heading, ignoring fenced code blocks. The opening fence
 *  delimiter (backtick/tilde, ≥ 3) must be closed by a MATCHING delimiter before
 *  headings count again — no fallback into fences. */
function firstHeadingOutsideFences(content: string): string | null {
  let fence: { char: string; length: number } | null = null
  for (const line of content.split('\n')) {
    const closer = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)
    if (fence) {
      if (closer && closer[1][0] === fence.char && closer[1].length >= fence.length) fence = null
      continue
    }
    const opener = /^ {0,3}(`{3,}|~{3,})[^`~]*$/.exec(line)
    if (opener) {
      fence = { char: opener[1][0], length: opener[1].length }
      continue
    }
    // standard ATX: levels 1-6, permitted indentation, optional closing hashes
    const m = /^\s*#{1,6}\s+(.+?)(\s+#+)?\s*$/.exec(line)
    if (m) return m[1].trim()
  }
  return null
}
