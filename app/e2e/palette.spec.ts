import { test, expect } from './fixtures'

test('the command palette navigates to Studio', async ({ win }) => {
  await win.keyboard.press('Meta+k')
  await expect(win.getByTestId('command-palette-input')).toBeVisible()
  await win.getByTestId('palette-studio').click()
  await expect(win.getByTestId('tab-studio')).toHaveAttribute('aria-selected', 'true')
})
