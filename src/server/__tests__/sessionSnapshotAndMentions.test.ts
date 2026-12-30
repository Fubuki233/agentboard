// Batch 3 backend & shared tests: session reference helpers, read-only sessionSnapshot,
// GET /chats/:id/snapshot route (gzip + 403/404), and cross-Agent buildPromptBlocks injection.
import { afterEach, describe, expect, test } from 'bun:test'
import { Database as SQLiteDatabase } from 'bun:sqlite'
import os from 'node:os'
import {
  SESSION_REFERENCE_MIME,
  SESSION_REFERENCE_SCHEME,
  createSessionReferenceAttachment,
  isSessionReferenceAttachment,
  parseSessionReferenceId,
  type ChatAttachment,
  type ChatSessionSnapshot,
} from '../../shared/acp'
import { createAcpRoutes } from '../acp/routes'
import { AcpChatService, buildPromptBlocks } from '../acp/service'
import { buildSessionSnapshot } from '../acp/sessionSnapshot'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

const currentUser = os.userInfo().username

function createTestHarness() {
  const db = new SQLiteDatabase(':memory:')
  const service = new AcpChatService(db, {
    specs: [
      { id: 'claude', name: 'Claude', command: ['echo', 'claude'], idleMinutes: 10 },
      { id: 'dsh', name: 'DeepSeek', command: ['echo', 'dsh'], idleMinutes: 10 },
      { id: 'codex', name: 'Codex', command: ['echo', 'codex'], idleMinutes: 10 },
    ],
  })
  const app = createAcpRoutes({
    chatService: service,
    resolveSystemUser: (requested) => {
      if (requested === 'forbidden-user') return null
      return requested || currentUser
    },
    defaultCwd: () => '/work/demo',
  })
  cleanups.push(async () => {
    await service.shutdown()
    db.close()
  })
  return { db, service, app }
}

