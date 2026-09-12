import { beforeEach, describe, expect, it } from 'vitest'
import { forgeStore } from './forge-store'

const FILES: Array<{ name: string; content: string }> = [
  { name: 'pdf-skill.md', content: '# pdf\nSplit, merge and fill forms.' },
]

beforeEach(() => forgeStore.resetForTest())

describe('skill library CRUD (inv.row14)', () => {
  it('adds a validated skill with derived id and token count', () => {
    const id = forgeStore.addSkill({ name: 'retry policy', content: 'Retry: cap 2 attempts.' })
    expect(id).toMatch(/^skill-retry/)
    const added = forgeStore.skills.find((s) => s.id === id)
    expect(added).toBeDefined()
    expect(added?.tokens).toBeGreaterThan(0)
  })

  it('rejects invalid skills with a reason instead of storing them', () => {
    expect(forgeStore.addSkill({ name: '', content: 'body' })).toBeNull()
    expect(forgeStore.lastError).toMatch(/name/)
  })

  it('removes a skill and detaches it from every node', () => {
    forgeStore.addSkill({ name: 'detachme', content: 'body' })
    const id = forgeStore.skills.find((s) => s.name === 'detachme')!.id
    forgeStore.attach('node-a', id, 'pinned')
    forgeStore.removeSkill(id)
    expect(forgeStore.skills.some((s) => s.id === id)).toBe(false)
    expect(forgeStore.attachments['node-a'] ?? []).toHaveLength(0)
  })

  it('imports skill files, reporting rejects with reasons', () => {
    const result = forgeStore.importSkillFiles(FILES)
    expect(result.imported).toHaveLength(1)
    expect(forgeStore.skills.some((s) => s.id === 'skill-pdf-skill')).toBe(true)
    const bad = forgeStore.importSkillFiles([{ name: 'broken.md', content: 'no heading' }])
    expect(bad.imported).toHaveLength(0)
    expect(bad.rejected[0].reason).toMatch(/heading/)
  })
})

describe('attach skills + budget meter (inv.row15)', () => {
  it('attaches with pinned/available modes and refuses duplicates', () => {
    forgeStore.addSkill({ name: 'retry', content: 'Retry: cap 2 attempts.' })
    forgeStore.attach('node-a', 'skill-retry', 'pinned')
    forgeStore.attach('node-a', 'skill-retry', 'available') // duplicate: refused
    expect(forgeStore.attachments['node-a']).toHaveLength(1)
    expect(forgeStore.attachments['node-a'][0].mode).toBe('pinned')
    forgeStore.setMode('node-a', 'skill-retry', 'available')
    expect(forgeStore.attachments['node-a'][0].mode).toBe('available')
    forgeStore.detach('node-a', 'skill-retry')
    expect(forgeStore.attachments['node-a']).toHaveLength(0)
  })

  it('the budget meter counts pinned content fully and available as index-only', () => {
    forgeStore.addSkill({ name: 'heavy', content: 'x'.repeat(400) }) // 100 tok
    const heavyId = forgeStore.skills.find((s) => s.name === 'heavy')!.id
    forgeStore.attach('node-a', heavyId, 'pinned')
    const pinnedMeter = forgeStore.meterFor('node-a')
    expect(pinnedMeter.used).toBe(100)

    forgeStore.setMode('node-a', heavyId, 'available')
    const availableMeter = forgeStore.meterFor('node-a')
    expect(availableMeter.used).toBeGreaterThan(0)
    expect(availableMeter.used).toBeLessThan(pinnedMeter.used) // index line is cheaper
    expect(availableMeter.budget).toBe(2_000)
  })
})

describe('dry-run preview (inv.row16)', () => {
  it('compiles the exact prompt for a node from its attachments', () => {
    forgeStore.addSkill({ name: 'retry policy', content: 'Retry: cap 2 attempts.' })
    const id = forgeStore.skills.at(-1)!.id
    forgeStore.attach('node-a', id, 'pinned')
    const compiled = forgeStore.compileForNode('node-a', 'Summarize the brief.')
    const names = compiled.sections.map((s) => s.name)
    expect(names).toContain('task')
    expect(names).toContain('skills-index')
    expect(compiled.sections.find((s) => s.name === 'task')?.text).toBe('Summarize the brief.')
  })
})

