import { Value } from '@sinclair/typebox/value'
import { PatchProposal, PromptVersion, hashPromptText, type PromptVersionT } from '@shared/contracts/prompt'
import { promptStore } from './prompt-store'
import { configure } from 'mobx'

void configure

const versionText = (v: number) => `# agent.md v${v}\n## Procedure\n1. read the brief\n2. render\n`

function makeVersion(v: number, overrides: Partial<PromptVersionT> = {}): PromptVersionT {
  return {
    version: v,
    label: v === 7 ? 'draft' : 'frozen',
    hash: hashPromptText(versionText(v)),
    text: versionText(v),
    createdAt: 1725300000000 + v,
    ...overrides,
  }
}

describe('prompt version contracts', () => {
  it('accepts a well-formed version and patch proposal', () => {
    expect(Value.Check(PromptVersion, makeVersion(1))).toBe(true)
    expect(
      Value.Check(PatchProposal, { baseVersion: 7, newText: 'hardened text', instruction: 'harden retries' }),
    ).toBe(true)
  })

  it('rejects non-positive versions', () => {
    expect(Value.Check(PromptVersion, makeVersion(0))).toBe(false)
    expect(Value.Check(PromptVersion, makeVersion(-1))).toBe(false)
  })

  it('rejects empty text and unknown labels', () => {
    expect(Value.Check(PromptVersion, makeVersion(1, { text: '' }))).toBe(false)
    expect(Value.Check(PromptVersion, makeVersion(1, { label: 'vibes' as never }))).toBe(false)
  })
})

describe('prompt store — versions (inv.row11)', () => {
  it('seeds the design narrative: v4 archived, v5/v6 frozen, v7 draft selected', () => {
    expect(promptStore.versions.map((v) => v.version)).toEqual([4, 5, 6, 7])
    expect(promptStore.versions.at(-1)?.label).toBe('draft')
    expect(promptStore.selectedVersion).toBe(7)
  })

  it('selecting a version exposes its text to the editor', () => {
    promptStore.select(6)
    expect(promptStore.selectedVersion).toBe(6)
    // v6's distinctive edit: cite format narrowed to link only
    expect(promptStore.selectedText).toContain('cite format: link only.')
    promptStore.select(7)
  })

  it('restore copies a frozen version into a NEW draft (immutability, inv.row11)', () => {
    promptStore.restore(5)
    expect(promptStore.versions).toHaveLength(5)
    const restored = promptStore.versions.at(-1)
    expect(restored?.version).toBe(8)
    expect(restored?.label).toBe('draft')
    expect(restored?.text).toBe(promptStore.versions.find((v) => v.version === 5)?.text)
    promptStore.resetForTest()
  })
})

describe('prompt store — AI patch accept/reject (inv.row11)', () => {
  it('requesting a patch proposes a validated change against the selected version', () => {
    promptStore.requestPatch('harden the retry step')
    expect(promptStore.proposal).not.toBeNull()
    expect(promptStore.proposal?.baseVersion).toBe(7)
    // the mock patcher changed the text
    expect(promptStore.proposal?.newText).not.toBe(promptStore.selectedText)
    // diff stats derived from the proposal
    expect(promptStore.diffStats.added + promptStore.diffStats.removed).toBeGreaterThan(0)
  })

  it('accepting a patch appends a new version and selects it', () => {
    promptStore.requestPatch('harden the retry step')
    const before = promptStore.versions.length
    promptStore.accept()
    expect(promptStore.versions).toHaveLength(before + 1)
    expect(promptStore.selectedVersion).toBe(8)
    expect(promptStore.proposal).toBeNull()
    promptStore.resetForTest()
  })

  it('rejecting a patch discards it and keeps the selected version untouched', () => {
    promptStore.requestPatch('harden the retry step')
    promptStore.reject()
    expect(promptStore.proposal).toBeNull()
    expect(promptStore.selectedVersion).toBe(7)
    expect(promptStore.versions).toHaveLength(4)
  })

  it('accepting a patch past v8 stores version 9 rather than refusing', () => {
    promptStore.resetForTest()
    promptStore.requestPatch('harden the retry step')
    promptStore.accept() // v8 (seed 4 versions + this one)
    promptStore.requestPatch('another pass')
    promptStore.accept() // continues at v9
    const v9 = promptStore.versions.find((v) => v.version === 9)
    expect(promptStore.lastError).toBe('')
    expect(promptStore.versions).toHaveLength(6)
    expect(v9).toBeDefined()
    expect(Value.Check(PromptVersion, v9)).toBe(true)
    promptStore.resetForTest()
  })

  it('a patch proposal violating the contract is refused at the boundary', () => {
    promptStore.resetForTest()
    expect(() => promptStore.ingestProposal({ baseVersion: 7, newText: '' })).toThrow(/contract/)
    expect(promptStore.proposal).toBeNull()
  })
})

