import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from './fixtures'

// P7 Forge + Library (inventory rows 14–16): skill library import/validate,
// attach skills with pinned/available modes + budget meter, and the dry-run
// preview matching the compiled prompt.
test.describe(() => {
  test('the library validates skills and lists created entries', async ({ win }) => {
    await win.setViewportSize({ width: 1680, height: 1050 })
    await win.getByTestId('tab-forge').click()

    // invalid: an empty name is refused with a visible reason
    await win.getByTestId('library-add').click()
    await expect(win.getByTestId('forge-error')).toContainText('name')

    // valid: create a skill — it lands in the library with its token estimate
    await win.getByTestId('library-skill-name').fill('pdf skill')
    await win.getByTestId('library-skill-content').fill('# pdf\nSplit, merge and fill forms.')
    await win.getByTestId('library-add').click()
    await expect(win.getByTestId('library-skill-skill-pdf-skill')).toBeVisible()
    await expect(win.getByTestId('library-skill-skill-pdf-skill')).toContainText('tok')
    await expect(win.getByTestId('forge-error')).toHaveCount(0)
  })

  test('importing a local directory copies skills and never mutates the source (inv.row14)', async ({ win }) => {
    await win.getByTestId('tab-forge').click()
    await win.getByTestId('surface-forge').click()
    await win.getByTestId('surface-library').click()

    // real source directory with one valid and one unparsable file
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-import-'))
    const before = { 'good-skill.md': '# good skill\nBody of the good skill.\n', 'broken.md': 'no heading here\n' }
    for (const [name, content] of Object.entries(before)) fs.writeFileSync(path.join(dir, name), content)

    await win.getByTestId('library-import-dir').fill(dir)
    await win.getByTestId('library-import').click()

    // the valid file became a library skill
    await expect(win.getByTestId('library-skill-skill-good-skill')).toBeVisible()
    // the unparsable file was rejected with a visible reason, not imported
    await expect(win.getByTestId('library-skill-skill-broken')).toHaveCount(0)
    await expect(win.getByTestId('import-rejects')).toContainText('no markdown heading')

    // source directory untouched: same files, same contents
    for (const [name, content] of Object.entries(before)) {
      expect(fs.readFileSync(path.join(dir, name), 'utf8')).toBe(content)
    }
    fs.rmSync(dir, { recursive: true, force: true })
  })

  test('attaching a skill drives the budget meter and the mode toggles its cost', async ({ win }) => {
    await win.getByTestId('tab-graph').click()
    await win.getByTestId('add-agent').click()
    await win.getByTestId('tab-forge').click()

    // library surface: add a heavy skill (400 chars ≈ 100 tok)
    await win.getByTestId('library-skill-name').fill('heavy skill')
    await win.getByTestId('library-skill-content').fill('x'.repeat(400))
    await win.getByTestId('library-add').click()

    // attach surface: pin it to the node
    await win.getByTestId('surface-forge').click()
    await win.getByTestId('attach-node-select').selectOption('node-1')
    await win.getByTestId(`attach-skill-skill-heavy-skill`).click()

    const meter = win.getByTestId('budget-meter')
    await expect(meter).toContainText('100 / 2000 tok')

    // available mode costs only an index line — the meter drops
    await win.getByTestId(`attach-mode-skill-heavy-skill`).selectOption('available')
    await expect(meter).not.toContainText('100 / 2000 tok')
    await expect(meter).toContainText('/ 2000 tok')
  })

  test('the dry-run preview matches the compiled prompt (inv.row16)', async ({ win }) => {
    await win.getByTestId('tab-graph').click()
    await win.getByTestId('add-agent').click()
    await win.getByTestId('tab-forge').click()

    // library surface: create both skills
    await win.getByTestId('library-skill-name').fill('pdf skill')
    await win.getByTestId('library-skill-content').fill('# pdf\nSplit, merge and fill forms.')
    await win.getByTestId('library-add').click()
    await win.getByTestId('library-skill-name').fill('index skill')
    await win.getByTestId('library-skill-content').fill('# index skill\nLookup helper.')
    await win.getByTestId('library-add').click()

    // attach surface: pin pdf, make index-skill available
    await win.getByTestId('surface-forge').click()
    await win.getByTestId('attach-node-select').selectOption('node-1')
    await win.getByTestId(`attach-skill-skill-pdf-skill`).click()
    await win.getByTestId(`attach-skill-skill-index-skill`).click()
    await win.getByTestId(`attach-mode-skill-index-skill`).selectOption('available')

    const task = 'Summarize the brief for platform engineers.'
    await win.getByTestId('dryrun-task').fill(task)

    // exact compiled prompt: the task section carries the task verbatim, the
    // pinned skill is inlined, the index lists the available skill by its
    // workspace path (L3), and the total is per-section counts vs the budget
    await expect(win.getByTestId('dryrun-section-task')).toContainText(task)
    await expect(win.getByTestId('dryrun-section-skill-pdf-skill')).toContainText('Split, merge and fill forms.')
    await expect(win.getByTestId('dryrun-section-skills-index')).toContainText('.agents/skills/skill-index-skill/SKILL.md')
    await expect(win.getByTestId('dryrun-section-skills-index')).toContainText('.grok/skills/skill-index-skill/SKILL.md')
    const taskSection = await win.getByTestId('dryrun-section-task').textContent()
    expect(taskSection).toMatch(/(\d+) tok/)
    // the canonical prompt artifact is rendered EXACTLY (store === DOM)
    const expected = await win.evaluate(
      (nodeId) =>
        (
          window as unknown as {
            __ultraTest?: { compileForNode(nodeId: string, task: string): { promptText: string } }
          }
        ).__ultraTest?.compileForNode(nodeId, 'Summarize the brief for platform engineers.').promptText,
      'node-1',
    )
    const rendered = await win.getByTestId('dryrun-prompttext').textContent()
    expect(rendered).toBe(expected)
    await expect(win.getByTestId('dryrun-total')).toContainText('/ 2000 tok')
    await expect(win.getByTestId('dryrun-total')).toContainText('within budget')
  })
})

