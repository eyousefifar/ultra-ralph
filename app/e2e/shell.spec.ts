import { test, expect } from './fixtures'

const TABS = ['graph', 'timeline', 'forge', 'studio', 'memory'] as const

test('tab shell exposes the five surfaces and switches the active panel', async ({ win }) => {
  for (const id of TABS) {
    await expect(win.getByTestId(`tab-${id}`)).toBeVisible()
  }

  await win.getByTestId('tab-timeline').click()
  await expect(win.getByTestId('tab-timeline')).toHaveAttribute('aria-selected', 'true')
  await expect(win.getByTestId('tab-panel')).toContainText('No log lines yet')

  await win.getByTestId('tab-forge').click()
  await expect(win.getByTestId('tab-panel')).toContainText('Forge')
})