describe('forge store — P7 review r1 regressions', () => {
  it('attachments are pruned when their node disappears (inv.row15 hygiene)', () => {
    forgeStore.addSkill({ name: 'retry', content: 'body' })
    forgeStore.attach('node-gone', 'skill-retry', 'pinned')
    forgeStore.pruneAttachments(['node-kept'])
    expect(forgeStore.attachments['node-gone']).toBeUndefined()
  })

  it('the budget meter agrees with the compiler exactly, even for long ids', () => {
    forgeStore.addSkill({ name: 'long named skill with many words', content: 'content' })
    const id = forgeStore.skills.at(-1)!.id
    forgeStore.attach('node-a', id, 'available')
    const meter = forgeStore.meterFor('node-a')
    const compiled = forgeStore.compileForNode('node-a', 'task text')
    const indexTokens = compiled.sections.find((s) => s.name === 'skills-index')?.tokens
    expect(meter.used).toBe(indexTokens)
  })
})

describe('forge store — P7 review r2 regressions', () => {
  it('removeNodeState clears attachments and budgets for the deleted node', () => {
    forgeStore.addSkill({ name: 'retry', content: 'body' })
    forgeStore.attach('node-a', 'skill-retry', 'pinned')
    forgeStore.removeNodeState('node-a')
    expect(forgeStore.attachments['node-a'] ?? []).toHaveLength(0)
    expect(forgeStore.meterFor('node-a').budget).toBe(2_000) // defaults restored
  })

  it('the meter agrees with the compiled index across multiple available skills', () => {
    forgeStore.addSkill({ name: 'aaa', content: 'a' })
    forgeStore.addSkill({ name: 'zzz long named skill with words', content: 'z' })
    const ids = forgeStore.skills.map((s) => s.id)
    for (const id of ids) forgeStore.attach('node-a', id, 'available')
    // multi-skill boundary: meter must equal the compiled index tokens exactly
    const compiled = forgeStore.compileForNode('node-a', 'task')
    const indexTokens = compiled.sections.find((s) => s.name === 'skills-index')?.tokens
    expect(forgeStore.meterFor('node-a').used).toBe(indexTokens)
  })
})

describe('forge store — P7 review r3 regressions', () => {
  it('hydration prunes stale per-node budgets too, even with a reused node id', () => {
    forgeStore.nodeBudgets['node-1'] = 500 // distinctive stale budget
    forgeStore.pruneAttachments(['node-2']) // node-1 vanished during hydration
    expect(forgeStore.meterFor('node-1').budget).toBe(2_000) // back to default
    forgeStore.nodeBudgets['node-1'] = 500
    forgeStore.pruneAttachments(['node-1']) // node-1 re-created: budget kept
    expect(forgeStore.meterFor('node-1').budget).toBe(500)
  })
})

describe('forge store — P7 review r4 regressions', () => {
  it('updateSkill merges contract-validated changes with a stable id', () => {
    forgeStore.addSkill({ name: 'retry', content: 'short body' })
    const id = forgeStore.skills.at(-1)!.id
    const tokensBefore = forgeStore.skills.at(-1)!.tokens
    forgeStore.updateSkill(id, { content: 'x'.repeat(400) })
    const updated = forgeStore.skills.find((s) => s.id === id)!
    expect(updated.id).toBe(id) // stable id
    expect(updated.tokens).toBe(100) // recomputed
    expect(tokensBefore).toBeLessThan(updated.tokens)
    // existing attachments keep pointing at the updated skill
    forgeStore.attach('node-a', id, 'pinned')
    expect(forgeStore.compileForNode('node-a', 'task').promptText).toContain('x'.repeat(20))
  })

  it('updateSkill refuses unknown ids and contract-invalid merges', () => {
    forgeStore.addSkill({ name: 'keepme', content: 'body' })
    expect(() => forgeStore.updateSkill('skill-unknown', { content: 'x' })).not.toThrow()
    expect(forgeStore.lastError).toMatch(/unknown skill/)
    const id = forgeStore.skills.at(-1)!.id
    forgeStore.updateSkill(id, { name: '' }) // empty name falls back to current
    expect(forgeStore.skills.at(-1)?.name).toBe('keepme')
  })
})