test('library edit and remove work; batch attach attaches selected results', async ({ win }) => {
  await win.getByTestId('tab-forge').click()
  await win.getByTestId('tab-graph').click()
  await win.getByTestId('add-agent').click()
  await win.getByTestId('tab-forge').click()

  // create two skills
  for (const [name, content] of [
    ['skill one', 'one body'],
    ['skill two', 'two body'],
  ] as const) {
    await win.getByTestId('library-skill-name').fill(name)
    await win.getByTestId('library-skill-content').fill(content)
    await win.getByTestId('library-add').click()
  }
  await expect(win.getByTestId('library-skill-skill-skill-one')).toBeVisible()
  await expect(win.getByTestId('library-skill-skill-skill-two')).toBeVisible()

  // edit skill one: longer content recomputes tokens
  await win.getByTestId('library-edit-skill-skill-one').click()
  await win.getByTestId('library-skill-content').fill('one body extended with many more words')
  await win.getByTestId('library-add').click()
  const oneRow = win.getByTestId('library-skill-skill-skill-one')
  await expect(oneRow).toContainText('tok')
  await expect(oneRow).not.toContainText('2 tok') // 'one body' was 2 tok

  // remove skill two
  await win.getByTestId('library-remove-skill-skill-two').click()
  await expect(win.getByTestId('library-skill-skill-skill-two')).toHaveCount(0)

  // batch attach the remaining selection to the node
  await win.getByTestId('library-skill-skill-skill-one').click()
  await win.getByTestId('batch-attach').click()
  await win.getByTestId('surface-forge').click()
  await expect(win.getByTestId('attached-skills')).toContainText('skill one')
})

test('import sentinels: symlinks and invalid requests are refused visibly', async ({ win }) => {
  await win.getByTestId('tab-forge').click()

  // symlinked .md entry in the source dir: refused, target content not imported
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-sym-'))
  const realFile = path.join(dir, 'real.md')
  fs.writeFileSync(realFile, '# real skill\nbody')
  fs.symlinkSync(realFile, path.join(dir, 'linked.md'))

  await win.getByTestId('library-import-dir').fill(dir)
  await win.getByTestId('library-import').click()
  await expect(win.getByTestId('library-skill-skill-linked')).toHaveCount(0)
  await expect(win.getByTestId('library-skill-skill-real')).toBeVisible()

  // an invalid request is refused with a visible reason (no silent cwd scan)
  await win.getByTestId('library-import-dir').fill('')
  await win.getByTestId('library-import').click()
  await expect(win.getByTestId('import-rejects')).toContainText('invalid import request')
  fs.rmSync(dir, { recursive: true, force: true })
})
