// Batch 2 backend tests: incremental ChatProjectionRegistry, projection & uncompacted turn-diff routes.
import { afterEach, describe, expect, test } from 'bun:test'
import { Database as SQLiteDatabase } from 'bun:sqlite'
import os from 'node:os'
import type { ChatPart, ChatSessionProjection, ChatTurnDiffPayload } from '../../shared/acp'
import { createAcpRoutes } from '../acp/routes'
import { AcpChatService } from '../acp/service'
import { ActiveTurn } from '../acp/turns'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

const currentUser = os.userInfo().username

function createTestHarness() {
  const db = new SQLiteDatabase(':memory:')
  const service = new AcpChatService(db, {
    specs: [{ id: 'claude', name: 'Claude', command: ['echo', 'acp'], idleMinutes: 10 }],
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

function makeEditParts(
  filePath: string,
  oldText: string | undefined,
  newText: string,
  extraOutputs: string[] = []
): ChatPart[] {
  const parts: ChatPart[] = [
    { type: 'text', id: 'txt-1', text: 'Done.' },
    {
      type: 'tool',
      id: 'tool-1',
      title: `Edit ${filePath}`,
      kind: 'edit',
      status: 'completed',
      diffs: [{ path: filePath, oldText, newText }],
    },
  ]
  if (extraOutputs.length > 0) {
    parts.push({ type: 'outputs', id: 'out-1', paths: extraOutputs })
  }
  return parts
}

describe('ChatProjectionRegistry incremental updates, invalidation, and live overlay', () => {
  test('T1 [AC-1a]: builds and incrementally updates ChatSessionProjection without full rebuilds', () => {
    const { service } = createTestHarness()
    const chat = service.createChat({
      systemUser: currentUser,
      agentId: 'claude',
      cwd: '/work/demo',
      title: 'Projection Test',
    })

    const u1 = service.store.appendMessage({
      chatId: chat.id,
      role: 'user',
      content: 'Create hello.ts and update README',
      parts: [{ type: 'text', id: 'u1', text: 'Create hello.ts and update README' }],
    })
    const a1 = service.store.appendMessage({
      chatId: chat.id,
      role: 'assistant',
      content: 'Created hello.ts',
      parts: makeEditParts('/work/demo/hello.ts', undefined, 'line 1\nline 2', ['/work/demo/hello.ts']),
      meta: { seconds: 4 },
    })

    const first = service.getChatProjection(chat.id, currentUser)!
    expect(first).toBeTruthy()
    expect(first.chatId).toBe(chat.id)
    expect(first.version).toBe(1)
    expect(first.totalMessages).toBe(2)
    expect(first.turnCount).toBe(1)
    expect(service.projections.getRebuildCount(chat.id)).toBe(1)
    expect(first.turns[0]).toMatchObject({
      turnIndex: 1,
      userMessageId: u1.id,
      assistantMessageId: a1.id,
      promptPreview: 'Create hello.ts and update README',
      createdAt: u1.createdAt,
      completedAt: a1.createdAt,
      seconds: 4,
      status: 'completed',
      toolCount: 1,
      outputPaths: ['/work/demo/hello.ts'],
    })
    expect(first.turns[0]!.modifiedFiles).toEqual([
      { path: '/work/demo/hello.ts', added: 2, removed: 0, status: 'added', edits: 1 },
    ])

    // Subsequent appends update the cached projection incrementally via store observer.
    const u2 = service.store.appendMessage({
      chatId: chat.id,
      role: 'user',
      content: 'Modify hello.ts',
      parts: [{ type: 'text', id: 'u2', text: 'Modify hello.ts' }],
    })
    const a2 = service.store.appendMessage({
      chatId: chat.id,
      role: 'assistant',
      content: 'Updated hello.ts',
      parts: makeEditParts('/work/demo/hello.ts', 'line 1\nline 2', 'line 1\nline 2 edited\nline 3'),
      meta: { seconds: 2 },
    })

    const second = service.getChatProjection(chat.id, currentUser)!
    expect(service.projections.getRebuildCount(chat.id)).toBe(1)
    expect(second.version).toBe(3)
    expect(second.totalMessages).toBe(4)
    expect(second.turnCount).toBe(2)
    expect(second.turns[1]).toMatchObject({
      turnIndex: 2,
      userMessageId: u2.id,
      assistantMessageId: a2.id,
      promptPreview: 'Modify hello.ts',
      seconds: 2,
      status: 'completed',
      toolCount: 1,
    })
    expect(second.turns[1]!.modifiedFiles).toEqual([
      { path: '/work/demo/hello.ts', added: 2, removed: 1, status: 'modified', edits: 1 },
    ])
    expect(second.deliverables).toEqual([
      { path: '/work/demo/hello.ts', added: 4, removed: 1, status: 'added', edits: 2 },
    ])
  })

  test('T2 [AC-1b]: invalidates on rewind/delete/reset and overlays running ActiveTurn without mutating cache', async () => {
    const { service } = createTestHarness()
    const chat = service.createChat({
      systemUser: currentUser,
      agentId: 'claude',
      cwd: '/work/demo',
    })

    const u1 = service.store.appendMessage({
      chatId: chat.id,
      role: 'user',
      content: 'Turn 1',
      parts: [{ type: 'text', id: 'u1', text: 'Turn 1' }],
    })
    service.store.appendMessage({
      chatId: chat.id,
      role: 'assistant',
      content: 'Reply 1',
      parts: makeEditParts('/work/demo/a.ts', 'old', 'new'),
    })
    const u2 = service.store.appendMessage({
      chatId: chat.id,
      role: 'user',
      content: 'Turn 2',
      parts: [{ type: 'text', id: 'u2', text: 'Turn 2' }],
    })
    service.store.appendMessage({
      chatId: chat.id,
      role: 'assistant',
      content: 'Reply 2',
      parts: makeEditParts('/work/demo/b.ts', undefined, 'created'),
    })

    const beforeRewind = service.getChatProjection(chat.id, currentUser)!
    expect(beforeRewind.turnCount).toBe(2)
    expect(service.projections.getRebuildCount(chat.id)).toBe(1)

    // Rewind from u2 invalidates the cached projection and drops turn 2.
    const deletedIds = service.store.deleteMessagesFrom(chat.id, u2.id)
    expect(deletedIds).toHaveLength(2)
    expect(service.projections.getRebuildCount(chat.id)).toBe(0)

    const afterRewind = service.getChatProjection(chat.id, currentUser)!
    expect(afterRewind.turnCount).toBe(1)
    expect(afterRewind.totalMessages).toBe(2)
    expect(afterRewind.turns[0]!.userMessageId).toBe(u1.id)
    expect(service.projections.getRebuildCount(chat.id)).toBe(1)

    // Overlay an in-progress ActiveTurn on a pending user message.
    const u3 = service.store.appendMessage({
      chatId: chat.id,
      role: 'user',
      content: 'Live turn prompt',
      parts: [{ type: 'text', id: 'u3', text: 'Live turn prompt' }],
    })
    const liveTurn = new ActiveTurn(chat.id)
    liveTurn.applyUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'live-tool-1',
      title: 'Editing live.ts',
      kind: 'edit',
      status: 'in_progress',
      content: [{ type: 'diff', path: '/work/demo/live.ts', oldText: 'a\nb', newText: 'a\nb\nc' }],
    })

    const liveProjection = service.projections.getProjection(chat.id, liveTurn)
    expect(liveProjection.turnCount).toBe(2)
    expect(liveProjection.turns[1]).toMatchObject({
      turnIndex: 2,
      userMessageId: u3.id,
      status: 'running',
      toolCount: 1,
      outputPaths: ['/work/demo/live.ts'],
      modifiedFiles: [
        { path: '/work/demo/live.ts', added: 1, removed: 0, status: 'modified', edits: 1 },
      ],
    })

    // Committed cache stays clean when queried without an active turn.
    const cleanCached = service.projections.getProjection(chat.id, null)
    expect(cleanCached.turns[1]!.status).toBe('pending')
    expect(cleanCached.turns[1]!.toolCount).toBe(0)

    // resetContext appends system notice and keeps projection consistent.
    const resetResult = await service.resetContext(chat.id, currentUser)
    expect(resetResult).not.toBeNull()
    const afterReset = service.getChatProjection(chat.id, currentUser)!
    expect(afterReset.totalMessages).toBe(4)

    // deleteChat invalidates the cache entry.
    expect(service.deleteChat(chat.id, currentUser)).toBe(true)
    expect(service.projections.getRebuildCount(chat.id)).toBe(0)
  })
})

describe('Projection and Turn Diff HTTP routes', () => {
  test('T3 [AC-1c]: GET /chats/:id/projection enforces 403/404 and gzips responses >= 2KB', async () => {
    const { service, app } = createTestHarness()
    const otherUserChat = service.createChat({
      systemUser: 'other-user',
      agentId: 'claude',
      cwd: '/work/other',
    })
    const myChat = service.createChat({
      systemUser: currentUser,
      agentId: 'claude',
      cwd: '/work/demo',
    })

    for (let i = 1; i <= 15; i += 1) {
      service.store.appendMessage({
        chatId: myChat.id,
        role: 'user',
        content: `Turn ${i}: implement a very descriptive prompt preview that pushes payload over 2KB`,
        parts: [{ type: 'text', id: `u-${i}`, text: `Turn ${i}` }],
      })
      service.store.appendMessage({
        chatId: myChat.id,
        role: 'assistant',
        content: `Done ${i}`,
        parts: makeEditParts(`/work/demo/src/file-${i}.ts`, 'old line', 'new line\nextra line'),
      })
    }

    const forbidden = await app.request(`/chats/${myChat.id}/projection?systemUser=forbidden-user`)
    expect(forbidden.status).toBe(403)

    const unknown = await app.request(`/chats/missing-id/projection?systemUser=${currentUser}`)
    expect(unknown.status).toBe(404)

    const wrongOwner = await app.request(`/chats/${otherUserChat.id}/projection?systemUser=${currentUser}`)
    expect(wrongOwner.status).toBe(404)

    const ok = await app.request(`/chats/${myChat.id}/projection?systemUser=${currentUser}`, {
      headers: { 'Accept-Encoding': 'gzip' },
    })
    expect(ok.status).toBe(200)
    expect(ok.headers.get('content-encoding')).toBe('gzip')

    const compressed = new Uint8Array(await ok.arrayBuffer())
    const decoded = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(compressed))) as {
      projection: ChatSessionProjection
    }
    expect(decoded.projection.chatId).toBe(myChat.id)
    expect(decoded.projection.turnCount).toBe(15)
    expect(decoded.projection.deliverables).toHaveLength(15)
  })

  test('T4 [AC-1d]: GET /chats/:id/turns/:messageId/diffs returns uncompacted SQLite diffs for user or assistant messageId', async () => {
    const { service, app } = createTestHarness()
    const chat = service.createChat({
      systemUser: currentUser,
      agentId: 'claude',
      cwd: '/work/demo',
    })

    const hugeOld = Array.from({ length: 260 }, (_, idx) => `old-line-${idx}-padding-text`).join('\n')
    const hugeNew = Array.from({ length: 260 }, (_, idx) => `new-line-${idx}-padding-text`).join('\n')
    expect(hugeOld.length).toBeGreaterThan(4000)

    const userMsg = service.store.appendMessage({
      chatId: chat.id,
      role: 'user',
      content: 'Refactor big file',
      parts: [{ type: 'text', id: 'u1', text: 'Refactor big file' }],
    })
    const assistantMsg = service.store.appendMessage({
      chatId: chat.id,
      role: 'assistant',
      content: 'Refactored big file',
      parts: makeEditParts('/work/demo/big.ts', hugeOld, hugeNew),
    })

    // Confirm GET /chats/:id compacted the diff payload.
    const detailRes = await app.request(`/chats/${chat.id}?systemUser=${currentUser}`)
    expect(detailRes.status).toBe(200)
    const detailJson = (await detailRes.json()) as {
      chat: { messages: Array<{ id: string; parts: ChatPart[] }> }
    }
    const detailTool = detailJson.chat.messages[1]!.parts.find((p) => p.type === 'tool') as Extract<
      ChatPart,
      { type: 'tool' }
    >
    expect(detailTool.diffs![0]!.newText).toContain('已省略')

    // Fetch via assistant messageId -> uncompacted full diff.
    const resAssistant = await app.request(
      `/chats/${chat.id}/turns/${assistantMsg.id}/diffs?systemUser=${currentUser}`
    )
    expect(resAssistant.status).toBe(200)
    const bodyAssistant = (await resAssistant.json()) as { diff: ChatTurnDiffPayload }
    expect(bodyAssistant.diff.chatId).toBe(chat.id)
    expect(bodyAssistant.diff.messageId).toBe(assistantMsg.id)
    expect(bodyAssistant.diff.turnIndex).toBe(1)
    expect(bodyAssistant.diff.promptPreview).toBe('Refactor big file')
    expect(bodyAssistant.diff.files).toHaveLength(1)
    expect(bodyAssistant.diff.files[0]!.oldText).toBe(hugeOld)
    expect(bodyAssistant.diff.files[0]!.newText).toBe(hugeNew)

    // Fetch via paired user messageId -> resolves the same turn diff.
    const resUser = await app.request(
      `/chats/${chat.id}/turns/${userMsg.id}/diffs?systemUser=${currentUser}`
    )
    expect(resUser.status).toBe(200)
    const bodyUser = (await resUser.json()) as { diff: ChatTurnDiffPayload }
    expect(bodyUser.diff.messageId).toBe(assistantMsg.id)
    expect(bodyUser.diff.files[0]!.newText).toBe(hugeNew)
  })

  test('T5 [AC-1e]: merges repeated edits to same path within a turn, computes line stats, added vs modified status, and dedupes outputPaths', async () => {
    const { service, app } = createTestHarness()
    const chat = service.createChat({
      systemUser: currentUser,
      agentId: 'claude',
      cwd: '/work/demo',
    })

    service.store.appendMessage({
      chatId: chat.id,
      role: 'user',
      content: 'Multi-edit turn',
      parts: [{ type: 'text', id: 'u1', text: 'Multi-edit turn' }],
    })
    const assistantMsg = service.store.appendMessage({
      chatId: chat.id,
      role: 'assistant',
      content: 'Edited twice and created file',
      parts: [
        {
          type: 'tool',
          id: 't1',
          title: 'Edit existing 1',
          status: 'completed',
          diffs: [{ path: '/work/demo/existing.ts', oldText: 'a\nb', newText: 'a\nc' }],
        },
        {
          type: 'tool',
          id: 't2',
          title: 'Edit existing 2 + create new',
          status: 'completed',
          diffs: [
            { path: '/work/demo/existing.ts', oldText: 'a\nc', newText: 'a\nc\nd' },
            { path: '/work/demo/new.ts', oldText: undefined, newText: 'x' },
          ],
        },
        {
          type: 'tool',
          id: 't3',
          title: 'Follow-up edit to new file',
          status: 'completed',
          diffs: [{ path: '/work/demo/new.ts', oldText: 'x', newText: 'x\ny' }],
        },
        {
          type: 'outputs',
          id: 'o1',
          paths: ['/work/demo/existing.ts', '/work/demo/report.txt', '/work/demo/report.txt'],
        },
      ],
    })

    const res = await app.request(
      `/chats/${chat.id}/turns/${assistantMsg.id}/diffs?systemUser=${currentUser}`
    )
    expect(res.status).toBe(200)
    const { diff } = (await res.json()) as { diff: ChatTurnDiffPayload }

    expect(diff.outputPaths).toEqual([
      '/work/demo/existing.ts',
      '/work/demo/new.ts',
      '/work/demo/report.txt',
    ])

    const existingFile = diff.files.find((f) => f.path === '/work/demo/existing.ts')!
    expect(existingFile).toEqual({
      path: '/work/demo/existing.ts',
      oldText: 'a\nb',
      newText: 'a\nc\nd',
      added: 2,
      removed: 1,
      status: 'modified',
      edits: 2,
    })

    const newFile = diff.files.find((f) => f.path === '/work/demo/new.ts')!
    expect(newFile).toEqual({
      path: '/work/demo/new.ts',
      oldText: '',
      newText: 'x\ny',
      added: 2,
      removed: 0,
      status: 'added',
      edits: 2,
    })
  })

  test('T6 [AC-1f]: GET /chats/:id/turns/:messageId/diffs enforces 403 and 404 boundaries', async () => {
    const { service, app } = createTestHarness()
    const myChat = service.createChat({
      systemUser: currentUser,
      agentId: 'claude',
      cwd: '/work/demo',
    })
    const otherChat = service.createChat({
      systemUser: 'other-user',
      agentId: 'claude',
      cwd: '/work/other',
    })
    const otherMsg = service.store.appendMessage({
      chatId: otherChat.id,
      role: 'user',
      content: 'Other user prompt',
      parts: [{ type: 'text', id: 'u1', text: 'Other user prompt' }],
    })

    const r403 = await app.request(`/chats/${myChat.id}/turns/msg-1/diffs?systemUser=forbidden-user`)
    expect(r403.status).toBe(403)

    const rUnknownChat = await app.request(`/chats/no-such-chat/turns/msg-1/diffs?systemUser=${currentUser}`)
    expect(rUnknownChat.status).toBe(404)

    const rWrongOwner = await app.request(
      `/chats/${otherChat.id}/turns/${otherMsg.id}/diffs?systemUser=${currentUser}`
    )
    expect(rWrongOwner.status).toBe(404)

    const rUnknownMsg = await app.request(
      `/chats/${myChat.id}/turns/missing-msg/diffs?systemUser=${currentUser}`
    )
    expect(rUnknownMsg.status).toBe(404)
  })
})
