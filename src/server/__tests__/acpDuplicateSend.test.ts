// Browsers silently resend a POST whose connection dropped before the answer: one tap, one message.
import { expect, test } from 'bun:test'
import { Database as SQLiteDatabase } from 'bun:sqlite'
import os from 'node:os'
import { createAcpRoutes } from '../acp/routes'
import { AcpChatService } from '../acp/service'

test('a request repeated with the same clientMessageId is stored once and gets the same answer', async () => {
  const user = os.userInfo().username
  const db = new SQLiteDatabase(':memory:')
  const service = new AcpChatService(db, {
    // Never answers, so the first message's turn is still running when the repeat arrives.
    specs: [{ id: 'claude', name: 'Mock', command: ['sleep', '30'], idleMinutes: 0 }],
  })
  const app = createAcpRoutes({
    chatService: service,
    resolveSystemUser: () => user,
    defaultCwd: () => os.tmpdir(),
  })
  try {
    const chat = service.createChat({ systemUser: user, agentId: 'claude', cwd: os.tmpdir(), title: 'Dup' })
    const post = async (clientMessageId: string) => {
      const res = await app.request(`http://localhost/chats/${chat.id}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ systemUser: user, text: 'question', clientMessageId }),
      })
      expect(res.status).toBe(202)
      return (await res.json()) as { userMessage?: { id: string }; queued?: boolean }
    }
    const count = () => {
      const detail = service.getChatDetail(chat.id, user)
      return (
        (detail?.messages.filter((m) => m.role === 'user').length ?? 0) +
        (detail?.queuedMessages?.length ?? 0)
      )
    }

    const [first, repeat] = await Promise.all([post('tap-1'), post('tap-1')])
    expect(repeat.userMessage?.id).toBe(first.userMessage!.id)
    expect((await post('tap-1')).userMessage?.id).toBe(first.userMessage!.id)
    expect(count()).toBe(1)

    // The same words sent on purpose are a new message.
    await post('tap-2')
    expect(count()).toBe(2)
  } finally {
    await service.shutdown()
    db.close()
  }
})
