import { test, expect } from '@playwright/test'
import { spawnSync } from 'node:child_process'

test('dashboard loads and terminal attaches', async ({ page }) => {
  await page.goto('/')

  await expect(page.getByRole('heading', { name: 'Agentboard' })).toBeVisible()

  const card = page.getByTestId('session-card').first()
  await expect(card).toBeVisible()
  await card.click()

  await expect(page.getByTestId('terminal-panel')).toBeVisible()
  await expect(page.locator('.xterm')).toBeVisible()
})

test('session menu opens the file manager as a modal without navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')

  await expect(page.getByTestId('terminal-panel')).toBeVisible()

  const originalUrl = page.url()
  await page.getByRole('button', { name: 'More options' }).click()
  const filesResponsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/files'
  )
  await page.getByRole('button', { name: 'File manager' }).click()
  const filesResponse = await filesResponsePromise
  expect(filesResponse.status(), await filesResponse.text()).toBe(200)

  const dialog = page.getByTestId('file-manager-modal')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('heading', { name: 'File manager' })).toBeVisible()
  await expect(dialog.getByText('Drop files here or browse files')).toBeHidden()
  await expect(page).toHaveURL(originalUrl)

  await dialog.getByRole('button', { name: 'Upload' }).click()
  const uploadDialog = page.getByTestId('file-upload-modal')
  await expect(uploadDialog).toBeVisible()
  await expect(uploadDialog.getByRole('heading', { name: 'Upload files' })).toBeVisible()
  await expect(uploadDialog.getByText('Drop files here or browse files')).toBeVisible()
  await uploadDialog.getByRole('button', { name: 'Close' }).click()
  await expect(uploadDialog).toBeHidden()

  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toBeHidden()
})

test('settings can send a native Windows test notification', async ({ page }) => {
  let testRequests = 0
  await page.route('**/api/notifications/windows/test', async (route) => {
    testRequests += 1
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ delivered: true, channel: 'windows-native' }),
    })
  })

  await page.goto('/')
  await page.getByRole('button', { name: 'Settings' }).click()
  const notificationLabel = page.getByText('Completion Notification', { exact: true })
  await expect(notificationLabel).toBeVisible()
  const notificationRow = notificationLabel.locator('..').locator('..')
  await notificationRow.getByRole('button', { name: 'Test', exact: true }).click()

  await expect(page.getByText('Windows notification sent.', { exact: true })).toBeVisible()
  expect(testRequests).toBe(1)
})

test('digit shortcut switches sessions while the terminal has focus', async ({ page }) => {
  const session = process.env.E2E_TMUX_SESSION
  if (!session) throw new Error('E2E_TMUX_SESSION is not set')
  const targetName = `shortcut-target-${process.pid}-${Date.now()}`

  const created = spawnSync(
    'tmux',
    ['new-window', '-t', `=${session}`, '-n', targetName],
    { encoding: 'utf-8' }
  )
  if (created.status !== 0) {
    throw new Error(`Failed to create shortcut target: ${created.stderr}`)
  }

  await page.goto('/')
  const cards = page.getByTestId('session-card')
  const target = cards.filter({ hasText: targetName })
  await expect(target).toBeVisible({ timeout: 10000 })

  const cardTexts = await cards.allTextContents()
  const targetIndex = cardTexts.findIndex((text) => text.includes(targetName))
  if (targetIndex < 0 || targetIndex >= 9) {
    throw new Error(`Shortcut target has unsupported visible index ${targetIndex}`)
  }
  const initial = cards.nth(targetIndex === 0 ? 1 : 0)
  await initial.click()
  await expect(initial).toHaveClass(/selected/)

  const terminalInput = page.locator('.xterm-helper-textarea')
  await terminalInput.focus()
  await expect(terminalInput).toBeFocused()

  const isMac = await page.evaluate(() => /Mac|iPhone|iPad|iPod/.test(navigator.platform))
  const digit = String(targetIndex + 1)
  await page.keyboard.press(isMac ? `Control+Alt+${digit}` : `Control+Shift+${digit}`)

  await expect(target).toHaveClass(/selected/)
  await expect(initial).not.toHaveClass(/selected/)
})
