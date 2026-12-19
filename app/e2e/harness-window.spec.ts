import type { ElectronApplication, Page } from '@playwright/test'
import { expect, test } from './fixtures'

interface HostHandle {
  open(input: unknown): Promise<{ id: string }>
  wait(input: unknown): Promise<{ type: string; windowId: string }>
  screenshot(input: unknown): Promise<{ artifact: { sha256: string; handle: string } }>
  close(input: unknown): Promise<{ ok: true }>
}

async function harnessPage(app: ElectronApplication): Promise<Page> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const page = app.windows().find((candidate) => candidate.url().startsWith('ultra-harness:'))
    if (page) return page
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('harness window did not open')
}

test('a harness window opens sandboxed, captures a click, and screenshots', async ({ app }) => {
  const opened = await app.evaluate(async () => {
    const host = (globalThis as unknown as { __ultraHarnessHost?: HostHandle }).__ultraHarnessHost
    if (!host) throw new Error('test harness host is not exposed')
    return host.open({
      html: '<!doctype html><button id="approve">Approve the design</button>',
      title: 'Approve the design',
      width: 720,
      height: 480,
    })
  })
  expect(opened.id).toMatch(/^ui-[a-z0-9]+$/)

  const page = await harnessPage(app)
  await expect(page.locator('#approve')).toBeVisible()
  expect(page.url()).toContain('ultra-harness://window-')

  const waited = app.evaluate(async (_electron, id: string) => {
    const host = (globalThis as unknown as { __ultraHarnessHost?: HostHandle }).__ultraHarnessHost
    if (!host) throw new Error('test harness host is not exposed')
    return host.wait({ id, timeoutMs: 5_000 })
  }, opened.id)

  await page.locator('#approve').click()
  const event = await waited
  expect(event).toMatchObject({ type: 'click', windowId: opened.id })

  const shot = await app.evaluate(async (_electron, id: string) => {
    const host = (globalThis as unknown as { __ultraHarnessHost?: HostHandle }).__ultraHarnessHost
    if (!host) throw new Error('test harness host is not exposed')
    return host.screenshot({ id })
  }, opened.id)
  expect(shot.artifact.sha256).toMatch(/^[a-f0-9]{64}$/)
  expect(shot.artifact.handle).toBe(`artifact://${opened.id}/screenshot.png`)

  await app.evaluate(async (_electron, id: string) => {
    const host = (globalThis as unknown as { __ultraHarnessHost?: HostHandle }).__ultraHarnessHost
    if (!host) throw new Error('test harness host is not exposed')
    return host.close({ id })
  }, opened.id)

  await expect.poll(() => app.windows().some((candidate) => candidate.url().startsWith('ultra-harness:'))).toBe(false)
})
