import { describe, expect, it } from 'vitest'
import { compilePrompt } from './compiler'
import { countTokens } from './token-count'
import type { SkillSpecT } from '../contracts/skills'

const skill = (id: string, name: string, content: string, tokens: number): SkillSpecT => ({
  id,
  name,
  description: `${name} skill`,
  tokens,
  content,
  source: 'builtin',
})

const PINNED = skill('skill-retry', 'retry policy', 'Retry policy: cap 2 attempts, emit failure events.', 40)
const AVAILABLE = skill('skill-pdf', 'pdf', 'Split, merge and fill forms.', 320)

const baseInput = {
  task: 'Summarize the brief for platform engineers.',
  budgetTokens: 2_000,
  pinnedSkills: [PINNED],
  availableSkills: [AVAILABLE],
}

describe('context compiler (inv.row12)', () => {
  it('emits L1 index, L2 pinned inline, and task sections, each token-counted', () => {
    const result = compilePrompt(baseInput)
    const names = result.sections.map((s) => s.name)
    expect(names).toEqual(['skills-index', 'skill: retry policy', 'task', 'serialization overhead'])
    for (const section of result.sections) {
      expect(section.tokens).toBeGreaterThan(0)
    }
    // canonical accounting: the total is the token count of the serialized prompt,
    // reconciled exactly by the section bodies + the serialization overhead row
    expect(result.totalTokens).toBe(countTokens(result.promptText))
    expect(result.totalTokens).toBe(
      result.sections.reduce((sum, s) => sum + s.tokens, 0),
    )
    expect(result.withinBudget).toBe(true)
  })

  it('the L1 index lists available skills by their workspace path (L3)', () => {
    const result = compilePrompt(baseInput)
    const index = result.sections.find((s) => s.name === 'skills-index')
    expect(index?.text).toContain('.agents/skills/skill-pdf/SKILL.md')
    expect(index?.text).toContain('.grok/skills/skill-pdf/SKILL.md')
    // pinned content must NOT appear in the index — it is inline (L2)
    expect(index?.text).not.toContain('cap 2 attempts')
  })

  it('overflow drops available-skill index lines first, marking the section truncated', () => {
    const result = compilePrompt({ ...baseInput, budgetTokens: 35 })
    const index = result.sections.find((s) => s.name === 'skills-index')
    expect(index?.truncated).toBe(true)
    expect(index?.text).not.toContain('skill-pdf')
    expect(result.withinBudget).toBe(true) // dropping the line brought it back in budget
  })

  it('deeper overflow truncates the task tail with a marker — never pinned content', () => {
    const long = 'word '.repeat(200)
    const result = compilePrompt({
      ...baseInput,
      task: long,
      budgetTokens: 150,
    })
    const task = result.sections.find((s) => s.name === 'task')
    expect(task?.truncated).toBe(true)
    expect(task?.text).toContain('[truncated]')
    expect(result.sections.find((s) => s.name === 'skill: retry policy')?.text).toBe(PINNED.content)
    expect(result.withinBudget).toBe(true)
  })

  it('pinned content alone exceeding the budget is reported honestly, not truncated', () => {
    const huge = skill('skill-huge', 'huge', 'x'.repeat(2_000), 500)
    const result = compilePrompt({ ...baseInput, pinnedSkills: [huge], budgetTokens: 100 })
    expect(result.withinBudget).toBe(false)
    expect(result.sections.find((s) => s.name === 'skill: huge')?.text).toBe('x'.repeat(2_000))
  })
})

