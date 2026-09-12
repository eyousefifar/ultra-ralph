import { test, expect } from './fixtures'

// P8 Memory & Context screen: the memory service browser and the per-node
// context compiler preview (memory-context frame).
test.describe(() => {
  test('the Memory browser renders spaces, recall, write path and dreaming', async ({ win }) => {
    await win.setViewportSize({ width: 1680, height: 1050 })
    await win.getByTestId('tab-memory').click()

    await expect(win.getByText('MEMORY SERVICE')).toBeVisible()
    await expect(win.getByTestId('memory-space-projects')).toContainText('1,204')
    await expect(win.getByTestId('memory-space-style-guides')).toContainText('86')
    await expect(win.getByTestId('memory-space-fact-log')).toContainText('3,917')
    await expect(win.getByTestId('recall-mode-standard')).toBeVisible()
    await expect(win.getByTestId('recall-mode-deep')).toBeVisible()
    await expect(win.getByText('observe')).toBeVisible()
    await expect(win.getByText('3 proposals queued')).toBeVisible()
    await expect(win.getByText('blocks — trusted caller context')).toBeVisible()
  })

  test('recall mode is interactive and drives the compiler preview', async ({ win }) => {
    await win.getByTestId('tab-memory').click()

    // standard: the base preview
    await expect(win.getByTestId('memory-preview')).toContainText('[u-4877]')

    // switching to deep packs one more unit into the compiler preview
    await win.getByTestId('recall-mode-deep').click()
    await expect(win.getByTestId('memory-preview')).toContainText('[u-3388]')

    // the compiler MODE chips reflect — and set — the same state
    await expect(win.getByTestId('memory-mode')).toContainText('deep')
    await win.getByTestId('memory-mode-standard').click()
    await expect(win.getByTestId('memory-preview')).not.toContainText('[u-3388]')
  })

  test('the context compiler preview shows the budget breakdown and rules', async ({ win }) => {
    await win.getByTestId('tab-memory').click()
    await expect(win.getByText('Context compiler — node: Summarize')).toBeVisible()
    await expect(win.getByTestId('memory-budget-total')).toContainText('2,000 tok')
    await expect(win.getByTestId('memory-budget-total')).toBeVisible()
    await expect(win.getByTestId('memory-budget-blocks')).toBeVisible()
    await expect(win.getByTestId('memory-budget-recall')).toBeVisible()
    await expect(win.getByTestId('memory-rules')).toContainText('pack(): units sorted by score')
    await expect(win.getByTestId('memory-preview')).toContainText('1,300 / 2,000 tok · 0 conflicts')
  })
})
