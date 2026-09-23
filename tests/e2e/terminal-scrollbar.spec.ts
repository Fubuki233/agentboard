import { test, expect } from '@playwright/test'
import { spawnSync } from 'node:child_process'

test('right scrollbar navigates tmux history and returns to live output', async ({ page }) => {
  // Disable the idle fallback: position updates must come from active output.
  await page.addInitScript(() => {
    const original = window.setInterval.bind(window)
    window.setInterval = ((callback: TimerHandler, delay?: number, ...args: unknown[]) =>
      original(delay === 750 ? () => {} : callback, delay, ...args)) as typeof window.setInterval
  })
  const session = process.env.E2E_TMUX_SESSION!
  const created = spawnSync('tmux', ['new-window', '-d', '-P', '-F', '#{pane_id}', '-t', session, '-n', 'scrollbar-test', 'seq 1 600; sleep 120'], { encoding: 'utf8' })
  expect(created.status).toBe(0)
  const pane = created.stdout.trim()
  const position = () => spawnSync('tmux', ['display-message', '-p', '-t', pane, '#{scroll_position}'], { encoding: 'utf8' }).stdout.trim()
  try {
    await page.goto('/')
    await page.getByTestId('session-card').filter({ hasText: 'scrollbar-test' }).click()
    const scrollbar = page.getByRole('scrollbar', { name: 'Terminal history' })
    await expect(scrollbar).toBeVisible()
    await expect.poll(async () => Number(await scrollbar.getAttribute('aria-valuemax'))).toBeGreaterThan(0)
    const bounds = await scrollbar.boundingBox()
    const terminal = await page.locator('.agentboard-terminal').boundingBox()
    expect(bounds!.x).toBeGreaterThanOrEqual(terminal!.x + terminal!.width - 1)

    const thumbElement = page.getByTestId('terminal-scrollbar-thumb')
    const expectPaintedThumb = async () => {
      await expect(thumbElement).toHaveCSS('background-color', 'rgb(115, 115, 115)')
      await expect(thumbElement).toHaveCSS('opacity', '1')
    }
    await page.mouse.move(10, 10)
    await expectPaintedThumb()
    const thumb = await thumbElement.boundingBox()
    // Drag the thumb from the live bottom towards older output.
    await page.mouse.move(bounds!.x + bounds!.width / 2, thumb!.y + thumb!.height / 2)
    await page.mouse.down()
    await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 3, { steps: 12 })
    await page.mouse.up()
    await expect.poll(() => Number(position())).toBeGreaterThan(0)
    await page.mouse.move(10, 10)
    await expectPaintedThumb()
    await page.screenshot({ path: '/tmp/agentboard-terminal-scrollbar.png' })

    // Native scroll position at its end maps to exiting tmux copy mode.
    await scrollbar.press('End')
    await expect.poll(() => spawnSync('tmux', ['display-message', '-p', '-t', pane, '#{pane_in_mode}'], { encoding: 'utf8' }).stdout.trim()).toBe('0')

    // Keep scrolling continuously and require multiple updates before stopping.
    const terminalBounds = await page.locator('.agentboard-terminal').boundingBox()
    await page.mouse.move(terminalBounds!.x + 80, terminalBounds!.y + 120)
    const observedPositions = new Set<string | null>()
    for (let i = 0; i < 12; i++) {
      await page.mouse.wheel(0, -60)
      await page.waitForTimeout(40)
      observedPositions.add(await scrollbar.getAttribute('aria-valuenow'))
    }
    expect(observedPositions.size).toBeGreaterThan(3)
    await scrollbar.press('End')
    await expect.poll(() => position()).toBe('')

    // External wheel/keyboard navigation is reflected back in the scrollbar.
    spawnSync('tmux', ['copy-mode', '-t', pane])
    spawnSync('tmux', ['send-keys', '-t', pane, '-N', '30', '-X', 'scroll-up'])
    await expect.poll(async () => Number(await scrollbar.getAttribute('aria-valuemax')) - Number(await scrollbar.getAttribute('aria-valuenow'))).toBe(30)
  } finally {
    spawnSync('tmux', ['kill-pane', '-t', pane])
  }
})
