import { test, expect } from './fixtures'

// P6 Prompt Studio (inv.row11): prompt versions v1…v8 + AI patch → diff →
// accept/reject → new version. The store seeds the design narrative:
// v4 archived, v5/v6 frozen, v7 draft selected.
test.describe(() => {
  test('the Studio screen exposes the version history and the draft', async ({ win }) => {
    await win.setViewportSize({ width: 1680, height: 1050 })
    await win.getByTestId('tab-studio').click()

    await expect(win.getByTestId('prompt-version-list')).toBeVisible()
    for (const v of [4, 5, 6, 7]) {
      await expect(win.getByTestId(`prompt-version-${v}`)).toBeVisible()
    }
    // the draft is selected and rendered by the editor
    await expect(win.getByTestId('prompt-editor')).toContainText('Content summarizer')
    await expect(win.getByTestId('prompt-status-strip')).toContainText('hash ')
  })

  test('AI patch → diff → accept creates the next version (inv.row11)', async ({ win }) => {
    await win.getByTestId('tab-studio').click()

    await win.getByTestId('patch-instruction').fill('harden the retry step: cap at 2 attempts')
    await win.getByTestId('patch-generate').click()

    // the proposal renders as a diff with churn stats
    await expect(win.getByTestId('merge-diff')).toBeVisible()
    await expect(win.getByTestId('diff-stats')).toContainText('+1')
    await expect(win.getByTestId('diff-stats')).toContainText('−1')

    // accept → new draft version v8, selected
    await win.getByTestId('patch-accept').click()
    await expect(win.getByTestId('prompt-version-8')).toBeVisible()
    await expect(win.getByTestId('patch-diff')).toHaveCount(0)
    // the hardened line landed in the accepted version
    await expect(win.getByTestId('prompt-editor')).toContainText('retry at most 2 times')
  })

  test('rejecting a patch discards it and keeps the draft untouched', async ({ win }) => {
    await win.getByTestId('tab-studio').click()

    await win.getByTestId('patch-generate').click()
    await expect(win.getByTestId('merge-diff')).toBeVisible()

    await win.getByTestId('patch-reject').click()
    await expect(win.getByTestId('merge-diff')).toHaveCount(0)
    // no v8 was created; the draft is unchanged
    await expect(win.getByTestId('prompt-version-8')).toHaveCount(0)
    await expect(win.getByTestId('prompt-editor')).toContainText('retry the render')
  })

  test('restore copies a frozen version into a new draft', async ({ win }) => {
    await win.getByTestId('tab-studio').click()
    await win.getByTestId('prompt-restore-6').click()

    await expect(win.getByTestId('prompt-version-8')).toBeVisible()
    // the copy carries v6's text (cite format: link only.)
    await expect(win.getByTestId('prompt-editor')).toContainText('cite format: link only.')
    await expect(win.getByTestId('prompt-status-strip')).toContainText('v8')
  })
})

test('after accepting v8 the version-creating controls are disabled', async ({ win }) => {
  await win.getByTestId('tab-studio').click()
  await win.getByTestId('patch-generate').click()
  await win.getByTestId('patch-accept').click()
  await expect(win.getByTestId('prompt-version-8')).toBeVisible()
  // the ceiling is final: no impossible v9 offers
  await expect(win.getByTestId('prompt-publish')).toBeDisabled()
  await expect(win.getByTestId('prompt-restore-5')).toBeDisabled()
  // the accepted v8 is the selected draft
  await expect(win.getByTestId('prompt-status-strip')).toContainText('v8')
  // a further proposal at v8 cannot be accepted either
  await win.getByTestId('patch-generate').click()
  await expect(win.getByTestId('patch-accept')).toBeDisabled()
})
