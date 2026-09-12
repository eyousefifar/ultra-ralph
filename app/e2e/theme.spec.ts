import { test, expect } from './fixtures'

const CUPERTINO_BODY = 'rgb(245, 245, 247)' // #F5F5F7
const MIDNIGHT_BODY = 'rgb(13, 18, 32)' // #0D1220

// Electron ignores CDP media emulation; nativeTheme.themeSource is the real lever
// for the system appearance, driven from the test through the main process.
test('resolves midnight when the system appearance is dark', async ({ app, win }) => {
  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'dark'
  })
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'midnight')
  await expect(win.locator('body')).toHaveCSS('background-color', MIDNIGHT_BODY)

  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'light'
  })
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'cupertino')
  await expect(win.locator('body')).toHaveCSS('background-color', CUPERTINO_BODY)
})

test('the theme control switches the document between the two themes', async ({ app, win }) => {
  // Pin the host appearance: assertions must not depend on the machine's OS setting
  // (P0 review 2026-09-01).
  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'light'
  })
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'cupertino')
  await expect(win.locator('body')).toHaveCSS('background-color', CUPERTINO_BODY)

  await win.getByTestId('theme-dark').click()
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'midnight')
  await expect(win.locator('body')).toHaveCSS('background-color', MIDNIGHT_BODY)

  await win.getByTestId('theme-light').click()
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'cupertino')
  await expect(win.locator('body')).toHaveCSS('background-color', CUPERTINO_BODY)
})

test('persists the manual theme choice across a reload', async ({ app, win }) => {
  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'light'
  })
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'cupertino')

  await win.getByTestId('theme-dark').click()
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'midnight')

  await win.reload()
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'midnight')
  await expect(win.locator('body')).toHaveCSS('background-color', MIDNIGHT_BODY)
})
