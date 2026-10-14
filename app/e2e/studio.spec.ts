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

test('versions grow past v8: publish follows the draft rule, restore and patches keep creating', async ({ win }) => {
  // The design-shot "v8 ceiling" was superseded: the store grows versions
  // unboundedly (prompt-store.test.ts — "accepting a patch past v8 stores
  // version 9 rather than refusing"); publish is enabled exactly for drafts.
  await win.getByTestId('tab-studio').click()
  await win.getByTestId('patch-generate').click()
  await win.getByTestId('patch-accept').click()
  await expect(win.getByTestId('prompt-version-8')).toBeVisible()
  // v8 is a draft: publish offers the next version
  await expect(win.getByTestId('prompt-publish')).toBeEnabled()
  await expect(win.getByTestId('prompt-publish')).toContainText('Publish → v9')
  // a frozen version is not publishable
  await win.getByTestId('prompt-version-5').click()
  await expect(win.getByTestId('prompt-publish')).toBeDisabled()
  // restore copies frozen v5 into a new draft (select cleared the proposal)
  await win.getByTestId('prompt-restore-5').click()
  await expect(win.getByTestId('prompt-version-9')).toBeVisible()
  await expect(win.getByTestId('prompt-status-strip')).toContainText('v9')
  // patches keep creating: v9 → v10
  await win.getByTestId('patch-generate').click()
  await win.getByTestId('patch-accept').click()
  await expect(win.getByTestId('prompt-version-10')).toBeVisible()
})
