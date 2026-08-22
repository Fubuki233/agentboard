import { expect, test } from '@playwright/test'

test('mobile file manager fits the viewport and downloads a file', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.getByTestId('terminal-panel')).toBeVisible()

  await page.getByRole('button', { name: 'More options' }).click()
  const filesResponsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/files'
  )
  await page.getByRole('button', { name: 'File manager' }).click()
  expect((await filesResponsePromise).status()).toBe(200)

  const dialog = page.getByTestId('file-manager-modal')
  await expect(dialog.getByTestId('mobile-file-list')).toBeVisible()
  await expect(dialog.locator('table')).toBeHidden()
  expect(await page.evaluate(() => ({
    viewport: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
  }))).toEqual({ viewport: 390, documentWidth: 390 })

  const downloadLink = dialog.getByRole('link', { name: /^Download / }).first()
  await expect(downloadLink).toBeVisible()
  const downloadPromise = page.waitForEvent('download')
  await downloadLink.click()
  const download = await downloadPromise
  expect(download.suggestedFilename().length).toBeGreaterThan(0)
  expect(await download.failure()).toBeNull()
})
