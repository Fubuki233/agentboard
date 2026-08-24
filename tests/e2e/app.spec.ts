import { test, expect } from '@playwright/test'
import { spawnSync } from 'node:child_process'

test('dashboard loads and terminal attaches', async ({ page }) => {
  const terminalKeys: string[] = []
  page.on('websocket', (socket) => {
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string') return
      try {
        const message = JSON.parse(payload) as {
          type?: string
          data?: string
        }
        if (message.type === 'terminal-input' && message.data) {
          terminalKeys.push(message.data)
        }
      } catch {
        // Ignore non-JSON protocol frames.
      }
    })
  })
  await page.goto('/')

  await expect(page.getByRole('heading', { name: 'Agentboard' })).toBeVisible()

  const card = page.getByTestId('session-card').first()
  await expect(card).toBeVisible()
  await card.click()

  await expect(page.getByTestId('terminal-panel')).toBeVisible()
  await expect(page.locator('.xterm')).toBeVisible()
  const composer = page.getByRole('textbox', { name: 'Message to agent' })
  await expect(composer).toBeVisible()
  const composerBounds = await composer.boundingBox()
  expect(composerBounds?.height).toBeGreaterThanOrEqual(55)
  const composerWidth = await page.evaluate(() => {
    const controls = document.querySelector<HTMLElement>('.terminal-controls')
    const composerShell = document.querySelector<HTMLElement>('.terminal-composer')
    return {
      controls: controls?.getBoundingClientRect().width ?? 0,
      composer: composerShell?.getBoundingClientRect().width ?? 0,
    }
  })
  expect(composerWidth.composer).toBeGreaterThan(composerWidth.controls * 0.95)
  const nativePromptCoverage = await page.evaluate(() => {
    const panel = document.querySelector<HTMLElement>('[data-testid="terminal-panel"]')
    const terminal = document.querySelector<HTMLElement>('.agentboard-terminal')
    const controls = document.querySelector<HTMLElement>('.terminal-controls')
    if (!panel || !terminal || !controls) return null
    const panelBounds = panel.getBoundingClientRect()
    const terminalBounds = terminal.getBoundingClientRect()
    const controlsBounds = controls.getBoundingClientRect()
    return {
      position: getComputedStyle(controls).position,
      backgroundColor: getComputedStyle(controls).backgroundColor,
      panelBottom: Math.round(panelBounds.bottom),
      terminalBottom: Math.round(terminalBounds.bottom),
      controlsBottom: Math.round(controlsBounds.bottom),
      overlap: Math.round(terminalBounds.bottom - controlsBounds.top),
      controlsHeight: Math.round(controlsBounds.height),
    }
  })
  expect(nativePromptCoverage).not.toBeNull()
  expect(nativePromptCoverage?.position).toBe('absolute')
  expect(nativePromptCoverage?.backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
  expect(nativePromptCoverage?.terminalBottom).toBe(nativePromptCoverage?.panelBottom)
  expect(nativePromptCoverage?.controlsBottom).toBe(nativePromptCoverage?.panelBottom)
  expect(nativePromptCoverage?.overlap).toBeGreaterThanOrEqual(
    (nativePromptCoverage?.controlsHeight ?? 0) - 1
  )
  await composer.focus()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+c')
  await expect.poll(() => terminalKeys).toContain('\x1b')
  await expect.poll(() => terminalKeys).toContain('\x03')
  await expect(page.getByRole('button', { name: 'Upload file' })).toBeVisible()
  await expect(page.getByTestId('terminal-model')).toBeVisible()
  await composer.fill('/mo')
  const commandSuggestions = page.getByTestId('terminal-command-suggestions')
  await expect(commandSuggestions).toBeVisible()
  await expect(commandSuggestions.getByText('/model', { exact: true })).toBeVisible()
  expect(await commandSuggestions.evaluate((element) => {
    const style = getComputedStyle(element)
    return { backgroundColor: style.backgroundColor, opacity: style.opacity }
  })).toEqual({ backgroundColor: 'rgb(17, 17, 17)', opacity: '1' })
  await composer.press('Tab')
  await expect(composer).toHaveValue('/model')
  await expect(commandSuggestions).toBeHidden()
  await composer.fill('')
  await page.getByTestId('theme-toggle').click()
  await composer.fill('/mo')
  await expect(commandSuggestions).toBeVisible()
  expect(await commandSuggestions.evaluate((element) =>
    getComputedStyle(element).backgroundColor
  )).toBe('rgb(255, 255, 255)')
  await composer.fill('')
  const nativeInputStyle = await page.locator(
    '.agentboard-terminal .xterm-helper-textarea'
  ).evaluate((element) => {
    const style = getComputedStyle(element)
    return { opacity: style.opacity, pointerEvents: style.pointerEvents }
  })
  expect(nativeInputStyle).toEqual({ opacity: '0', pointerEvents: 'none' })
})