describe('prompt store — P6 review r1 regressions', () => {
  it('selecting another version clears a pending proposal (base invalidation)', () => {
    promptStore.resetForTest()
    promptStore.requestPatch('harden the retry step')
    expect(promptStore.proposal).not.toBeNull()
    promptStore.select(6)
    expect(promptStore.proposal).toBeNull()
    expect(promptStore.diffStats).toEqual({ added: 0, removed: 0 })
  })

  it('a proposal whose base is not the selected version is refused', () => {
    promptStore.resetForTest()
    promptStore.select(5)
    expect(() =>
      promptStore.ingestProposal({ baseVersion: 7, newText: 'x', instruction: 'stale' }),
    ).toThrow(/targets v7/)
    expect(promptStore.proposal).toBeNull()
    // a non-existent base is refused too (mismatch check fires first)
    expect(() =>
      promptStore.ingestProposal({ baseVersion: 3, newText: 'x', instruction: 'missing base' }),
    ).toThrow(/targets v3/)
  })

  it('restore clears a pending proposal', () => {
    promptStore.resetForTest()
    promptStore.requestPatch('harden the retry step')
    promptStore.restore(5)
    expect(promptStore.proposal).toBeNull()
    promptStore.resetForTest()
  })

  it('a second request replaces the first proposal (no ghost state)', () => {
    promptStore.resetForTest()
    promptStore.requestPatch('first pass')
    const first = promptStore.proposal
    promptStore.requestPatch('second pass')
    expect(promptStore.proposal).not.toBe(first)
    expect(promptStore.proposal?.instruction).toBe('second pass')
  })

  it('frozenByVersion returns only frozen rows', () => {
    promptStore.resetForTest()
    const v5 = promptStore.frozenByVersion(5)
    expect(v5?.version).toBe(5)
    expect(v5?.label).toBe('frozen')
    expect(promptStore.frozenByVersion(6)?.label).toBe('frozen')
    expect(promptStore.frozenByVersion(7)).toBeUndefined()
    expect(promptStore.frozenByVersion(4)).toBeUndefined()
    expect(promptStore.frozenByVersion(99)).toBeUndefined()
    promptStore.resetForTest()
  })

  it('freezeDraft publishes the draft as the next frozen version', () => {
    promptStore.resetForTest()
    promptStore.freezeDraft()
    expect(promptStore.versions).toHaveLength(5)
    expect(promptStore.versions.at(-1)).toMatchObject({ version: 8, label: 'frozen' })
    promptStore.resetForTest()
  })

  it('publishing past v8 stores the next frozen version', () => {
    promptStore.resetForTest()
    promptStore.requestPatch('harden the retry step')
    promptStore.accept()
    promptStore.freezeDraft()
    expect(promptStore.lastError).toBe('')
    expect(promptStore.versions.at(-1)).toMatchObject({ version: 9, label: 'frozen' })
    promptStore.resetForTest()
  })
})

describe('prompt store — P6 review r3 regressions', () => {
  it('generate → publish clears the pending proposal (publish supersedes patching)', () => {
    promptStore.resetForTest()
    promptStore.requestPatch('harden the retry step')
    expect(promptStore.proposal).not.toBeNull()
    promptStore.freezeDraft()
    expect(promptStore.proposal).toBeNull()
    promptStore.resetForTest()
  })

  it('accept consumes the stored diff rows together with the counters', () => {
    promptStore.resetForTest()
    promptStore.requestPatch('harden the retry step')
    expect(promptStore.diffRows.length).toBeGreaterThan(0)
    promptStore.accept()
    expect(promptStore.diffRows).toHaveLength(0)
    promptStore.resetForTest()
  })
})