describe('Batch 3: shared session reference helpers & backend snapshot/injection', () => {
  test('T1 [AC-1]: shared session reference helpers identify, create, and parse session attachments', () => {
    expect(SESSION_REFERENCE_MIME).toBe('application/x-agentboard-session')
    expect(SESSION_REFERENCE_SCHEME).toBe('agentboard-session://')

    const sessionAtt = createSessionReferenceAttachment({
      id: 'chat-abc-123',
      title: 'Fix auth redirect',
    })
    expect(sessionAtt).toEqual({
      id: 'session:chat-abc-123',
      name: 'Fix auth redirect',
      path: 'agentboard-session://chat-abc-123',
      mime: 'application/x-agentboard-session',
    })
    expect(isSessionReferenceAttachment(sessionAtt)).toBe(true)
    expect(parseSessionReferenceId(sessionAtt)).toBe('chat-abc-123')

    const untitledAtt = createSessionReferenceAttachment({ id: 'chat-empty', title: '   ' })
    expect(untitledAtt.name).toBe('引用会话')
    expect(parseSessionReferenceId(untitledAtt)).toBe('chat-empty')

    const fileAtt: ChatAttachment = {
      id: '/work/demo/src/app.ts',
      name: 'app.ts',
      path: '/work/demo/src/app.ts',
      mime: 'text/typescript',
    }
    expect(isSessionReferenceAttachment(fileAtt)).toBe(false)
    expect(parseSessionReferenceId(fileAtt)).toBeNull()
    expect(
      parseSessionReferenceId({ path: 'agentboard-session://   ', mime: SESSION_REFERENCE_MIME })
    ).toBeNull()
  })

  test('T2 [AC-2]: buildSessionSnapshot produces bounded read-only snapshot without mutating targetChat', () => {
    const { service } = createTestHarness()
    const target = service.createChat({
      systemUser: currentUser,
      agentId: 'dsh',
      cwd: '/work/demo',
      title: 'Backend Refactor <v1>',
    })

    service.store.appendMessage({
      chatId: target.id,
      role: 'user',
      content: 'First turn prompt',
      parts: [{ type: 'text', id: 'u1', text: 'First turn prompt' }],
    })
    service.store.appendMessage({
      chatId: target.id,
      role: 'assistant',
      content: 'First turn answer',
      parts: [{ type: 'text', id: 'a1', text: 'First turn answer' }],
    })
    service.store.appendMessage({
      chatId: target.id,
      role: 'user',
      content: 'Update routes.ts with snapshot endpoint',
      parts: [{ type: 'text', id: 'u2', text: 'Update routes.ts with snapshot endpoint' }],
    })
    service.store.appendMessage({
      chatId: target.id,
      role: 'assistant',
      content: `Implemented endpoint details: ${'x'.repeat(220)}`,
      parts: [
        { type: 'text', id: 'a2', text: `Implemented endpoint details: ${'x'.repeat(220)}` },
        {
          type: 'tool',
          id: 't2',
          title: 'Edit routes.ts',
          kind: 'edit',
          status: 'completed',
          diffs: [{ path: '/work/demo/src/routes.ts', oldText: 'a', newText: 'a\nb' }],
        },
        { type: 'outputs', id: 'o2', paths: ['/work/demo/src/routes.ts'] },
      ],
    })

    const beforeChat = service.store.getChat(target.id)!
    const beforeMessages = service.store.listMessages(target.id)

    const snapshot = buildSessionSnapshot(service.store, service.projections, beforeChat, {
      maxMessages: 2,
      maxCharsPerMessage: 120,
      maxTotalChars: 500,
    })

    expect(snapshot.chatId).toBe(target.id)
    expect(snapshot.title).toBe('Backend Refactor <v1>')
    expect(snapshot.agentId).toBe('dsh')
    expect(snapshot.cwd).toBe('/work/demo')
    expect(snapshot.turnCount).toBe(2)
    expect(snapshot.deliverables).toHaveLength(1)
    expect(snapshot.deliverables[0]!.path).toBe('/work/demo/src/routes.ts')
    expect(snapshot.truncated).toBe(true)
    expect(snapshot.excerpts).toHaveLength(2)
    expect(snapshot.excerpts[0]!.content).toBe('Update routes.ts with snapshot endpoint')
    expect(snapshot.excerpts[1]!.modifiedPaths).toEqual(['/work/demo/src/routes.ts'])
    expect(snapshot.markdown).toContain('<referenced_session read_only="true"')
    expect(snapshot.markdown).toContain('title="Backend Refactor &lt;v1&gt;"')
    expect(snapshot.markdown).toContain('/work/demo/src/routes.ts')
    expect(snapshot.markdown).toContain('</referenced_session>')

    // Strictly read-only: targetChat metadata and messages are unchanged.
    const afterChat = service.store.getChat(target.id)!
    const afterMessages = service.store.listMessages(target.id)
    expect(afterChat).toEqual(beforeChat)
    expect(afterMessages).toEqual(beforeMessages)
  })

  test('T3 [AC-3]: GET /chats/:id/snapshot enforces 403/404 and gzips payloads >= 2KB', async () => {
    const { service, app } = createTestHarness()
    const myChat = service.createChat({
      systemUser: currentUser,
      agentId: 'codex',
      cwd: '/work/demo',
      title: 'Snapshot Route Test',
    })
    const otherOwnerChat = service.createChat({
      systemUser: 'other-user',
      agentId: 'claude',
      cwd: '/work/other',
      title: 'Private Chat',
    })

    for (let i = 1; i <= 4; i += 1) {
      service.store.appendMessage({
        chatId: myChat.id,
        role: 'user',
        content: `Turn ${i}: ${'detail '.repeat(60)}`,
        parts: [{ type: 'text', id: `u-${i}`, text: `Turn ${i}: ${'detail '.repeat(60)}` }],
      })
      service.store.appendMessage({
        chatId: myChat.id,
        role: 'assistant',
        content: `Reply ${i}: ${'output '.repeat(80)}`,
        parts: [{ type: 'text', id: `a-${i}`, text: `Reply ${i}: ${'output '.repeat(80)}` }],
      })
    }

    const r403 = await app.request(`/chats/${myChat.id}/snapshot?systemUser=forbidden-user`)
    expect(r403.status).toBe(403)

    const rUnknown = await app.request(`/chats/no-such-chat/snapshot?systemUser=${currentUser}`)
    expect(rUnknown.status).toBe(404)

    const rWrongOwner = await app.request(
      `/chats/${otherOwnerChat.id}/snapshot?systemUser=${currentUser}`
    )
    expect(rWrongOwner.status).toBe(404)

    const okRes = await app.request(`/chats/${myChat.id}/snapshot?systemUser=${currentUser}`, {
      headers: { 'Accept-Encoding': 'gzip' },
    })
    expect(okRes.status).toBe(200)
    expect(okRes.headers.get('content-encoding')).toBe('gzip')

    const compressed = new Uint8Array(await okRes.arrayBuffer())
    const decoded = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(compressed))) as {
      snapshot: ChatSessionSnapshot
    }
    expect(decoded.snapshot.chatId).toBe(myChat.id)
    expect(decoded.snapshot.agentId).toBe('codex')
    expect(decoded.snapshot.turnCount).toBe(4)
    expect(decoded.snapshot.markdown).toContain('<referenced_session read_only="true"')
  })

  test('T4 [AC-4]: buildPromptBlocks injects cross-Agent snapshot markdown as text block and never emits resource_link for session refs', async () => {
    const { service } = createTestHarness()
    const dshChat = service.createChat({
      systemUser: currentUser,
      agentId: 'dsh',
      cwd: '/work/demo',
      title: 'DeepSeek Research',
    })
    service.store.appendMessage({
      chatId: dshChat.id,
      role: 'user',
      content: 'Find the bug in parser',
      parts: [{ type: 'text', id: 'du1', text: 'Find the bug in parser' }],
    })
    service.store.appendMessage({
      chatId: dshChat.id,
      role: 'assistant',
      content: 'Root cause is off-by-one slice in mentionTrigger.ts',
      parts: [
        {
          type: 'text',
          id: 'da1',
          text: 'Root cause is off-by-one slice in mentionTrigger.ts',
        },
      ],
    })

    // Claude chat referencing the same user's dsh chat + a regular file attachment.
    const claudeChat = service.createChat({
      systemUser: currentUser,
      agentId: 'claude',
      cwd: '/work/demo',
      title: 'Claude Fix',
    })

    const sessionRef = createSessionReferenceAttachment(dshChat)
    const fileAtt: ChatAttachment = {
      id: '/work/demo/src/mentionTrigger.ts',
      name: 'mentionTrigger.ts',
      path: '/work/demo/src/mentionTrigger.ts',
      mime: 'text/typescript',
    }

    const blocks = await buildPromptBlocks('Please apply this fix', [sessionRef, fileAtt], {
      resolveSessionSnapshot: (targetChatId) =>
        service.getChatSnapshot(targetChatId, claudeChat.systemUser),
    })

    expect(blocks[0]).toEqual({ type: 'text', text: 'Please apply this fix' })

    const snapshotBlock = blocks.find(
      (b) =>
        b.type === 'text' &&
        typeof b.text === 'string' &&
        b.text.includes('<referenced_session read_only="true"')
    )
    expect(snapshotBlock).toBeDefined()
    expect(snapshotBlock!.text as string).toContain('agent="dsh"')
    expect(snapshotBlock!.text as string).toContain(
      'Root cause is off-by-one slice in mentionTrigger.ts'
    )

    const resourceLinks = blocks.filter((b) => b.type === 'resource_link')
    expect(resourceLinks).toHaveLength(1)
    expect(resourceLinks[0]!.uri).toBe('file:///work/demo/src/mentionTrigger.ts')
    expect(
      blocks.some(
        (b) =>
          typeof b.uri === 'string' &&
          (b.uri.includes('agentboard-session://') || b.uri.startsWith('file://agentboard-session://'))
      )
    ).toBe(false)
  })

  test('T5 [AC-4]: buildPromptBlocks skips missing or cross-user unauthorized session references without leaking data', async () => {
    const { service } = createTestHarness()
    const victimChat = service.createChat({
      systemUser: 'alice',
      agentId: 'codex',
      cwd: '/work/alice',
      title: 'Alice Secret Token Audit',
    })
    service.store.appendMessage({
      chatId: victimChat.id,
      role: 'user',
      content: 'SECRET_KEY=super-secret-value',
      parts: [{ type: 'text', id: 'vu1', text: 'SECRET_KEY=super-secret-value' }],
    })

    const bobChat = service.createChat({
      systemUser: 'bob',
      agentId: 'claude',
      cwd: '/work/bob',
      title: 'Bob Chat',
    })

    const crossUserRef = createSessionReferenceAttachment(victimChat)
    const missingRef = createSessionReferenceAttachment({
      id: 'non-existent-chat-id',
      title: 'Missing',
    })

    const blocks = await buildPromptBlocks('', [crossUserRef, missingRef], {
      resolveSessionSnapshot: (targetChatId) =>
        service.getChatSnapshot(targetChatId, bobChat.systemUser),
    })

    const serialized = JSON.stringify(blocks)
    expect(serialized).not.toContain('SECRET_KEY')
    expect(serialized).not.toContain('super-secret-value')
    expect(serialized).not.toContain('Alice Secret Token Audit')
    expect(blocks.filter((b) => b.type === 'resource_link')).toHaveLength(0)
  })
})
