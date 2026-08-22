import { expect, test } from '@playwright/test'

test('shows fixed address latency in login settings and posts login to the fastest address', async ({
  page,
  baseURL,
}) => {
  if (!baseURL) throw new Error('Expected Playwright baseURL')
  await page.setViewportSize({ width: 390, height: 844 })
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
    await new Promise((resolve) => setTimeout(resolve, 80))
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
  await expect(page.getByRole('heading', { name: 'Login' })).toBeVisible()
  await page.getByRole('button', { name: 'Settings' }).click()

  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await expect(dialog.getByText('Address 1')).toBeVisible()
  await expect(dialog.getByText('Address 2')).toBeVisible()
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
  await page.getByLabel('Password').fill('secret-value')

  const loginRequestPromise = page.waitForRequest('https://fast.example/api/auth/login')
  await page.getByRole('button', { name: 'Login' }).click()
  const loginRequest = await loginRequestPromise

  expect(loginRequest.method()).toBe('POST')
  expect(loginRequest.url()).not.toContain('secret-value')
  expect(loginRequest.postData()).toContain('username=agentboard')
  expect(loginRequest.postData()).toContain('password=secret-value')
})
