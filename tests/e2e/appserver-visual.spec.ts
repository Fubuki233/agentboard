import { expect, test } from '@playwright/test'
import type {
  AgentConversationSnapshot,
  ClientMessage,
  ServerMessage,
  Session,
} from '../../src/shared/types'

const session: Session = {
  id: 'agentboard:@appserver-visual',
  name: 'bold-arch',
  tmuxWindow: 'agentboard:@appserver-visual',
  projectPath: '/workspace/agentboard',
  status: 'waiting',
  lastActivity: '2026-08-23T00:00:00.000Z',
  createdAt: '2026-08-23T00:00:00.000Z',
  source: 'managed',
  agentType: 'codex',
  transport: 'codex-app-server',
  agentThreadId: 'thread-visual',
  appServerSocket: 'stdio://',
  model: 'gpt-5.6-sol',
}

const titledSession: Session = {
  ...session,
  agentSessionName: 'Generated app-server title',
}

const secondSession: Session = {
  ...session,
  id: 'agentboard:@second-visual',
  name: 'calm-river',
  tmuxWindow: 'agentboard:@second-visual',
  transport: 'legacy-tui',
  agentThreadId: undefined,
  appServerSocket: undefined,
}

const snapshot: AgentConversationSnapshot = {
  sessionId: session.id,
  threadId: 'thread-visual',
  model: 'gpt-5.6-sol',
  models: [{ id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol' }],
  status: 'working',
  activeTurnId: 'turn-active',
  pendingRequests: [],
  items: [
    {
      id: 'user-1',
      kind: 'user',
      content: 'Fix app-server title generation and restore native highlighting.',
    },
    {
      id: 'reasoning-1',
      kind: 'reasoning',
      content: 'Inspecting the structured event stream and renderer.',
    },
    {
      id: 'plan-1',
      kind: 'plan',
      content: '1. Handle thread/name/updated\n2. Highlight structured output',
    },
    {
      id: 'assistant-1',
      kind: 'assistant',
      content: 'The title event is now handled. Unlabelled code is highlighted too:\n\n```\nfunction sessionTitle() {\n  return thread.name\n}\n```',
    },
    {
      id: 'command-1',
      kind: 'command',
      title: 'bun run test',
      content: Array.from(
        { length: 80 },
        (_, index) => `test ${index + 1}: pass`
      ).join('\n'),
      status: 'completed',
    },
    {
      id: 'file-1',
      kind: 'file-change',
      title: 'File changes',
      content: '@@ -1 +1 @@\n-old title\n+Generated app-server title',
      status: 'completed',
    },
    {
      id: 'tool-1',
      kind: 'tool',
      title: 'thread/read',
      content: '{"name":"Generated app-server title","active":true}',
      status: 'completed',
    },
  ],
}

const streamingStartSnapshot: AgentConversationSnapshot = {
  ...snapshot,
  revision: 10,
  items: [
    snapshot.items[0]!,
    {
      id: 'assistant-1',
      kind: 'assistant',
      content: 'Streaming response:',
      status: 'inProgress',
    },
  ],
}

test('app-server conversation shows generated title and semantic highlighting', async ({
  page,
}) => {
  const consoleErrors: string[] = []
  let uploadRequests = 0
  let queuedMessage: Extract<ClientMessage, { type: 'agent-turn-start' }> | null = null
  let interrupted = false
  let repairSync: Extract<ClientMessage, { type: 'agent-sync' }> | null = null
  let pushServerMessage: ((message: ServerMessage) => void) | null = null
  let servedSession = session
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })

  await page.route('**/api/files/upload', async (route) => {
    uploadRequests += 1
    expect(route.request().method()).toBe('POST')
    expect(route.request().headers()['content-type']).toContain('multipart/form-data')
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, name: 'android-notes.txt' }),
    })
  })

  await page.routeWebSocket(/\/ws(?:\?|$)/, (webSocket) => {
    const server = webSocket.connectToServer()
    pushServerMessage = (message) => webSocket.send(JSON.stringify(message))

    webSocket.onMessage((message) => {
      if (typeof message !== 'string') {
        server.send(message)
        return
      }
      const parsed = JSON.parse(message) as ClientMessage
      if (parsed.type === 'agent-attach' && parsed.sessionId === session.id) {
        webSocket.send(JSON.stringify({
          type: 'agent-snapshot',
          snapshot: streamingStartSnapshot,
        }))
        return
      }
      if (parsed.type === 'agent-detach' && parsed.sessionId === session.id) {
        return
      }
      if (parsed.type === 'agent-sync' && parsed.sessionId === session.id) {
        repairSync = parsed
        webSocket.send(JSON.stringify({
          type: 'agent-snapshot',
          snapshot: {
            ...streamingStartSnapshot,
            revision: 14,
            items: streamingStartSnapshot.items.map((item) =>
              item.id === 'assistant-1'
                ? { ...item, content: 'Streaming response: repaired after missed phone push' }
                : item
            ),
          },
        }))
        return
      }
      if (parsed.type === 'agent-turn-start' && parsed.sessionId === session.id) {
        queuedMessage = parsed
        return
      }
      if (parsed.type === 'agent-turn-interrupt' && parsed.sessionId === session.id) {
        interrupted = true
        return
      }
      server.send(message)
    })

    server.onMessage((message) => {
      if (typeof message !== 'string') {
        webSocket.send(message)
        return
      }
      const parsed = JSON.parse(message) as ServerMessage
      if (parsed.type === 'sessions') {
        webSocket.send(JSON.stringify({
          ...parsed,
          sessions: [servedSession, secondSession],
        }))
        return
      }
      webSocket.send(message)
    })
  })

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page).toHaveURL(/\/$/)
  await expect(page).toHaveTitle(/Agentboard/i)
  await expect(page.locator('vite-error-overlay')).toHaveCount(0)

  const sessionCards = page.getByTestId('session-card')
  await expect(sessionCards).toHaveCount(2)
  const sessionCard = sessionCards.first()
  await expect(sessionCard).toContainText('bold-arch')
  expect(pushServerMessage).not.toBeNull()
  servedSession = titledSession
  pushServerMessage!({ type: 'session-update', session: titledSession })
  await expect(sessionCard).toContainText('Generated app-server title')
  pushServerMessage!({
    type: 'sessions',
    sessions: [servedSession, secondSession],
  })
  await expect(sessionCard).toContainText('Generated app-server title')
  await sessionCard.click()
  const conversation = page.getByTestId('agent-conversation')
  await expect(conversation).toBeVisible()
  const assistant = conversation.locator('.agent-message-assistant')
  await expect(assistant).toContainText('Streaming response:')
  pushServerMessage!({
    type: 'agent-delta',
    delta: {
      sessionId: session.id,
      itemId: 'assistant-1',
      kind: 'assistant',
      delta: ' first',
      revision: 11,
    },
  })
  await expect(assistant).toContainText('Streaming response: first')
  pushServerMessage!({
    type: 'agent-delta',
    delta: {
      sessionId: session.id,
      itemId: 'assistant-1',
      kind: 'assistant',
      delta: ' chunk',
      revision: 12,
    },
  })
  await expect(assistant).toContainText('Streaming response: first chunk')
  pushServerMessage!({
    type: 'agent-delta',
    delta: {
      sessionId: session.id,
      itemId: 'assistant-1',
      kind: 'assistant',
      delta: ' should wait for repair',
      revision: 14,
    },
  })
  await expect.poll(() => repairSync?.revision).toBe(12)
  await expect(assistant).toContainText('repaired after missed phone push')
  await expect(assistant).not.toContainText('should wait for repair')
  pushServerMessage!({ type: 'agent-snapshot', snapshot })
  await expect(assistant).toContainText('The title event is now handled')
  await expect(conversation.locator('.agent-reasoning')).toBeVisible()
  await expect(conversation.locator('.agent-plan')).toBeVisible()
  await expect(conversation.locator('details[open]')).toHaveCount(0)
  await page.screenshot({
    path: '/tmp/agentboard-appserver-collapsed.png',
    fullPage: false,
  })

  await conversation.locator('.agent-command summary').click()
  await conversation.locator('.agent-file-change summary').click()
  await conversation.locator('.agent-tool summary').click()

  const commandOutput = conversation.locator('.agent-command-output')
  await expect(commandOutput).toHaveCSS('touch-action', 'pan-x pan-y')
  await conversation.evaluate((element) => {
    element.scrollTop = 0
  })
  await commandOutput.hover({ position: { x: 20, y: 80 } })
  await page.mouse.wheel(0, 420)
  await expect.poll(() => conversation.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0)

  await expect(conversation.locator('.agent-message-assistant .hljs-keyword'))
    .toBeVisible()
  await expect(conversation.locator('.agent-file-change .hljs-addition'))
    .toBeVisible()
  await expect(conversation.locator('.agent-file-change .hljs-deletion'))
    .toBeVisible()
  await expect(conversation.locator('.agent-tool .hljs-attr').first())
    .toBeVisible()

  const colors = await conversation.evaluate((element) => {
    const readColor = (selector: string, property: 'color' | 'borderLeftColor') => {
      const target = element.querySelector(selector)
      return target ? getComputedStyle(target)[property] : ''
    }
    return {
      assistant: readColor('.agent-message-assistant', 'borderLeftColor'),
      command: readColor('.agent-command summary span', 'color'),
      addition: readColor('.hljs-addition', 'color'),
      deletion: readColor('.hljs-deletion', 'color'),
      plan: readColor('.agent-plan summary', 'color'),
      reasoning: readColor('.agent-reasoning summary', 'color'),
    }
  })
  expect(colors.assistant).not.toBe(colors.reasoning)
  expect(colors.command).not.toBe(colors.plan)
  expect(colors.addition).not.toBe(colors.deletion)

  const composer = page.getByRole('textbox', { name: 'Message to agent' })
  const stopTurn = page.getByRole('button', { name: 'Stop current response' })
  await expect(stopTurn).toBeVisible()
  await expect(stopTurn).toHaveClass(/bg-danger/)
  await stopTurn.click()
  await expect.poll(() => interrupted).toBe(true)
  await composer.fill('Queued follow-up shown immediately')
  await page.getByRole('button', { name: 'Send message' }).click()
  const queuedBubble = conversation.locator('.agent-message-queued')
  await expect(queuedBubble).toContainText('Queued follow-up shown immediately')
  await expect(queuedBubble).toContainText('Queued')
  await expect.poll(() => queuedMessage?.clientUserMessageId).toBeTruthy()
  await page.screenshot({
    path: '/tmp/agentboard-appserver-semantic-highlighting.png',
    fullPage: false,
  })
  pushServerMessage!({
    type: 'agent-snapshot',
    snapshot: {
      ...snapshot,
      items: [
        ...snapshot.items,
        {
          id: 'server-queued-user',
          kind: 'user',
          content: 'Queued follow-up shown immediately',
        },
        {
          id: 'queued-reply',
          kind: 'assistant',
          content: 'Queued follow-up answered.',
        },
      ],
    },
  })
  await expect(queuedBubble).toHaveCount(0)
  await expect(
    conversation.locator('.agent-message-user').filter({
      hasText: 'Queued follow-up shown immediately',
    })
  ).toHaveCount(1)
  await expect(conversation).toContainText('Queued follow-up answered.')

  await conversation.locator('details[open] summary').evaluateAll((summaries) => {
    for (const summary of summaries) {
      if (summary instanceof HTMLElement) summary.click()
    }
  })
  await expect(conversation.locator('details[open]')).toHaveCount(0)
  await conversation.evaluate((element) => {
    element.scrollTop = 0
  })

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByTestId('terminal-panel').locator('.mobile-scroll-x'))
    .toHaveCount(0)
  await page.getByRole('button', { name: 'More input actions' }).click()
  const mobileActions = page.getByTestId('terminal-mobile-actions')
  await expect(mobileActions).toBeVisible()
  const fileChooserPromise = page.waitForEvent('filechooser')
  await mobileActions.getByRole('button', { name: 'Upload file' }).click()
  const fileChooser = await fileChooserPromise
  await fileChooser.setFiles({
    name: 'android-notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('uploaded from Android'),
  })
  await expect(page.getByText('android-notes.txt')).toBeVisible()
  await expect.poll(() => uploadRequests).toBe(1)
  await page.screenshot({
    path: '/tmp/agentboard-android-upload.png',
    fullPage: false,
  })

  expect(consoleErrors).toEqual([])
})
