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
  await expect(page.getByRole('textbox', { name: 'Message to agent' })).toHaveCount(0)
  await expect(page.locator('.terminal-controls')).toBeHidden()
  await expect(page.locator('.agentboard-terminal .xterm-helper-textarea')).toHaveCount(1)
})

test('new session offers a pure terminal window', async ({ page }) => {
  await page.goto('/')

  await page.getByRole('button', { name: 'New session' }).click()
  const dialog = page.getByRole('dialog', { name: 'New session' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('radio', { name: 'Terminal' })).toBeVisible()
  await expect(dialog.locator('input').first()).toHaveValue('claude')

  await dialog.getByRole('radio', { name: 'Terminal' }).click()
  await expect(dialog.locator('input').first()).toHaveValue('exec "${SHELL:-/bin/sh}" -i')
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

test('mobile shell stays within the viewport and uses phone-native scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')

  await expect(page.getByTestId('terminal-panel')).toBeVisible()
  await page.getByRole('button', { name: 'Open session menu' }).click()
  await page.locator('[data-testid="session-card"]:visible').first().click()
  await expect(page.getByRole('textbox', { name: 'Message to agent' })).toHaveCount(0)
  await expect(page.getByTestId('terminal-shortcuts')).toBeVisible()
  const shell = await page.evaluate(() => {
    const terminal = document.querySelector<HTMLElement>('[data-testid="terminal-panel"]')
    const horizontalScroller = document.querySelector<HTMLElement>('.mobile-scroll-x')
    return {
      viewportWidth: window.innerWidth,
      pageWidth: document.documentElement.scrollWidth,
      terminalWidth: terminal?.getBoundingClientRect().width ?? 0,
      horizontalTouchAction: horizontalScroller
        ? getComputedStyle(horizontalScroller).touchAction
        : '',
    }
  })
  expect(shell.pageWidth).toBeLessThanOrEqual(shell.viewportWidth)
  expect(shell.terminalWidth).toBeLessThanOrEqual(shell.viewportWidth)
  expect(shell.horizontalTouchAction).toBe('pan-x')

  await page.getByRole('button', { name: 'More options' }).click()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = page.getByTestId('settings-modal')
  await expect(settings).toBeVisible()
  const bounds = await settings.boundingBox()
  expect(bounds?.x).toBeLessThanOrEqual(1)
  expect(bounds?.y).toBeLessThanOrEqual(1)
  expect(bounds?.width).toBeGreaterThanOrEqual(389)
  expect(bounds?.height).toBeGreaterThanOrEqual(843)
})

test('settings can send a native Windows test notification', async ({ page }) => {
  let testRequests = 0
  await page.addInitScript(() => {
    class FakeNotification {
      static permission: NotificationPermission = 'denied'

      static async requestPermission(): Promise<NotificationPermission> {
        return 'denied'
      }
    }
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: FakeNotification,
    })
  })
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

  await expect(page.getByText(
    'Browser delivery was unavailable; the Windows native fallback sent the notification.',
    { exact: true }
  )).toBeVisible()
  expect(testRequests).toBe(1)
})

test('settings requests browser notification permission and sends from the frontend', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 870 })
  let nativeTestRequests = 0
  await page.addInitScript(() => {
    const browserWindow = window as typeof window & {
      __notificationPermissionRequests?: number
      __shownNotifications?: Array<{ title: string; body?: string }>
    }
    let permission: NotificationPermission = 'default'
    browserWindow.__notificationPermissionRequests = 0
    browserWindow.__shownNotifications = []

    class FakeNotification {
      static get permission(): NotificationPermission {
        return permission
      }

      static async requestPermission(): Promise<NotificationPermission> {
        browserWindow.__notificationPermissionRequests =
          (browserWindow.__notificationPermissionRequests ?? 0) + 1
        if (permission === 'denied') return permission
        permission = 'granted'
        return permission
      }

      constructor(title: string, options?: NotificationOptions) {
        browserWindow.__shownNotifications?.push({ title, body: options?.body })
      }
    }

    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: FakeNotification,
    })
  })
  await page.route('**/api/notifications/windows/test', async (route) => {
    nativeTestRequests += 1
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        available: true,
        delivered: false,
        reason: 'process-failed',
        channel: 'windows-native',
      }),
    })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Settings' }).click()
  const settings = page.getByTestId('settings-modal')
  const allowButton = settings.getByRole('button', { name: 'Allow browser notifications' })
  await expect(allowButton).toBeVisible()
  expect(await page.evaluate(() => (
    window as typeof window & { __notificationPermissionRequests?: number }
  ).__notificationPermissionRequests)).toBe(0)

  await allowButton.click()
  await expect(settings.getByText('Windows system notifications are allowed through this browser.', {
    exact: true,
  })).toBeVisible()
  expect(await page.evaluate(() => (
    window as typeof window & { __notificationPermissionRequests?: number }
  ).__notificationPermissionRequests)).toBe(1)

  const notificationLabel = settings.getByText('Completion Notification', { exact: true })
  const notificationRow = notificationLabel.locator('..').locator('..')
  await notificationRow.getByRole('button', { name: 'Test', exact: true }).click()
  await expect(settings.getByText(
    'The browser sent a system notification to Windows.',
    { exact: true }
  )).toBeVisible()
  expect(nativeTestRequests).toBe(0)
  await expect.poll(() => page.evaluate(() => (
    window as typeof window & {
      __shownNotifications?: Array<{ title: string; body?: string }>
    }
  ).__shownNotifications)).toEqual([{
    title: 'Agentboard notification test',
    body: 'Browser system notifications are working.',
  }])
  await page.screenshot({
    path: '/tmp/agentboard-notification-permission.png',
    fullPage: false,
  })
})

