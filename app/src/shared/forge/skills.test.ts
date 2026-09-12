import { Value } from '@sinclair/typebox/value'
import {
  SkillSpec,
  validateSkillFiles,
  type SkillFileT,
  type SkillSpecT,
} from './skills'
import { countTokens, MAX_DIFF_LINES } from './token-count'

const spec = (overrides: Partial<SkillSpecT> = {}): SkillSpecT => {
  return {
    id: 'skill-pdf',
    name: 'pdf',
    description: 'pdf — creation, extraction & forms',
    tokens: 320,
    content: '# pdf\nSplit, merge and fill forms.',
    source: 'builtin',
    ...overrides,
  }
}

describe('skill spec contract (inv.row14)', () => {
  it('accepts a well-formed skill spec', () => {
    expect(Value.Check(SkillSpec, spec())).toBe(true)
  })

  it('rejects ids outside the skill- slug namespace and unknown sources', () => {
    expect(Value.Check(SkillSpec, spec({ id: 'pdf' }))).toBe(false)
    expect(Value.Check(SkillSpec, spec({ source: 'vibes' } as never))).toBe(false)
  })

  it('rejects empty names, descriptions and content', () => {
    expect(Value.Check(SkillSpec, spec({ name: '' }))).toBe(false)
    expect(Value.Check(SkillSpec, spec({ description: '' }))).toBe(false)
    expect(Value.Check(SkillSpec, spec({ content: '' }))).toBe(false)
  })

  it('rejects negative token counts', () => {
    expect(Value.Check(SkillSpec, spec({ tokens: -1 }))).toBe(false)
  })
})

describe('skill file import (inv.row14 — never mutate originals)', () => {
  it('parses markdown files: filename is the id, the first heading is the name', () => {
    const files: SkillFileT[] = [
      {
        name: 'pdf-skill.md',
        content: '# pdf\nSplit, merge and fill forms.\n\n§ limits caps output size.',
      },
    ]
    const result = validateSkillFiles(files)
    expect(result.imported).toHaveLength(1)
    expect(result.imported[0]).toMatchObject({ id: 'skill-pdf-skill', name: 'pdf', source: 'imported' })
    expect(result.imported[0].content).toContain('§ limits caps output size.')
    expect(result.rejected).toHaveLength(0)
  })

  it('rejects files without a heading or a usable slug, with reasons', () => {
    const files: SkillFileT[] = [
      { name: 'no-heading.md', content: 'just some text without a markdown heading' },
      { name: 'Not A Slug.md', content: '# named\nbody' },
    ]
    const result = validateSkillFiles(files)
    expect(result.imported).toHaveLength(0)
    expect(result.rejected).toHaveLength(2)
    expect(result.rejected[0].reason).toMatch(/heading/)
    expect(result.rejected[1].reason).toMatch(/slug/)
  })

  it('import never mutates the source: original file strings are untouched', () => {
    const content = '# pdf\nbody'
    const files: SkillFileT[] = [{ name: 'pdf-skill.md', content }]
    const result = validateSkillFiles(files)
    expect(result.imported[0].content).toBe(content) // copied verbatim
    expect(content).toBe('# pdf\nbody') // original unchanged
  })
})

describe('token counting (inv.row12)', () => {
  it('estimates tokens deterministically at ~4 chars per token', () => {
    expect(countTokens('')).toBe(0)
    expect(countTokens('abcd')).toBe(1)
    expect(countTokens('abcde')).toBe(2) // ceil
    expect(countTokens('a\nb\nc\nd')).toBe(2) // 7 chars, ceil(7/4)
  })

  it('counts are stable across calls (the dry-run/compiled invariant)', () => {
    const text = 'same text'.repeat(50)
    expect(countTokens(text)).toBe(countTokens(text))
  })

  it('the line ceiling stays importable from the token module', () => {
    expect(MAX_DIFF_LINES).toBeGreaterThan(0)
  })
})

describe('skill import — P7 review r2 regressions', () => {
  it('an indentation-only heading inside a fenced block is not a name', () => {
    const files: SkillFileT[] = [
      { name: 'fenced.md', content: '```\n# not a heading inside a fence\n```\n\n# real name\nbody' },
    ]
    const result = validateSkillFiles(files)
    expect(result.imported[0]?.name).toBe('real name')
  })

  it('extensionless files are refused', () => {
    const result = validateSkillFiles([{ name: 'pdf-skill', content: '# pdf\nbody' }])
    expect(result.imported).toHaveLength(0)
    expect(result.rejected[0].reason).toMatch(/\.md/)
  })
})

describe('skill import — P7 review r4 regressions', () => {
  it('a 4-backtick opener requires a 4-backtick closer before headings count', () => {
    // the ```` opener is still open at the ``` line — the heading is fenced
    const files: SkillFileT[] = [
      { name: 'fenced.md', content: '````md\n# not a heading\n```\n# real name\nbody' },
    ]
    const result = validateSkillFiles(files)
    expect(result.imported).toHaveLength(0)
    expect(result.rejected[0].reason).toMatch(/heading/)
  })

  it('rejects malformed slugs (trailing/doubled hyphens)', () => {
    const result = validateSkillFiles([
      { name: 'trailing-.md', content: '# x\nbody' },
      { name: 'dou--ble.md', content: '# x\nbody' },
    ])
    expect(result.imported).toHaveLength(0)
    expect(result.rejected).toHaveLength(2)
  })
})
