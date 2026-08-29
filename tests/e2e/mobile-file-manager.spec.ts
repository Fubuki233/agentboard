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

  const previewResponsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/files/preview'
  )
  const resolveResponsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/files/resolve'
  )
  await dialog.getByRole('button', { name: 'Preview README.md' }).click()
  expect((await resolveResponsePromise).status()).toBe(200)
  expect((await previewResponsePromise).status()).toBe(200)

  const preview = page.getByTestId('file-preview-modal')
  await expect(preview).toBeVisible()
  await expect(preview.getByRole('toolbar', { name: 'Markdown view' })).toBeVisible()
  const reader = preview.getByTestId('markdown-reader')
  await expect(reader.getByRole('heading', { name: 'Agentboard' })).toBeVisible()
  await expect(reader).not.toContainText('# Agentboard')
  await preview.getByRole('button', { name: 'Source' }).click()
  const editor = preview.getByTestId('monaco-file-preview')
  await expect(editor).toBeVisible()
  await expect(editor.locator('.view-lines')).toContainText('Agentboard')
  await expect(preview.getByTestId('resolved-file-path')).toContainText('/README.md')
  await preview.getByRole('button', { name: 'Reader' }).click()
  await expect(reader).toBeVisible()
  const previewImage = reader.getByRole('button', {
    name: 'Agentboard workspace with pinned and hidden sessions',
  })
  await expect(previewImage).toBeVisible()
  await previewImage.click()
  await expect(page.getByTestId('image-lightbox')).toBeVisible()
  await page.getByTestId('image-lightbox').getByRole('button', { name: 'Close' }).click()
  await expect(page.getByTestId('image-lightbox')).toBeHidden()
  const highlightedCode = reader.locator('code.hljs').first()
  await highlightedCode.scrollIntoViewIfNeeded()
  await expect(highlightedCode).toBeVisible()
  await expect(preview.getByRole('link', { name: 'Download README.md' })).toBeVisible()
  await preview.getByRole('button', { name: 'Close' }).click()
  await expect(preview).toBeHidden()

  const downloadLink = dialog.getByRole('link', { name: /^Download / }).first()
  await expect(downloadLink).toBeVisible()
  const downloadPromise = page.waitForEvent('download')
  await downloadLink.click()
  const download = await downloadPromise
  expect(download.suggestedFilename().length).toBeGreaterThan(0)
  expect(await download.failure()).toBeNull()
})