test('settings refreshes an external permission change and sends through the browser', async ({
  page,
  context,
  baseURL,
}) => {
  if (!baseURL) throw new Error('Playwright baseURL is not configured')
  await page.setViewportSize({ width: 1440, height: 870 })
  let nativeTestRequests = 0
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/notifications/windows/test') {
      nativeTestRequests += 1
    }
  })

  await page.goto('/')
  expect(await page.evaluate(() => ({
    secure: window.isSecureContext,
    permission: Notification.permission,
  }))).toEqual({ secure: true, permission: 'default' })

  await page.getByRole('button', { name: 'Settings' }).click()
  const settings = page.getByTestId('settings-modal')
  await expect(settings.getByRole('button', {
    name: 'Allow browser notifications',
  })).toBeVisible()

  // Simulate changing the site permission from the browser's address-bar
  // controls while the Agentboard settings modal remains open.
  await context.grantPermissions(['notifications'], { origin: new URL(baseURL).origin })
  await page.bringToFront()
  await expect(settings.getByText(
    'Windows system notifications are allowed through this browser.',
    { exact: true }
  )).toBeVisible()

  const notificationLabel = settings.getByText('Completion Notification', { exact: true })
  await notificationLabel.locator('..').locator('..').getByRole('button', {
    name: 'Test', exact: true,
  }).click()
  await expect(settings.getByText(
    'The browser sent a system notification to Windows.',
    { exact: true }
  )).toBeVisible()
  expect(nativeTestRequests).toBe(0)
  await page.screenshot({
    path: '/tmp/agentboard-notification-real-chrome.png',
    fullPage: false,
  })
})

test('settings can retry browser notification permission after it was blocked', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 870 })
  await page.addInitScript(() => {
    const browserWindow = window as typeof window & {
      __notificationPermissionRequests?: number
      __setNotificationPermission?: (permission: NotificationPermission) => void
    }
    let permission: NotificationPermission = 'denied'
    browserWindow.__notificationPermissionRequests = 0
    browserWindow.__setNotificationPermission = (nextPermission) => {
      permission = nextPermission
    }

    class FakeNotification {
      static get permission(): NotificationPermission {
        return permission
      }

      static async requestPermission(): Promise<NotificationPermission> {
        browserWindow.__notificationPermissionRequests =
          (browserWindow.__notificationPermissionRequests ?? 0) + 1
        if (permission === 'denied') return permission
        permission = 'granted'
        return permission
      }
    }

    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: FakeNotification,
    })
  })

  await page.goto('/')
  await page.getByRole('button', { name: 'Settings' }).click()
  const settings = page.getByTestId('settings-modal')
  const retryButton = settings.getByRole('button', {
    name: 'Request notification permission again',
  })
  await expect(settings.getByText('This browser is blocking Windows system notifications.', {
    exact: false,
  })).toBeVisible()
  await expect(retryButton).toBeVisible()
  await retryButton.scrollIntoViewIfNeeded()
  await page.screenshot({
    path: '/tmp/agentboard-notification-retry-denied.png',
    fullPage: false,
  })

  await retryButton.click()
  expect(await page.evaluate(() => (
    window as typeof window & { __notificationPermissionRequests?: number }
  ).__notificationPermissionRequests)).toBe(1)

  await page.evaluate(() => (
    window as typeof window & {
      __setNotificationPermission?: (permission: NotificationPermission) => void
    }
  ).__setNotificationPermission?.('default'))
  await retryButton.click()

  await expect(settings.getByText('Windows system notifications are allowed through this browser.', {
    exact: true,
  })).toBeVisible()
  expect(await page.evaluate(() => (
    window as typeof window & { __notificationPermissionRequests?: number }
  ).__notificationPermissionRequests)).toBe(2)
  await page.screenshot({
    path: '/tmp/agentboard-notification-retry.png',
    fullPage: false,
  })
})

test('terminal keeps destructive actions in the menu and theme in the top-right', async ({ page }) => {
  await page.goto('/')

  const themeToggle = page.getByTestId('theme-toggle')
  await expect(themeToggle).toBeVisible()
  await expect(themeToggle).toHaveAttribute('aria-label', 'Switch to light mode')
  await expect(page.getByRole('button', { name: 'Kill session', exact: true })).toHaveCount(0)

  await page.getByTestId('session-card').first().click()
  await page.getByRole('button', { name: 'More options' }).click()
  await expect(page.getByRole('button', { name: 'Kill Session', exact: true })).toBeVisible()

  await themeToggle.click()
  await expect(themeToggle).toHaveAttribute('aria-label', 'Switch to dark mode')

  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByText('Saved to cloud', { exact: true })).toBeVisible()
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