describe('skills materialization (inv.row13)', () => {
  it('writes attached skills into .agents/skills/ and .grok/skills/ of the workspace', async () => {
    const { materializeSkills } = await import('./materialize')
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-ws-'))
    try {
      const written = materializeSkills(workspace, [AVAILABLE, PINNED], { manifestDir: path.join(workspace, '..', 'manifests') })
      expect(written.some((f) => f.endsWith(path.join('.agents', 'skills', 'skill-pdf', 'SKILL.md')))).toBe(true)
      expect(written.some((f) => f.endsWith(path.join('.grok', 'skills', 'skill-retry', 'SKILL.md')))).toBe(true)
      const content = fs.readFileSync(path.join(workspace, '.agents', 'skills', 'skill-pdf', 'SKILL.md'), 'utf8')
      expect(content).toContain(AVAILABLE.content)
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })
})

describe('skills materialization — P7 review hardening', () => {
  it('writes native <id>/SKILL.md packages with frontmatter, both destinations', async () => {
    const { materializeSkills } = await import('./materialize')
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-ws-'))
    try {
      materializeSkills(workspace, [AVAILABLE], { manifestDir: path.join(workspace, '..', 'manifests') })
      const pkg = path.join(workspace, '.agents', 'skills', 'skill-pdf', 'SKILL.md')
      const content = fs.readFileSync(pkg, 'utf8')
      expect(content).toContain('---\nname: skill-pdf')  // native name matches the package directory
      expect(content).toContain('description:')
      expect(content).toContain('Split, merge and fill forms.')
      expect(fs.existsSync(path.join(workspace, '.grok', 'skills', 'skill-pdf', 'SKILL.md'))).toBe(true)
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('reconciles detached skills via the ownership manifest', async () => {
    const { materializeSkills } = await import('./materialize')
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-ws-'))
    try {
      materializeSkills(workspace, [AVAILABLE, PINNED], { manifestDir: path.join(workspace, '..', 'manifests') })
      expect(fs.existsSync(path.join(workspace, '.agents', 'skills', 'skill-retry', 'SKILL.md'))).toBe(true)
      // second call detaches the retry skill: its package is removed
      materializeSkills(workspace, [AVAILABLE], { manifestDir: path.join(workspace, '..', 'manifests') })
      expect(fs.existsSync(path.join(workspace, '.agents', 'skills', 'skill-retry', 'SKILL.md'))).toBe(false)
      expect(fs.existsSync(path.join(workspace, '.agents', 'skills', 'skill-pdf', 'SKILL.md'))).toBe(true)
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })
})

describe('context compiler — P7 review r1 regressions', () => {
  it('a task that fits is never pushed out of budget by the truncation marker', () => {
    // no skills: the task alone vs the budget — a fit must stay a fit
    const result = compilePrompt({ task: 'a', budgetTokens: 1, pinnedSkills: [], availableSkills: [] })
    const task = result.sections.find((s) => s.name === 'task')
    expect(task?.truncated).toBe(false)
    expect(result.withinBudget).toBe(true)
  })

  it('one token over budget truncates with the marker and lands within budget', () => {
    // exact boundary: no skills, task body of 5 tokens, budget 4 — one token
    // over; after the shrink the 4-token marked tail fits exactly
    const result = compilePrompt({ task: 'a'.repeat(17), budgetTokens: 4, pinnedSkills: [], availableSkills: [] })
    const task = result.sections.find((s) => s.name === 'task')
    expect(task?.truncated).toBe(true)
    expect(task?.text).toContain('[truncated]')
    expect(result.withinBudget).toBe(true)
  })

  it('index eviction is canonical: attachment order does not change the result', () => {
    // budget 65 forces REAL eviction (both index lines + pinned + task exceed it
    // once wrapper overhead is counted); canonical id order drops skill-pdf in
    // both permutations
    const aaa = skill('skill-aaa', 'aaa', 'aaa', 5)
    const first = compilePrompt({ ...baseInput, availableSkills: [AVAILABLE, aaa], budgetTokens: 65 })
    const second = compilePrompt({ ...baseInput, availableSkills: [aaa, AVAILABLE], budgetTokens: 65 })
    expect(first.sections.find((s) => s.name === 'skills-index')?.text).toBe(
      second.sections.find((s) => s.name === 'skills-index')?.text,
    )
    // the retained line is the canonical survivor (skill-aaa); skill-pdf dropped
    expect(first.sections.find((s) => s.name === 'skills-index')?.truncated).toBe(true)
    expect(first.sections.find((s) => s.name === 'skills-index')?.text).toContain('skill-aaa')
    expect(first.sections.find((s) => s.name === 'skills-index')?.text).not.toContain('skill-pdf')
  })
})

describe('context compiler — canonical prompt artifact (P7 review)', () => {
  it('promptText serializes every section — the dry-run renders exactly this', async () => {
    const result = compilePrompt({
      ...baseInput,
      availableSkills: [AVAILABLE],
    })
    expect(result.promptText).toContain('<skills-index>')
    expect(result.promptText).toContain('.agents/skills/skill-pdf/SKILL.md')
    expect(result.promptText).toContain('<skill: retry policy>')
    expect(result.promptText).toContain('Retry policy: cap 2 attempts')
    expect(result.promptText).toContain(baseInput.task)
  })
})

describe('skills materialization — P7 review r3 regressions', () => {
  it('refuses to overwrite a foreign package and never deletes outside ownership', async () => {
    const { materializeSkills } = await import('./materialize')
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-ws-'))
    try {
      // a FOREIGN package exists (not ours) where a skill would land
      const foreign = path.join(workspace, '.agents', 'skills', 'skill-pdf')
      fs.mkdirSync(foreign, { recursive: true })
      fs.writeFileSync(path.join(foreign, 'SKILL.md'), 'foreign content')
      expect(() => materializeSkills(workspace, [AVAILABLE], { manifestDir: path.join(workspace, '..', 'manifests') })).toThrow(/unowned package/)
      expect(fs.readFileSync(path.join(foreign, 'SKILL.md'), 'utf8')).toBe('foreign content')
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('a corrupt ownership manifest refuses the workspace instead of guessing', async () => {
    const { materializeSkills } = await import('./materialize')
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-ws-'))
    const manifestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-manifests-'))
    fs.writeFileSync(
      path.join(manifestDir, `${Buffer.from(fs.realpathSync(workspace)).toString('base64url')}.json`),
      '{ not json',
    )
    expect(() => materializeSkills(workspace, [AVAILABLE], { manifestDir })).toThrow(/corrupt ownership manifest/)
    fs.rmSync(workspace, { recursive: true, force: true })
    fs.rmSync(manifestDir, { recursive: true, force: true })
  })
})

describe('skills materialization — P7 review r7 sentinel tests', () => {
  it('a symlinked SKILL.md is replaced contained — the external target survives', async () => {
    const { materializeSkills } = await import('./materialize')
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-ws-'))
    const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-out-')), 'secret.md')
    fs.writeFileSync(outside, 'secret')
    try {
      // first run establishes ownership of the package
      materializeSkills(workspace, [AVAILABLE], { manifestDir: path.join(workspace, '..', 'manifests') })
      const pkg = path.join(workspace, '.agents', 'skills', 'skill-pdf')
      // then the SKILL.md is swapped for a symlink to an external target
      fs.rmSync(path.join(pkg, 'SKILL.md'))
      fs.symlinkSync(outside, path.join(pkg, 'SKILL.md'))
      materializeSkills(workspace, [AVAILABLE], { manifestDir: path.join(workspace, '..', 'manifests') })
      // the symlink is dropped and replaced by a contained regular file
      expect(fs.lstatSync(path.join(pkg, 'SKILL.md')).isSymbolicLink()).toBe(false)
      expect(fs.readFileSync(path.join(pkg, 'SKILL.md'), 'utf8')).toContain('Split, merge')
      // the external target is untouched
      expect(fs.readFileSync(outside, 'utf8')).toBe('secret')
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
      fs.rmSync(path.dirname(outside), { recursive: true, force: true })
    }
  })

  it('a symlinked skills ancestor refuses materialization (write/delete escape)', async () => {
    const { materializeSkills } = await import('./materialize')
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-ws-'))
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-out-'))
    fs.symlinkSync(outside, path.join(workspace, '.agents'))
    try {
      expect(() => materializeSkills(workspace, [AVAILABLE], { manifestDir: path.join(workspace, '..', 'manifests') })).toThrow(/symlinked path component/)
      expect(fs.readdirSync(outside)).toHaveLength(0) // nothing written through the link
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })

  it('owned packages refresh when bytes drift or SKILL.md goes missing', async () => {
    const { materializeSkills } = await import('./materialize')
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-ws-'))
    try {
      materializeSkills(workspace, [AVAILABLE], { manifestDir: path.join(workspace, '..', 'manifests') })
      const pkg = path.join(workspace, '.agents', 'skills', 'skill-pdf')
      // content drift: repair on next call
      fs.writeFileSync(pkg ? path.join(pkg, 'SKILL.md') : '', 'drifted')
      const drifted = path.join(workspace, '.agents', 'skills', 'skill-pdf', 'SKILL.md')
      fs.writeFileSync(drifted, 'drifted')
      materializeSkills(workspace, [AVAILABLE], { manifestDir: path.join(workspace, '..', 'manifests') })
      expect(fs.readFileSync(drifted, 'utf8')).toContain('Split, merge')
      // missing file: repair on next call
      fs.rmSync(path.join(workspace, '.grok', 'skills', 'skill-pdf', 'SKILL.md'))
      materializeSkills(workspace, [AVAILABLE], { manifestDir: path.join(workspace, '..', 'manifests') })
      expect(fs.existsSync(path.join(workspace, '.grok', 'skills', 'skill-pdf', 'SKILL.md'))).toBe(true)
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })
})

describe('context compiler — P7 review r8 truncation retention', () => {
  it('binary search retains the LONGEST fitting prefix across rounding boundaries', () => {
    // 0.8-steps would drop to 160 chars (40 tok); the search finds ~168 chars
    const task = 'word '.repeat(40) // 200 chars, 50 tokens
    const result = compilePrompt({ task, budgetTokens: 45, pinnedSkills: [], availableSkills: [] })
    const taskSection = result.sections.find((s) => s.name === 'task')
    expect(taskSection?.truncated).toBe(true)
    expect(result.withinBudget).toBe(true)
    // strictly better than the old 0.8 shrink and within the budget
    expect(taskSection!.text.length).toBeGreaterThan(160)
  })
})

describe('skills materialization — P7 review r9 regressions', () => {
  it('a forged in-workspace manifest grants no ownership (manifest is app-owned)', async () => {
    const { materializeSkills } = await import('./materialize')
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-ws-'))
    try {
      // forge the legacy in-workspace manifest marking everything owned
      fs.mkdirSync(path.join(workspace, '.ultra'), { recursive: true })
      fs.writeFileSync(
        path.join(workspace, '.ultra', `${Buffer.from(fs.realpathSync(workspace)).toString('base64url')}.json`),
        JSON.stringify({ '.agents/skills/skill-pdf': true }),
      )
      const foreign = path.join(workspace, '.agents', 'skills', 'skill-pdf')
      fs.mkdirSync(foreign, { recursive: true })
      fs.writeFileSync(path.join(foreign, 'SKILL.md'), 'foreign content')
      // the forged manifest must NOT authorize overwriting the foreign package
      const appOwned = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-app-'))
      expect(() =>
        materializeSkills(workspace, [AVAILABLE], { manifestDir: appOwned }),
      ).toThrow(/unowned package/)
      expect(fs.readFileSync(path.join(foreign, 'SKILL.md'), 'utf8')).toBe('foreign content')
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('a dangling owned SKILL.md symlink is replaced contained, target untouched', async () => {
    const { materializeSkills } = await import('./materialize')
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-ws-'))
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-out-'))
    try {
      const appOwned = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-app-'))
      materializeSkills(workspace, [AVAILABLE], { manifestDir: appOwned })
      const pkg = path.join(workspace, '.agents', 'skills', 'skill-pdf')
      const danglingTarget = path.join(outsideDir, 'does-not-exist-yet.md')
      fs.rmSync(path.join(pkg, 'SKILL.md'))
      fs.symlinkSync(danglingTarget, path.join(pkg, 'SKILL.md')) // dangling: target absent
      materializeSkills(workspace, [AVAILABLE], { manifestDir: appOwned })
      expect(fs.lstatSync(path.join(pkg, 'SKILL.md')).isSymbolicLink()).toBe(false)
      expect(fs.existsSync(danglingTarget)).toBe(false) // never created through the link
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
      fs.rmSync(outsideDir, { recursive: true, force: true })
    }
  })

  it('skills-component symlinks are refused before any mutation', async () => {
    const { materializeSkills } = await import('./materialize')
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-ws-'))
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-out-'))
    const appOwned = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-app-'))
    try {
      fs.mkdirSync(path.join(workspace, '.agents'))
      fs.symlinkSync(outside, path.join(workspace, '.agents', 'skills'))
      expect(() => materializeSkills(workspace, [AVAILABLE], { manifestDir: appOwned })).toThrow(/symlinked path component/)
      expect(fs.readdirSync(outside)).toHaveLength(0)
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })
})
