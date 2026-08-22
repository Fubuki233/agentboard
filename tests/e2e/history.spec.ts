import { expect, test } from '@playwright/test'
import type { AgentSession, ServerMessage } from '../../src/shared/types'

function makeAgentSession(
  sessionId: string,
  lastActivityAt: string,
  isActive = false
): AgentSession {
  return {
    sessionId,
    logFilePath: `/tmp/${sessionId}.jsonl`,
    projectPath: '/tmp/history-e2e',
    agentType: 'codex',
    displayName: sessionId,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastActivityAt,
    isActive,
  }
}

test('history shows every agent record ordered by latest output', async ({
  page,
}, testInfo) => {
  const active = makeAgentSession(
    'active-latest',
    '2026-01-01T03:00:00.000Z',
    true
  )
  const hibernating = makeAgentSession(
    'hibernating-oldest',
    '2026-01-01T01:00:00.000Z'
  )
  const history = makeAgentSession(
    'history-middle',
    '2026-01-01T02:00:00.000Z'
  )

  await page.routeWebSocket(/\/ws(?:\?|$)/, (webSocket) => {
    const server = webSocket.connectToServer()
    server.onMessage((message) => {
      if (typeof message !== 'string') {
        webSocket.send(message)
        return
      }

      const parsed = JSON.parse(message) as ServerMessage
      if (parsed.type === 'agent-sessions') {
        webSocket.send(JSON.stringify({
          ...parsed,
          active: [active],
          hibernating: [hibernating],
          history: [history],
        }))
        return
      }
      if (parsed.type === 'agent-sessions-active') {
        webSocket.send(JSON.stringify({ ...parsed, active: [active] }))
        return
      }
      webSocket.send(message)
    })
  })

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')

  const historyToggle = page.getByRole('button', { name: /History/ })
  await expect(historyToggle).toContainText('3')
  await historyToggle.click()

  const rows = page.getByTitle('Click to preview')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(0)).toContainText('active-latest')
  await expect(rows.nth(1)).toContainText('history-middle')
  await expect(rows.nth(2)).toContainText('hibernating-oldest')
  await expect(rows.nth(0).getByTitle('Wake directly')).toHaveCount(0)
  await expect(rows.nth(1).getByTitle('Wake directly')).toHaveCount(1)

  await testInfo.attach('history-timeline', {
    body: await page.screenshot(),
    contentType: 'image/png',
  })
})
