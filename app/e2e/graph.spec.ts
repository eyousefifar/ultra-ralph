import { expect, type Page } from '@playwright/test'
import { test } from './fixtures'

test.describe.serial(() => {
  test('creates two nodes, wires them, and inspects the edge', async ({ win }) => {
    test.setTimeout(30_000)
    await win.setViewportSize({ width: 1680, height: 1050 })

    // create two agent nodes from the toolbar
    await win.getByTestId('add-agent').click()
    await win.getByTestId('add-agent').click()
    await expect(win.getByTestId('graph-canvas').locator('[data-testid^="node-card-"]')).toHaveCount(2)

    // drag-to-wire: source handle of node 1 → target handle of node 2
    const src = win.getByTestId('handle-src-node-1')
    const tgt = win.getByTestId('handle-tgt-node-2')
    const srcBox = (await src.boundingBox())!
    const tgtBox = (await tgt.boundingBox())!
    expect(srcBox && tgtBox).toBeTruthy()
    await win.mouse.move(srcBox.x + srcBox.width / 2, srcBox.y + srcBox.height / 2)
    await win.mouse.down()
    await win.mouse.move(tgtBox.x + tgtBox.width / 2, tgtBox.y + tgtBox.height / 2, { steps: 8 })
    await win.mouse.up()

    await expect(win.locator('.react-flow__edge')).toHaveCount(1)

    // edge inspector: TYPE + ON THE WIRE + run history
    await win.locator('.react-flow__edge').click()
    await expect(win.getByTestId('inspector-type')).toHaveText('data')
    await expect(win.getByTestId('inspector-wire')).toContainText('json')
    await expect(win.getByTestId('inspector-history')).toContainText('idle')

    // pane click deselects: inspector closes
    await win.locator('.react-flow__pane').click({ position: { x: 600, y: 500 } })
    await expect(win.getByTestId('inspector-empty')).toBeVisible()

    // reselect the edge: inspector returns
    await win.locator('.react-flow__edge').click()
    await expect(win.getByTestId('inspector-type')).toHaveText('data')
  })

  test('blocks a fan-in mismatch at the reduce node with a reason', async ({ win }) => {
    test.setTimeout(30_000)
    await win.setViewportSize({ width: 1680, height: 1050 })

    // text agent → reduce: admitted, reduce input becomes text
    await win.getByTestId('add-text').click()
    await win.getByTestId('add-reduce').click()
    await wire(win, 'node-1', 'node-2')
    // the admitted edge is a fan-in edge (reduce target)
    await win.locator('.react-flow__edge').click()
    await expect(win.getByTestId('inspector-type')).toHaveText('fan-in')

    // json agent → same reduce: fan-in kinds now disagree → blocked with reason
    await win.getByTestId('add-agent').click()
    await wire(win, 'node-4', 'node-2')

    await expect(win.getByTestId('graph-error')).toContainText('fan-in mismatch')
    // the blocked edge must NOT appear: only the first admitted edge remains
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
  await win.mouse.move(tgtBox.x + tgtBox.width / 2, tgtBox.y + tgtBox.height / 2, { steps: 8 })
  await win.mouse.up()
}