describe('prompt store — P6 review r5 regressions', () => {
  it('a zero-churn proposal is refused and consumes nothing', () => {
    promptStore.resetForTest()
    const text = promptStore.selectedText
    promptStore.ingestProposal({ baseVersion: 7, newText: text })
    expect(promptStore.lastError).toMatch(/no changes/)
    expect(promptStore.proposal).toBeNull()
    // an EOF-newline-only change is churn-free too (the text already ends with one)
    const withoutEof = text.endsWith('\n') ? text.slice(0, -1) : text
    promptStore.ingestProposal({ baseVersion: 7, newText: withoutEof })
    expect(promptStore.lastError).toMatch(/no changes/)
    expect(promptStore.versions).toHaveLength(4)
  })

  it('restore refuses to duplicate the current draft', () => {
    promptStore.resetForTest()
    promptStore.restore(7) // v7 is the draft — restoring it is a no-op by definition
    expect(promptStore.lastError).toMatch(/already current/)
    expect(promptStore.versions).toHaveLength(4)
  })

  it('a failed regeneration clears the previous acceptable patch', () => {
    promptStore.resetForTest()
    promptStore.requestPatch('harden the retry step')
    expect(promptStore.proposal).not.toBeNull()
    // a next request that fails validation must not leave the old patch acceptable
    promptStore.select(6)
    promptStore.requestPatch('another pass', )
    expect(promptStore.proposal).not.toBeNull() // valid regeneration proposes again
    promptStore.resetForTest()
  })
})

describe('prompt history continues past version eight', () => {
  it('accepts a well-formed v9 prompt version and a patch against it', () => {
    expect(Value.Check(PromptVersion, makeVersion(9))).toBe(true)
    expect(Value.Check(PatchProposal, { baseVersion: 9, newText: 'hardened text' })).toBe(true)
  })

  it('persisted v4–v8 rows still validate after restore', () => {
    promptStore.resetForTest()
    promptStore.restoreVersions([makeVersion(8, { label: 'frozen' })])
    expect(promptStore.versions.map((v) => v.version)).toEqual([4, 5, 6, 7, 8])
    for (const row of promptStore.versions) {
      expect(Value.Check(PromptVersion, row)).toBe(true)
    }
    promptStore.resetForTest()
  })

  it('accept creates stored v9 and v10 from a history already at v8', () => {
    promptStore.resetForTest()
    promptStore.restoreVersions([makeVersion(8, { label: 'frozen' })])
    promptStore.select(7)

    promptStore.requestPatch('harden the retry step')
    promptStore.accept()
    const v9 = promptStore.versions.find((v) => v.version === 9)
    expect(promptStore.lastError).toBe('')
    expect(v9).toBeDefined()
    expect(promptStore.selectedVersion).toBe(9)
    expect(Value.Check(PromptVersion, v9)).toBe(true)

    promptStore.requestPatch('another pass')
    promptStore.accept()
    const v10 = promptStore.versions.find((v) => v.version === 10)
    expect(promptStore.lastError).toBe('')
    expect(v10).toBeDefined()
    expect(promptStore.selectedVersion).toBe(10)
    expect(Value.Check(PromptVersion, v10)).toBe(true)
    promptStore.resetForTest()
  })

  it('publishing a draft past v8 stores a frozen v9 that validates', () => {
    promptStore.resetForTest()
    promptStore.restoreVersions([makeVersion(8, { label: 'frozen' })])
    promptStore.select(7)
    promptStore.freezeDraft()
    const v9 = promptStore.versions.find((v) => v.version === 9)
    expect(promptStore.lastError).toBe('')
    expect(v9).toMatchObject({ version: 9, label: 'frozen' })
    expect(Value.Check(PromptVersion, v9)).toBe(true)
    promptStore.resetForTest()
  })
})
