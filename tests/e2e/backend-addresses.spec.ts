import { expect, test } from '@playwright/test'

test('shows fixed address latency in login settings and posts login to the fastest address', async ({
  page,
  baseURL,
}) => {
  if (!baseURL) throw new Error('Expected Playwright baseURL')
  await page.setViewportSize({ width: 1440, height: 900 })
  const probeRequests: string[] = []
  const failedRequests: string[] = []
  const consoleErrors: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/api/health')) probeRequests.push(request.url())
  })
  page.on('requestfailed', (request) => {
    failedRequests.push(`${request.url()}: ${request.failure()?.errorText}`)
  })
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })

  await page.route('**/api/auth/status', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      required: true,
      authenticated: false,
      systemUsers: ['tester'],
      defaultSystemUser: 'tester',
    }),
  }))
  await page.route('**/api/backend-addresses', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      addresses: [baseURL, 'https://fast.example'],
    }),
  }))
  await page.route(`${baseURL}/api/health`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300))
    await route.fulfill({
      status: 200,
      headers: { 'Access-Control-Allow-Origin': '*' },
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    })
  })
  await page.route('https://fast.example/api/health', (route) => route.fulfill({
    status: 200,
    headers: { 'Access-Control-Allow-Origin': '*' },
    contentType: 'application/json',
    body: JSON.stringify({ ok: true }),
  }))
  await page.route('https://fast.example/api/auth/login', (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: '<!doctype html><title>redirected</title>',
  }))

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Login' })).toHaveClass(/sr-only/)
  await expect(page.getByText('Sessions and cloud settings stay isolated by Linux user.')).toHaveCount(0)
  await expect(page.getByText('Uses the browser password manager or encrypted Android storage.')).toHaveCount(0)
  await expect(page.getByRole('checkbox', {
    name: 'Save password and sign in automatically',
  })).toBeVisible()
  await page.screenshot({
    path: '/tmp/agentboard-login-clean.png',
    fullPage: false,
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Settings' }).click()

  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await expect(dialog.getByText('Address 1')).toBeVisible()
  await expect(dialog.getByText('Address 2')).toBeVisible()
  await expect(dialog.getByText('Fixed addresses only. Login automatically uses the lowest-latency reachable address.')).toHaveCount(0)
  await expect.poll(() => ({ probeRequests, consoleErrors })).toEqual({
    probeRequests: [
      `${baseURL}/api/health`,
      'https://fast.example/api/health',
    ],
    consoleErrors: [],
  })
  expect(failedRequests).toEqual([])
  await expect.poll(() => dialog.innerText()).toMatch(/Address 1[\s\S]*\d+ ms/)
  await expect.poll(() => dialog.innerText()).toMatch(/Address 2[\s\S]*\d+ ms/)
  await expect(dialog).not.toContainText(baseURL)
  await expect(dialog).not.toContainText('https://fast.example')

  await dialog.getByRole('button', { name: 'Close' }).click()
  await page.getByLabel('Username').fill('agentboard')
  await page.getByLabel('Password', { exact: true }).fill('secret-value')

  const loginRequestPromise = page.waitForRequest('https://fast.example/api/auth/login')
  const loginButton = page.locator('button[type="submit"]')
  await expect(loginButton).toHaveAccessibleName('Login')
  await loginButton.click()
  await expect(loginButton).toHaveAttribute('aria-busy', 'true')
  await expect(loginButton).toHaveAccessibleName('Testing addresses…')
  await expect(loginButton.locator('svg')).toBeVisible()
  await expect(loginButton.locator('span:not(.sr-only)')).toHaveCount(0)
  const loginRequest = await loginRequestPromise

  expect(loginRequest.method()).toBe('POST')
  expect(loginRequest.url()).not.toContain('secret-value')
  expect(loginRequest.postData()).toContain('username=agentboard')
  expect(loginRequest.postData()).toContain('password=secret-value')
})

test('automatically signs in with a saved Android credential after probing the backend', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.ReactNativeWebView = {
      postMessage: () => {},
      getServerAddresses: () => JSON.stringify([window.location.origin]),
      getSavedLogin: () => JSON.stringify({
        username: 'remembered-user',
        password: 'remembered-password',
      }),
      saveLogin: () => true,
      clearSavedLogin: () => {},
    } as unknown as typeof window.ReactNativeWebView
  })
  await page.route('**/api/auth/status', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      required: true,
      authenticated: false,
      systemUsers: ['tester'],
      defaultSystemUser: 'tester',
    }),
  }))
  await page.route('**/api/health', (route) => route.fulfill({
    status: 200,
    headers: { 'Access-Control-Allow-Origin': '*' },
    contentType: 'application/json',
    body: JSON.stringify({ ok: true }),
  }))
  await page.route('**/api/auth/login', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      required: true,
      authenticated: true,
      username: 'remembered-user',
      systemUsers: ['tester'],
      defaultSystemUser: 'tester',
    }),
  }))

  const loginRequestPromise = page.waitForRequest((request) =>
    new URL(request.url()).pathname === '/api/auth/login'
  )
  await page.goto('/')
  const loginRequest = await loginRequestPromise

  expect(loginRequest.method()).toBe('POST')
  expect(loginRequest.postDataJSON()).toEqual({
    username: 'remembered-user',
    password: 'remembered-password',
  })
  await expect(page.getByRole('heading', { name: 'Agentboard' })).toBeVisible()
})