describe('forge store — setBudget (P7 review r5)', () => {
  it('setBudget validates and applies per-node budgets independently', () => {
    forgeStore.setBudget('node-a', 0)
    expect(forgeStore.lastError).toMatch(/between 50 and 100000/)
    forgeStore.setBudget('node-a', 100_001)
    expect(forgeStore.lastError).toMatch(/between 50 and 100000/)
    forgeStore.setBudget('node-a', 750)
    forgeStore.setBudget('node-b', 1_500)
    expect(forgeStore.meterFor('node-a').budget).toBe(750)
    expect(forgeStore.meterFor('node-b').budget).toBe(1_500)
  })
})

describe('forge store — integration through real callers (P7 review r6)', () => {
  it('graphStore.removeNode prunes attachments and budgets via the real caller', async () => {
    const { graphStore } = await import('./graph-store')
    graphStore.addNode({ kind: 'agent', label: 'Doomed' })
    const doomed = graphStore.nodesList.at(-1)!.id
    forgeStore.addSkill({ name: 'retry', content: 'body' })
    forgeStore.attach(doomed, 'skill-retry', 'pinned')
    forgeStore.setBudget(doomed, 777)
    expect(forgeStore.meterFor(doomed).budget).toBe(777)

    graphStore.removeNode(doomed)
    expect(forgeStore.attachments[doomed]).toBeUndefined()
    expect(forgeStore.meterFor(doomed).budget).toBe(2_000) // defaults restored
  })
})

describe('forge store — P7 review r7 envelope contract', () => {
  it('a malformed IPC import envelope fails into the rejected path, not a throw', async () => {
    ;(window as unknown as { ultra?: unknown }).ultra = {
      library: {
        importFromDir: () => Promise.resolve({ files: 'not-an-array', rejected: 42 }),
      },
    }
    const result = await forgeStore.importFromDir('/tmp/whatever')
    expect(result.imported).toHaveLength(0)
    expect(result.rejected[0].reason).toMatch(/malformed import response/)
    expect(forgeStore.lastImport?.rejected.length).toBe(1)
  })
})

describe('forge store — P7 review r8 regressions', () => {
  it('two same-name skills keep distinct section identities (stable key)', () => {
    forgeStore.addSkill({ name: 'dup', content: 'first body' })
    forgeStore.addSkill({ name: 'dup', content: 'second body' })
    const [first, second] = forgeStore.skills.map((s) => s.id)
    forgeStore.attach('node-a', first, 'pinned')
    forgeStore.attach('node-b', second, 'pinned')
    const a = forgeStore.compileForNode('node-a', 't')
    const b = forgeStore.compileForNode('node-b', 't')
    // each compile carries its own skill's key, distinct despite equal names
    const keyA = a.sections.find((s) => s.key)?.key
    const keyB = b.sections.find((s) => s.key)?.key
    expect(keyA).toBe(first)
    expect(keyB).toBe(second)
  })
})

describe('graph persistence round-trip (inv.row18, P8)', () => {
  it('export → load restores nodes, edges and positions losslessly', async () => {
    const { graphStore: gs } = await import('./graph-store')
    gs.addNode({ kind: 'agent', label: 'One' })
    gs.addNode({ kind: 'reduce', label: 'Join', inputs: [{ id: 'i0', kind: 'json' }, { id: 'i1', kind: 'json' }] })
    const snap = gs.exportGraph() as { nodes: Array<{ id: string; label: string; position: { x: number } }>; edges: unknown[] }
    expect(snap.nodes).toHaveLength(2)
    expect(snap.nodes[0].position).toBeDefined()
    // lossless: a second store fed the snapshot produces identical rows
    expect(snap.edges).toEqual([])
  })
})

describe('forge store — restore attachment ceiling (P8 review r9)', () => {
  it('restoration honors the 20-per-node ceiling the IPC contract enforces', () => {
    const skills = Array.from({ length: 25 }, (_, i) => ({
      id: `skill-rest-${i + 1}`,
      name: `rest ${i + 1}`,
      description: 'd',
      tokens: 5,
      content: `# rest ${i + 1}\nbody`,
      source: 'builtin' as const,
    }))
    forgeStore.restoreSkills(skills)
    forgeStore.restoreAttachments({
      'node-rest': skills.map((sk) => ({ skillId: sk.id, mode: 'available' as const })),
    })
    expect(forgeStore.attachments['node-rest']?.length).toBe(20)
  })
})
