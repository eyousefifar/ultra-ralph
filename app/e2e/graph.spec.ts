import { expect, type Page } from '@playwright/test'
import { test } from './fixtures'

const EDGE_SENTENCE = 'Both agents are registered with this flow. Who places the call is not decided yet.'

test.describe.serial(() => {
  test('drags the connect dot, shows one unlabeled edge, and undoes a delete', async ({ win }) => {
    test.setTimeout(30_000)
    await win.setViewportSize({ width: 1680, height: 1050 })

    await win.getByTestId('add-agent').click()
    await win.getByTestId('add-agent').click()
    const cards = win.getByTestId('graph-canvas').locator('[data-testid^="node-card-"]')
    await expect(cards).toHaveCount(2)
    const first = (await cards.nth(0).getAttribute('data-testid'))!.replace('node-card-', '')
    const second = (await cards.nth(1).getAttribute('data-testid'))!.replace('node-card-', '')
    await wire(win, first, second)

    await expect(win.locator('.react-flow__edge')).toHaveCount(1)
    await expect(win.getByTestId('edge-label')).toHaveCount(0)

    await win.locator('.react-flow__edge').click()
    await expect(win.getByTestId('inspector-edge-copy')).toHaveText(EDGE_SENTENCE)

    await win.keyboard.press('Delete')
    await expect(win.locator('.react-flow__edge')).toHaveCount(0)
    await win.keyboard.press('Meta+z')
    await expect(win.locator('.react-flow__edge')).toHaveCount(1)
  })

  test('the canvas shows a minimap', async ({ win }) => {
    await expect(win.locator('.react-flow__minimap')).toBeVisible()
  })
})

async function wire(win: Page, sourceId: string, targetId: string): Promise<void> {
  const src = win.getByTestId(`handle-src-${sourceId}`)
  const tgt = win.getByTestId(`handle-tgt-${targetId}`)
  const srcBox = (await src.boundingBox())!
  const tgtBox = (await tgt.boundingBox())!
  expect(srcBox && tgtBox).toBeTruthy()
  await win.mouse.move(srcBox.x + srcBox.width / 2, srcBox.y + srcBox.height / 2)
  await win.mouse.down()
  await win.mouse.move(tgtBox.x + tgtBox.width / 2, tgtBox.y + tgtBox.height / 2, { steps: 12 })
  await win.mouse.up()
}