test('Codex App Server mode removes xterm and keeps Legacy TUI switchable', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 870 })
  await page.goto('/')

  await page.getByRole('button', { name: 'Settings' }).click()
  const settings = page.getByTestId('settings-modal')
  await expect(settings.getByText('Codex Session Mode', { exact: true })).toBeVisible()
  await page.screenshot({
    path: '/tmp/agentboard-settings-current.png',
    fullPage: false,
  })
  const legacyButton = settings.getByRole('button', { name: 'Legacy TUI' })
  const appServerButton = settings.getByRole('button', { name: 'App Server' })

  await legacyButton.click()
  await settings.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(legacyButton).toHaveClass(/btn-primary/)
  await appServerButton.click()
  await settings.getByRole('button', { name: 'Save', exact: true }).click()

  await page.getByRole('banner').getByRole('button', { name: 'New session' }).click()
  const newSession = page.getByRole('dialog', { name: 'New Session' })
  await newSession.getByRole('radio', { name: 'Codex' }).click()
  await newSession.getByText('Display Name').locator('..').getByRole('textbox').fill(
    `app-server-${Date.now()}`
  )
  await newSession.getByRole('button', { name: 'Create' }).click()

  const panel = page.getByTestId('terminal-panel')
  await expect(panel).toBeVisible()
  await expect(panel.locator('.agentboard-terminal')).toHaveCount(0)
  await expect(panel.locator('.xterm')).toHaveCount(0)
  await expect(page.getByTestId('agent-conversation')).toBeVisible({ timeout: 10000 })
  // Codex is intentionally not installed in the CI image. The mode must
  // still render its model control with the environment-independent label.
  await expect(page.getByTestId('terminal-model')).toContainText('Codex')
  await expect(page.getByRole('textbox', { name: 'Message to agent' })).toBeVisible()
  expect(await page.locator('.terminal-controls').evaluate((element) =>
    getComputedStyle(element).position
  )).toBe('relative')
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

  await dialog.getByRole('button', { name: 'Upload', exact: true }).click()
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
  await expect(page.getByRole('textbox', { name: 'Message to agent' })).toBeVisible()
  await page.getByRole('button', { name: 'More input actions' }).click()
  const mobileActions = page.getByTestId('terminal-mobile-actions')
  await expect(mobileActions).toBeVisible()
  await mobileActions.getByRole('button', { name: 'Terminal shortcuts' }).click()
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

test('settings requests browser notification permission from an explicit action and falls back to it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 870 })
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
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ delivered: false, channel: 'unavailable' }),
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
  await expect(settings.getByText('Browser notifications are allowed.', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => (
    window as typeof window & { __notificationPermissionRequests?: number }
  ).__notificationPermissionRequests)).toBe(1)

  const notificationLabel = settings.getByText('Completion Notification', { exact: true })
  const notificationRow = notificationLabel.locator('..').locator('..')
  await notificationRow.getByRole('button', { name: 'Test', exact: true }).click()
  await expect(settings.getByText(
    'Windows notification is unavailable; a browser notification was sent instead.',
    { exact: true }
  )).toBeVisible()
  await expect.poll(() => page.evaluate(() => (
    window as typeof window & {
      __shownNotifications?: Array<{ title: string; body?: string }>
    }
  ).__shownNotifications)).toEqual([{
    title: 'Agentboard notification test',
    body: 'Browser fallback notifications are working.',
  }])
  await page.screenshot({
    path: '/tmp/agentboard-notification-permission.png',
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
  const initial = page
    .locator('[data-testid="session-card"][data-transport="legacy-tui"]')
    .filter({ hasNotText: targetName })
    .first()
  await expect(initial).toBeVisible()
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
