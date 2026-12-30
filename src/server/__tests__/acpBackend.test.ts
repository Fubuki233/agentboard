import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Database as SQLiteDatabase } from 'bun:sqlite'
import type { Hono } from 'hono'
import type { ChatMessage, ChatStreamEvent } from '../../shared/acp'
import { AcpRpc, RpcError } from '../acp/rpc'
import {
  deriveModes,
  parseSessionOptionsFromResult,
  parseSlashCommands,
} from '../acp/options'
import { ActiveTurn, compactChatParts, compactDiffBlock } from '../acp/turns'
import { AcpChatStore } from '../acp/store'
import { AcpChatService, buildPromptBlocks } from '../acp/service'
import { createAcpRoutes } from '../acp/routes'
import { startAcpDaemon } from '../acp/daemon'
import { SessionTaskTracker } from '../acp/backgroundTasks'
import { getRegisteredAcpAgents } from '../acp/registry'
import { createAcpProxyRoutes } from '../acp/proxy'

function createMockRpcPair() {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const encoder = new TextEncoder()
  const stdout = new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl
    },
  })
  const sent: Array<Record<string, unknown>> = []
  const rpc = new AcpRpc(stdout, {
    write(data) {
      const text = typeof data === 'string' ? data : new TextDecoder().decode(data)
      for (const line of text.split('\n')) {
        const trimmed = line.trim()
        if (trimmed) sent.push(JSON.parse(trimmed) as Record<string, unknown>)
      }
      return text.length
    },
  })

  const pushMessage = (payload: Record<string, unknown>) => {
    controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`))
  }

  return {
    rpc,
    sent,
    pushMessage,
    closeStream: () => controller.close(),
  }
}

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 10))

describe('AcpRpc', () => {
  test('performs request/response round-trip and propagates RPC errors', async () => {
    const { rpc, sent, pushMessage, closeStream } = createMockRpcPair()

    const okPromise = rpc.request('initialize', { protocolVersion: 1 })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: 1 },
    })

    pushMessage({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1, ok: true } })
    expect(await okPromise).toEqual({ protocolVersion: 1, ok: true })

    const errPromise = rpc.request('session/new', { cwd: '/tmp' })
    pushMessage({
      jsonrpc: '2.0',
      id: 2,
      error: { code: -32602, message: 'Invalid cwd' },
    })

    let caught: unknown
    try {
      await errPromise
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(RpcError)
    expect((caught as RpcError).code).toBe(-32602)
    expect((caught as RpcError).message).toBe('Invalid cwd')

    closeStream()
    await rpc.waitClosed()
  })

  test('handles incoming agent request asynchronously without blocking notifications', async () => {
    const { rpc, sent, pushMessage, closeStream } = createMockRpcPair()
    const notifications: Array<{ method: string; params: Record<string, unknown> }> = []
    let resolvePermission!: (value: unknown) => void

    rpc.handlers.set(
      'session/request_permission',
      () =>
        new Promise((resolve) => {
          resolvePermission = resolve
        })
    )
    rpc.onNotification = (method, params) => {
      notifications.push({ method, params })
    }

    pushMessage({
      jsonrpc: '2.0',
      id: 'agent-req-1',
      method: 'session/request_permission',
      params: { toolCallId: 'tool-1' },
    })
    pushMessage({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionUpdate: 'agent_message_chunk', content: { text: 'hi' } },
    })

    await flushMicrotasks()
    expect(notifications).toHaveLength(1)
    expect(notifications[0].method).toBe('session/update')
    expect(sent).toHaveLength(0)

    resolvePermission({ outcome: { outcome: 'selected', optionId: 'allow' } })
    await flushMicrotasks()

    expect(sent).toHaveLength(1)
    expect(sent[0]).toEqual({
      jsonrpc: '2.0',
      id: 'agent-req-1',
      result: { outcome: { outcome: 'selected', optionId: 'allow' } },
    })

    closeStream()
    await rpc.waitClosed()
  })

  test('rejects pending requests when the stream closes', async () => {
    const { rpc, closeStream } = createMockRpcPair()
    let closedCalled = false
    rpc.onClose = () => {
      closedCalled = true
    }

    const pending = rpc.request('session/prompt', { sessionId: 's1' })
    closeStream()

    let caught: unknown
    try {
      await pending
    } catch (err) {
      caught = err
    }
    await rpc.waitClosed()

    expect(caught).toBeInstanceOf(RpcError)
    expect((caught as RpcError).code).toBe(-32000)
    expect(rpc.closed).toBe(true)
    expect(closedCalled).toBe(true)
  })
})

describe('ACP options parsers', () => {
  test('parseSessionOptionsFromResult parses select, groups, boolean, and derives modes', () => {
    const parsed = parseSessionOptionsFromResult({
      configOptions: [
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'sonnet',
          options: [
            { value: 'haiku', name: 'Haiku', description: 'Fast' },
            {
              group: 'reasoning',
              name: 'Reasoning',
              options: [{ value: 'sonnet', name: 'Sonnet' }],
            },
          ],
        },
        {
          id: 'thinking',
          name: 'Extended Thinking',
          type: 'boolean',
          currentValue: true,
        },
        {
          id: 'approval',
          name: 'Mode',
          category: 'mode',
          type: 'select',
          currentValue: 'code',
          options: [
            {
              group: 'modes',
              name: 'Modes',
              options: [
                { value: 'ask', name: 'Ask' },
                { value: 'code', name: 'Code', description: 'Edit files' },
              ],
            },
          ],
        },
      ],
    })

    expect(parsed.legacyModel).toBe(false)
    expect(parsed.configOptions).toHaveLength(3)
    expect(parsed.configOptions[0]).toEqual({
      id: 'model',
      name: 'Model',
      description: undefined,
      category: 'model',
      type: 'select',
      currentValue: 'sonnet',
      options: [
        { value: 'haiku', name: 'Haiku', description: 'Fast' },
        {
          group: 'reasoning',
          name: 'Reasoning',
          options: [{ value: 'sonnet', name: 'Sonnet', description: undefined }],
        },
      ],
    })
    expect(parsed.configOptions[1]).toEqual({
      id: 'thinking',
      name: 'Extended Thinking',
      description: undefined,
      category: undefined,
      type: 'boolean',
      currentValue: true,
    })
    expect(parsed.modes).toEqual({
      current: 'code',
      optionId: 'approval',
      available: [
        { id: 'ask', name: 'Ask', description: undefined },
        { id: 'code', name: 'Code', description: 'Edit files' },
      ],
    })
  })

  test('parseSessionOptionsFromResult converts legacy models and deriveModes uses fallback', () => {
    const parsed = parseSessionOptionsFromResult({
      models: {
        currentModelId: 'gpt-5',
        availableModels: [
          { modelId: 'gpt-5', name: 'GPT-5', description: 'Primary' },
          { modelId: 'gpt-5-mini' },
        ],
      },
      modes: {
        currentModeId: 'plan',
        availableModes: [
          { id: 'plan', name: 'Plan', description: 'Read-only' },
          { id: 'build' },
        ],
      },
    })

    expect(parsed.legacyModel).toBe(true)
    expect(parsed.configOptions).toEqual([
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'gpt-5',
        options: [
          { value: 'gpt-5', name: 'GPT-5', description: 'Primary' },
          { value: 'gpt-5-mini', name: 'gpt-5-mini', description: undefined },
        ],
      },
    ])
    expect(parsed.modes).toEqual({
      current: 'plan',
      available: [
        { id: 'plan', name: 'Plan', description: 'Read-only' },
        { id: 'build', name: 'build', description: undefined },
      ],
    })
    expect(deriveModes(parsed.configOptions, null)).toBeNull()
  })

  test('parseSlashCommands normalizes valid commands and skips malformed items', () => {
    expect(parseSlashCommands(null)).toEqual([])
    expect(
      parseSlashCommands([
        null,
        { description: 'Missing name' },
        { name: 'compact', description: 'Compact context', input: { hint: '[topic]' } },
        { name: 'help' },
      ])
    ).toEqual([
      { name: 'compact', description: 'Compact context', hint: '[topic]' },
      { name: 'help', description: undefined, hint: undefined },
    ])
  })
})

describe('ActiveTurn', () => {
  test('keeps the tail of an interrupted message apart from the answer after it', () => {
    const turn = new ActiveTurn('chat-1')
    const chunk = (messageId: string, text: string) =>
      turn.applyUpdate({
        sessionUpdate: 'agent_message_chunk',
        messageId,
        content: { type: 'text', text },
      })
    chunk('m-old', '等它提交。')
    chunk('m-new', '“取值”就是')
    chunk('m-new', '固定选项。')
    expect(turn.parts.map((p) => (p.type === 'text' ? p.text : p.type))).toEqual([
      '等它提交。',
      '“取值”就是固定选项。',
    ])
    expect(turn.plainText).toBe('等它提交。\n\n“取值”就是固定选项。')
  })

  test('closes thought with seconds on agent_message_chunk and updates plan in-place', () => {
    const turn = new ActiveTurn('chat-1')

    turn.applyUpdate({
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: 'Analyzing ' },
    })
    turn.applyUpdate({
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: 'code' },
    })
    turn.applyUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Done.' },
    })

    expect(turn.parts).toHaveLength(2)
    expect(turn.parts[0]).toMatchObject({
      type: 'thought',
      text: 'Analyzing code',
    })
    if (turn.parts[0]?.type === 'thought') {
      expect(typeof turn.parts[0].seconds).toBe('number')
    }
    expect(turn.parts[1]).toMatchObject({ type: 'text', text: 'Done.' })
    expect(turn.plainText).toBe('Done.')

    turn.applyUpdate({
      sessionUpdate: 'plan',
      entries: [{ content: 'Read file', status: 'in_progress', priority: 'high' }],
    })
    turn.applyUpdate({
      sessionUpdate: 'plan',
      entries: [{ content: 'Read file', status: 'completed' }],
    })

    const planParts = turn.parts.filter((p) => p.type === 'plan')
    expect(planParts).toHaveLength(1)
    expect(planParts[0]).toMatchObject({
      type: 'plan',
      entries: [{ content: 'Read file', status: 'completed', priority: undefined }],
    })
  })

  test('tracks diff paths from tool_call_update and emits outputs part on finalize', () => {
    const turn = new ActiveTurn('chat-2')

    turn.applyUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-1',
      title: 'Edit file',
      kind: 'edit',
      status: 'in_progress',
      rawInput: { path: 'src/a.ts' },
    })
    turn.applyUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-1',
      status: 'completed',
      locations: [{ path: 'src/a.ts', line: 10 }],
      content: [
        { type: 'diff', path: 'src/a.ts', oldText: 'const x = 1', newText: 'const x = 2' },
        { type: 'content', content: { type: 'text', text: 'Updated src/a.ts' } },
      ],
    })

    expect(turn.touchedPaths).toEqual(['src/a.ts'])
    const toolPart = turn.parts.find((p) => p.type === 'tool')
    expect(toolPart).toMatchObject({
      type: 'tool',
      id: 'call-1',
      status: 'completed',
      output: 'Updated src/a.ts',
      locations: [{ path: 'src/a.ts', line: 10 }],
      diffs: [{ path: 'src/a.ts', oldText: 'const x = 1', newText: 'const x = 2' }],
    })

    const savedMsg: ChatMessage = {
      id: 'm-1',
      chatId: 'chat-2',
      role: 'assistant',
      content: '',
      parts: turn.parts,
      createdAt: new Date().toISOString(),
    }
    turn.finalize(savedMsg)

    expect(turn.done).toBe(true)
    const outputsPart = turn.parts.find((p) => p.type === 'outputs')
    expect(outputsPart).toMatchObject({ type: 'outputs', paths: ['src/a.ts'] })
  })

  test('manages askPermission and answerPermission lifecycle', async () => {
    const turn = new ActiveTurn('chat-3')
    const notifiedTitles: string[] = []
    turn.onAskPermission = (title) => notifiedTitles.push(title)

    const permPromise = turn.askPermission({
      toolCall: { title: 'Run tests', rawInput: { cmd: 'bun test' } },
      options: [
        { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
    })

    expect(turn.waitingPermission).toBe(true)
    expect(notifiedTitles).toEqual(['Run tests'])
    const permPart = turn.parts.find((p) => p.type === 'permission')
    expect(permPart).toBeDefined()
    if (!permPart || permPart.type !== 'permission') throw new Error('Expected permission part')

    expect(turn.answerPermission('unknown-id', 'allow')).toBe(false)
    expect(turn.answerPermission(permPart.requestId, 'allow')).toBe(true)
    expect(await permPromise).toBe('allow')
    expect(turn.waitingPermission).toBe(false)
    expect(permPart.status).toBe('answered')
    expect(permPart.chosenOptionId).toBe('allow')
    expect(permPart.chosenLabel).toBe('Allow once')
  })

  test('replays prior events to late SSE subscribers and streams subsequent events', () => {
    const turn = new ActiveTurn('chat-4')
    turn.applyUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Hello ' },
    })

    const lateEvents: ChatStreamEvent[] = []
    const unsub = turn.subscribe((event) => {
      lateEvents.push(event)
    })

    expect(lateEvents.map((e) => e.type)).toEqual(['turn_start', 'part'])

    turn.applyUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'world' },
    })
    turn.finalize()

    expect(lateEvents.map((e) => e.type)).toEqual([
      'turn_start',
      'part',
      'text_delta',
      'end',
    ])
    unsub()

    const afterDoneEvents: ChatStreamEvent[] = []
    const unsubAfter = turn.subscribe((event) => afterDoneEvents.push(event))
    expect(afterDoneEvents.map((e) => e.type)).toEqual(['turn_start', 'part', 'end'])
    expect(
      afterDoneEvents[1]?.type === 'part' && afterDoneEvents[1].part.type === 'text'
        ? afterDoneEvents[1].part.text
        : ''
    ).toBe('Hello world')
    unsubAfter()
  })

  test('compacts thousands of token deltas and task updates into O(parts) replay snapshot', () => {
    const turn = new ActiveTurn('chat-long')
    for (let i = 0; i < 2000; i += 1) {
      turn.applyUpdate({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'a' },
      })
    }
    for (let i = 0; i < 500; i += 1) {
      turn.emit({
        type: 'tasks',
        tasks: [
          {
            id: 't1',
            kind: 'subagent',
            name: `step-${i}`,
            status: 'running',
            startedAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:01.000Z',
          },
        ],
      })
    }

    const replayed: ChatStreamEvent[] = []
    const unsub = turn.subscribe((ev) => replayed.push(ev))
    unsub()

    expect(replayed.map((e) => e.type)).toEqual(['turn_start', 'part', 'tasks'])
    const textPart = replayed[1]?.type === 'part' ? replayed[1].part : null
    expect(textPart?.type === 'text' ? textPart.text.length : 0).toBe(2000)
    const tasksEv = replayed[2]?.type === 'tasks' ? replayed[2].tasks : []
    expect(tasksEv[0]?.name).toBe('step-499')
  })
})

describe('AcpChatStore', () => {
  let db: SQLiteDatabase
  let store: AcpChatStore

  beforeEach(() => {
    db = new SQLiteDatabase(':memory:')
    store = new AcpChatStore(db)
  })

  afterEach(() => {
    db.close()
  })

  test('creates, lists, and filters chats by systemUser and slot', () => {
    const aliceDefault = store.createChat({
      systemUser: 'alice',
      agentId: 'agy',
      cwd: '/tmp/alice',
      title: 'Alice Default',
    })
    const aliceWork = store.createChat({
      systemUser: 'alice',
      slot: 'work',
      agentId: 'claude',
      cwd: '/tmp/alice/work',
      title: 'Alice Work',
    })
    store.createChat({
      systemUser: 'bob',
      slot: 'work',
      agentId: 'agy',
      cwd: '/tmp/bob',
      title: 'Bob Work',
    })

    expect(store.listChats({ systemUser: 'alice' }).map((c) => c.id).sort()).toEqual(
      [aliceDefault.id, aliceWork.id].sort()
    )
    expect(store.listChats({ systemUser: 'alice', slot: 'default' }).map((c) => c.id)).toEqual([
      aliceDefault.id,
    ])
    expect(store.listChats({ systemUser: 'alice', slot: 'work' }).map((c) => c.id)).toEqual([
      aliceWork.id,
    ])
    expect(store.listChats({ systemUser: 'bob', slot: 'work' })).toHaveLength(1)
  })

  test('updates title, pin ordering, and archive filtering', () => {
    const first = store.createChat({
      systemUser: 'alice',
      agentId: 'agy',
      cwd: '/tmp',
      title: 'First',
    })
    const second = store.createChat({
      systemUser: 'alice',
      agentId: 'agy',
      cwd: '/tmp',
      title: 'Second',
    })

    const renamed = store.updateChat(first.id, { title: 'Renamed First', pinned: true })
    expect(renamed?.title).toBe('Renamed First')
    expect(renamed?.pinned).toBe(true)

    expect(store.listChats({ systemUser: 'alice' })[0]?.id).toBe(first.id)

    store.updateChat(second.id, { archived: true })
    expect(store.listChats({ systemUser: 'alice' }).map((c) => c.id)).toEqual([first.id])
    expect(
      store.listChats({ systemUser: 'alice', includeArchived: true }).map((c) => c.id)
    ).toEqual([first.id, second.id])
  })

  test('appends, lists, copies messages, and cascade deletes on chat removal', () => {
    const source = store.createChat({
      systemUser: 'alice',
      agentId: 'agy',
      cwd: '/tmp',
    })
    const target = store.createChat({
      systemUser: 'alice',
      agentId: 'agy',
      cwd: '/tmp',
    })

    store.appendMessage({
      chatId: source.id,
      role: 'user',
      content: 'Hello   ACP',
      parts: [{ type: 'text', id: 'p1', text: 'Hello   ACP' }],
      attachments: [{ id: 'a1', name: 'note.md', path: '/tmp/note.md' }],
    })
    store.appendMessage({
      chatId: source.id,
      role: 'assistant',
      content: 'Hi there',
      parts: [{ type: 'text', id: 'p2', text: 'Hi there' }],
      meta: { seconds: 0.4, stopReason: 'end_turn' },
    })

    const updatedSource = store.getChat(source.id)
    expect(updatedSource?.lastMessagePreview).toBe('Hi there')

    const sourceMsgs = store.listMessages(source.id)
    expect(sourceMsgs).toHaveLength(2)
    expect(sourceMsgs[0]?.attachments).toEqual([
      { id: 'a1', name: 'note.md', path: '/tmp/note.md' },
    ])
    expect(sourceMsgs[1]?.meta).toEqual({ seconds: 0.4, stopReason: 'end_turn' })

    store.copyMessages(source.id, target.id)
    const copiedMsgs = store.listMessages(target.id)
    expect(copiedMsgs).toHaveLength(2)
    expect(copiedMsgs.map((m) => m.content)).toEqual(['Hello   ACP', 'Hi there'])

    expect(store.deleteChat(source.id)).toBe(true)
    expect(store.getChat(source.id)).toBeNull()
    expect(store.listMessages(source.id)).toHaveLength(0)
    const rawCount = db
      .prepare('SELECT COUNT(*) AS cnt FROM acp_messages WHERE chat_id = ?')
      .get(source.id) as { cnt: number }
    expect(rawCount.cnt).toBe(0)
    expect(store.listMessages(target.id)).toHaveLength(2)
  })
})

describe('createAcpRoutes', () => {
  let db: SQLiteDatabase
  let service: AcpChatService
  let app: Hono

  beforeEach(() => {
    db = new SQLiteDatabase(':memory:')
    service = new AcpChatService(db, {
      specs: [
        {
          id: 'agy',
          name: 'Antigravity',
          command: ['echo', 'acp'],
          idleMinutes: 10,
        },
      ],
    })
    app = createAcpRoutes({
      chatService: service,
      resolveSystemUser: (requested) =>
        requested === 'alice' || requested === 'bob' ? requested : null,
      defaultCwd: (systemUser) => `/home/${systemUser}`,
    })
  })

  afterEach(async () => {
    await service.shutdown()
    db.close()
  })

  test('enforces 403 when resolveSystemUser returns null', async () => {
    const agentsRes = await app.request('http://localhost/acp/agents?systemUser=mallory')
    expect(agentsRes.status).toBe(403)

    const listRes = await app.request('http://localhost/chats')
    expect(listRes.status).toBe(403)

    const createRes = await app.request('http://localhost/chats', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ systemUser: 'mallory', agentId: 'agy' }),
    })
    expect(createRes.status).toBe(403)

    const getRes = await app.request('http://localhost/chats/missing?systemUser=mallory')
    expect(getRes.status).toBe(403)

    const patchRes = await app.request('http://localhost/chats/missing', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ systemUser: 'mallory', title: 'x' }),
    })
    expect(patchRes.status).toBe(403)

    const deleteRes = await app.request('http://localhost/chats/missing?systemUser=mallory', {
      method: 'DELETE',
    })
    expect(deleteRes.status).toBe(403)
  })

  test('performs HTTP CRUD and returns 404 when chat belongs to another systemUser', async () => {
    const agentsRes = await app.request('http://localhost/acp/agents?systemUser=alice')
    expect(agentsRes.status).toBe(200)
    const agentsBody = (await agentsRes.json()) as { agents: Array<{ id: string }> }
    expect(agentsBody.agents.map((a) => a.id)).toEqual(['agy'])

    const createRes = await app.request('http://localhost/chats', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        systemUser: 'alice',
        slot: 'work',
        agentId: 'agy',
        title: 'Alice Thread',
      }),
    })
    expect(createRes.status).toBe(201)
    const createdBody = (await createRes.json()) as {
      chat: { id: string; cwd: string; title: string; slot: string | null }
    }
    expect(createdBody.chat.cwd).toBe('/home/alice')
    expect(createdBody.chat.title).toBe('Alice Thread')
    expect(createdBody.chat.slot).toBe('work')
    const chatId = createdBody.chat.id

    const listRes = await app.request('http://localhost/chats?systemUser=alice&slot=work')
    expect(listRes.status).toBe(200)
    const listBody = (await listRes.json()) as { chats: Array<{ id: string }> }
    expect(listBody.chats.map((c) => c.id)).toEqual([chatId])

    const getOwnerRes = await app.request(`http://localhost/chats/${chatId}?systemUser=alice`)
    expect(getOwnerRes.status).toBe(200)
    const detailBody = (await getOwnerRes.json()) as { chat: { id: string; messages: unknown[] } }
    expect(detailBody.chat.id).toBe(chatId)
    expect(detailBody.chat.messages).toEqual([])

    const getOtherRes = await app.request(`http://localhost/chats/${chatId}?systemUser=bob`)
    expect(getOtherRes.status).toBe(404)

    const patchOtherRes = await app.request(`http://localhost/chats/${chatId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ systemUser: 'bob', title: 'Hijack' }),
    })
    expect(patchOtherRes.status).toBe(404)

    const patchOwnerRes = await app.request(`http://localhost/chats/${chatId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ systemUser: 'alice', title: 'Updated Thread', pinned: true }),
    })
    expect(patchOwnerRes.status).toBe(200)
    const patchedBody = (await patchOwnerRes.json()) as {
      chat: { title: string; pinned: boolean }
    }
    expect(patchedBody.chat.title).toBe('Updated Thread')
    expect(patchedBody.chat.pinned).toBe(true)

    // Reset ACP context via /chats/:id/reset (used by /clear and /reset CLI commands)
    service.store.updateChat(chatId, { acpSessionId: 'acp-old-session', touchUpdatedAt: false })
    const resetRes = await app.request(
      `http://localhost/chats/${chatId}/reset?systemUser=alice`,
      { method: 'POST' }
    )
    expect(resetRes.status).toBe(200)
    const resetBody = (await resetRes.json()) as {
      chat: { acpSessionId: string | null }
      systemMessage: { role: string; content: string }
    }
    expect(resetBody.chat.acpSessionId).toBeNull()
    expect(resetBody.systemMessage.role).toBe('system')

    const deleteOtherRes = await app.request(
      `http://localhost/chats/${chatId}?systemUser=bob`,
      { method: 'DELETE' }
    )
    expect(deleteOtherRes.status).toBe(404)

    const deleteOwnerRes = await app.request(
      `http://localhost/chats/${chatId}?systemUser=alice`,
      { method: 'DELETE' }
    )
    expect(deleteOwnerRes.status).toBe(200)
    expect(await deleteOwnerRes.json()).toEqual({ ok: true })

    const getAfterDeleteRes = await app.request(`http://localhost/chats/${chatId}?systemUser=alice`)
    expect(getAfterDeleteRes.status).toBe(404)
  })

  test('queues messages while a turn is active, supports removal, and promotes via interrupt', async () => {
    const createRes = await app.request('http://localhost/chats', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ systemUser: 'alice', agentId: 'agy', title: 'Queue Test' }),
    })
    const { chat } = (await createRes.json()) as { chat: { id: string } }
    const chatId = chat.id

    // Simulate an in-flight active turn so sendMessage exercises mid-turn queueing cleanly
    const liveTurn = new ActiveTurn(chatId)
    const receivedEvents: ChatStreamEvent[] = []
    liveTurn.subscribe((ev) => receivedEvents.push(ev))
    ;(service as unknown as { activeTurns: Map<string, ActiveTurn> }).activeTurns.set(
      chatId,
      liveTurn
    )

    // Queue two follow-up messages while turn is active
    const q1Res = await app.request(`http://localhost/chats/${chatId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ systemUser: 'alice', text: '第一条插入消息' }),
    })
    expect(q1Res.status).toBe(202)
    const q1Body = (await q1Res.json()) as {
      queued: boolean
      queuedMessage: { id: string; text: string }
      queuedMessages: Array<{ id: string; text: string }>
    }
    expect(q1Body.queued).toBe(true)
    expect(q1Body.queuedMessage.text).toBe('第一条插入消息')
    expect(q1Body.queuedMessages).toHaveLength(1)

    const q2Res = await app.request(`http://localhost/chats/${chatId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ systemUser: 'alice', text: '第二条插入消息' }),
    })
    expect(q2Res.status).toBe(202)
    const q2Body = (await q2Res.json()) as {
      queued: boolean
      queuedMessage: { id: string; text: string }
      queuedMessages: Array<{ id: string; text: string }>
    }
    expect(q2Body.queuedMessages.map((m) => m.text)).toEqual([
      '第一条插入消息',
      '第二条插入消息',
    ])

    // GET detail exposes queuedMessages for reload recovery
    const detailRes = await app.request(`http://localhost/chats/${chatId}?systemUser=alice`)
    const detailBody = (await detailRes.json()) as {
      chat: { queuedMessages: Array<{ id: string; text: string }> }
    }
    expect(detailBody.chat.queuedMessages.map((m) => m.text)).toEqual([
      '第一条插入消息',
      '第二条插入消息',
    ])

    // Promote second queued message to front WITHOUT cancelling the active turn
    const promoteRes = await app.request(
      `http://localhost/chats/${chatId}/queue/${q2Body.queuedMessage.id}/interrupt?systemUser=alice`,
      { method: 'POST' }
    )
    expect(promoteRes.status).toBe(202)
    const promoteBody = (await promoteRes.json()) as {
      started: boolean
      queuedMessages: Array<{ id: string; text: string }>
    }
    expect(promoteBody.started).toBe(false)
    expect(promoteBody.queuedMessages.map((m) => m.text)).toEqual([
      '第二条插入消息',
      '第一条插入消息',
    ])
    expect(liveTurn.cancelled).toBe(false)

    // Remove the first queued item
    const delRes = await app.request(
      `http://localhost/chats/${chatId}/queue/${q1Body.queuedMessage.id}?systemUser=alice`,
      { method: 'DELETE' }
    )
    expect(delRes.status).toBe(200)
    const delBody = (await delRes.json()) as { queuedMessages: Array<{ text: string }> }
    expect(delBody.queuedMessages.map((m) => m.text)).toEqual(['第二条插入消息'])

    // Stream received queue_update events
    const queueEvents = receivedEvents.filter((e) => e.type === 'queue_update')
    expect(queueEvents.length).toBeGreaterThanOrEqual(4)
  })

  test('lists resumable sessions and restores archived chats via /chats/:id/resume', async () => {
    // Create an archived chat with history in /home/alice
    const oldRes = await app.request('http://localhost/chats', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        systemUser: 'alice',
        agentId: 'agy',
        cwd: '/home/alice',
        title: '历史排查任务',
        acpSessionId: 'acp-old-99',
      }),
    })
    const { chat: oldChat } = (await oldRes.json()) as { chat: { id: string } }
    service.store.appendMessage({
      chatId: oldChat.id,
      role: 'user',
      content: '之前的问题',
      parts: [{ type: 'text', id: 'u1', text: '之前的问题' }],
    })
    service.store.updateChat(oldChat.id, { archived: true, touchUpdatedAt: false })

    // Create a fresh current chat in /home/alice
    const curRes = await app.request('http://localhost/chats', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        systemUser: 'alice',
        agentId: 'agy',
        cwd: '/home/alice',
        title: '新聊天',
      }),
    })
    const { chat: curChat } = (await curRes.json()) as { chat: { id: string } }

    const listRes = await app.request(
      `http://localhost/chats/${curChat.id}/resumable?systemUser=alice`
    )
    expect(listRes.status).toBe(200)
    const listBody = (await listRes.json()) as {
      sessions: Array<{ sessionId: string; title: string; existingChatId?: string; archived?: boolean }>
    }
    expect(listBody.sessions).toHaveLength(1)
    expect(listBody.sessions[0]).toMatchObject({
      sessionId: 'acp-old-99',
      title: '历史排查任务',
      existingChatId: oldChat.id,
      archived: true,
    })

    // Resume the archived chat
    const resumeRes = await app.request(`http://localhost/chats/${curChat.id}/resume`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        systemUser: 'alice',
        sessionId: 'acp-old-99',
        targetChatId: oldChat.id,
      }),
    })
    expect(resumeRes.status).toBe(200)
    const resumeBody = (await resumeRes.json()) as {
      chat: { id: string; archived: boolean; title: string }
      detail: { messages: Array<{ content: string }> }
      switched: boolean
    }
    expect(resumeBody.switched).toBe(true)
    expect(resumeBody.chat.id).toBe(oldChat.id)
    expect(resumeBody.chat.archived).toBe(false)
    expect(resumeBody.detail.messages.map((m) => m.content)).toEqual(['之前的问题'])
  })

  test('paginates messages on GET /chats/:id and /chats/:id/messages, compacts large diffs, and gzips large responses', async () => {
    const createRes = await app.request('http://localhost/chats', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ systemUser: 'alice', agentId: 'agy', title: 'Big Chat' }),
    })
    const { chat } = (await createRes.json()) as { chat: { id: string } }
    const chatId = chat.id

    // Build a realistic 100KB full-file diff with only 1 changed line in the middle
    const prefix = Array.from({ length: 800 }, (_, i) => `const line_${i} = ${i};`).join('\n')
    const suffix = Array.from({ length: 800 }, (_, i) => `const tail_${i} = ${i};`).join('\n')
    const bigOld = `${prefix}\nconst target = 1;\n${suffix}`
    const bigNew = `${prefix}\nconst target = 2;\n${suffix}`
    const compactedDiff = compactDiffBlock({ path: '/src/big.ts', oldText: bigOld, newText: bigNew })
    expect(compactedDiff.oldText!.length).toBeLessThan(1000)
    expect(compactedDiff.newText.length).toBeLessThan(1000)
    expect(compactedDiff.oldText).toContain('const target = 1;')
    expect(compactedDiff.newText).toContain('const target = 2;')

    const compactedParts = compactChatParts([
      {
        type: 'tool',
        id: 't1',
        title: 'Edit big.ts',
        status: 'completed',
        output: 'x'.repeat(20_000),
        diffs: [{ path: '/src/big.ts', oldText: bigOld, newText: bigNew }],
      },
    ])
    const t1 = compactedParts[0] as Extract<(typeof compactedParts)[number], { type: 'tool' }>
    expect(t1.output!.length).toBeLessThan(6_200)
    expect(t1.diffs![0]!.newText.length).toBeLessThan(1000)

    for (let i = 1; i <= 5; i += 1) {
      service.store.appendMessage({
        chatId,
        role: i % 2 === 1 ? 'user' : 'assistant',
        content: `msg-${i} ${'a'.repeat(600)}`,
        parts: [{ type: 'text', id: `p-${i}`, text: `msg-${i} ${'a'.repeat(600)}` }],
      })
    }

    // Fetch latest 2 messages with gzip accepted
    const page1Res = await app.request(
      `http://localhost/chats/${chatId}?systemUser=alice&limit=2`,
      { headers: { 'accept-encoding': 'gzip' } }
    )
    expect(page1Res.status).toBe(200)
    expect(page1Res.headers.get('content-encoding')).toBe('gzip')
    const rawGz = new Uint8Array(await page1Res.arrayBuffer())
    const page1Body = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(rawGz))) as {
      chat: {
        hasMoreMessages: boolean
        totalMessages: number
        messages: Array<{ id: string; content: string }>
      }
    }
    expect(page1Body.chat.totalMessages).toBe(5)
    expect(page1Body.chat.hasMoreMessages).toBe(true)
    expect(page1Body.chat.messages.map((m) => m.content.slice(0, 5))).toEqual(['msg-4', 'msg-5'])

    // Fetch older page before msg-4
    const beforeId = page1Body.chat.messages[0]!.id
    const page2Res = await app.request(
      `http://localhost/chats/${chatId}/messages?systemUser=alice&before=${beforeId}&limit=2`
    )
    expect(page2Res.status).toBe(200)
    const page2Body = (await page2Res.json()) as {
      hasMore: boolean
      total: number
      messages: Array<{ id: string; content: string }>
    }
    expect(page2Body.total).toBe(5)
    expect(page2Body.hasMore).toBe(true)
    expect(page2Body.messages.map((m) => m.content.slice(0, 5))).toEqual(['msg-2', 'msg-3'])
  })

  test('supports mid-turn model switching via PATCH /chats/:id and exposes /acp/status', async () => {
    const createRes = await app.request('http://localhost/chats', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ systemUser: 'alice', agentId: 'agy', title: 'Model Switch Chat' }),
    })
    const { chat } = (await createRes.json()) as { chat: { id: string } }
    const chatId = chat.id

    service.store.updateChat(chatId, {
      configOptions: [
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'gemini-4-neon',
          options: [
            { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
            { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
          ],
        },
      ],
      touchUpdatedAt: false,
    })

    const liveTurn = new ActiveTurn(chatId)
    const events: ChatStreamEvent[] = []
    liveTurn.subscribe((ev) => events.push(ev))
    ;(service as unknown as { activeTurns: Map<string, ActiveTurn> }).activeTurns.set(
      chatId,
      liveTurn
    )

    // /acp/status reports 1 active turn
    const statusRes = await app.request('http://localhost/acp/status?systemUser=alice')
    expect(statusRes.status).toBe(200)
    const statusBody = (await statusRes.json()) as {
      activeTurns: number
      chats: Array<{ chatId: string }>
    }
    expect(statusBody.activeTurns).toBe(1)
    expect(statusBody.chats[0]?.chatId).toBe(chatId)

    // Mid-turn model switch updates stored configOptions immediately and emits config event
    const patchRes = await app.request(`http://localhost/chats/${chatId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        systemUser: 'alice',
        configOption: { id: 'model', value: 'gemini-4-carbon' },
      }),
    })
    expect(patchRes.status).toBe(200)
    const patchBody = (await patchRes.json()) as {
      chat: { configOptions: Array<{ id: string; currentValue: string }> }
    }
    expect(patchBody.chat.configOptions[0]?.currentValue).toBe('gemini-4-carbon')
    expect(events.some((e) => e.type === 'config')).toBe(true)
  })

  test('proxies HTTP CRUD, gzip, and auth checks through standalone ACP sidecar daemon over Unix socket', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-acp-sock-'))
    const socketPath = path.join(tmpDir, 'acp.sock')
    const daemonDb = new SQLiteDatabase(':memory:')
    const daemon = startAcpDaemon({
      socketPath,
      sqlite: daemonDb,
      specs: [{ id: 'agy', name: 'Antigravity', command: ['echo', 'acp'], idleMinutes: 10 }],
      defaultCwd: (u) => `/home/${u}`,
    })
    const proxyApp = createAcpProxyRoutes({
      socketPath,
      resolveSystemUser: (requested) => (requested === 'alice' ? 'alice' : null),
    })

    try {
      // Unauthorized user blocked at proxy layer before reaching daemon
      const denied = await proxyApp.request('http://localhost/chats?systemUser=mallory')
      expect(denied.status).toBe(403)

      // Create chat through proxy -> daemon
      const createRes = await proxyApp.request('http://localhost/chats', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ systemUser: 'alice', agentId: 'agy', title: 'Sidecar Chat' }),
      })
      expect(createRes.status).toBe(201)
      const created = (await createRes.json()) as { chat: { id: string; title: string } }
      expect(created.chat.title).toBe('Sidecar Chat')

      // Read back via proxy
      const listRes = await proxyApp.request('http://localhost/chats?systemUser=alice')
      expect(listRes.status).toBe(200)
      const listBody = (await listRes.json()) as { chats: Array<{ id: string; title: string }> }
      expect(listBody.chats.map((c) => c.title)).toEqual(['Sidecar Chat'])

      // Health endpoint on Unix socket reports activeTurns: 0 and backgroundTasks: 0
      const healthRes = await fetch('http://localhost/health', {
        unix: socketPath,
      } as RequestInit & { unix: string })
      expect(healthRes.status).toBe(200)
      expect(await healthRes.json()).toMatchObject({
        ok: true,
        activeTurns: 0,
        backgroundTasks: 0,
        draining: false,
        ownedChatIds: [],
        chats: [],
      })
    } finally {
      await daemon.stop()
      daemonDb.close()
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('does not duplicate text on ActiveTurn SSE replay, emits reconcile on idle stream, and falls back query systemUser when body systemUser is empty', async () => {
    // 1. ActiveTurn event replay must not duplicate streamed text/thought deltas
    const replayTurn = new ActiveTurn('chat-replay')
    replayTurn.applyUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Hello' },
    })
    replayTurn.applyUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: ' world!' },
    })
    const replayed: ChatStreamEvent[] = []
    replayTurn.subscribe((ev) => replayed.push(ev))
    const firstPartEv = replayed.find((e) => e.type === 'part')
    expect(firstPartEv).toEqual({
      type: 'part',
      part: { type: 'text', id: 'text-1', text: 'Hello world!' },
    })
    expect(replayed.filter((e) => e.type === 'text_delta')).toEqual([])

    // 2. Empty body.systemUser falls back to query systemUser instead of returning 403
    const createRes = await app.request('http://localhost/chats?systemUser=alice', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ systemUser: '', agentId: 'agy', title: 'Fallback User' }),
    })
    expect(createRes.status).toBe(201)
    const { chat } = (await createRes.json()) as { chat: { id: string } }

    // 3. Idle stream emits reconcile: true so client refreshes completed replies
    const streamRes = await app.request(
      `http://localhost/chats/${chat.id}/stream?systemUser=alice`
    )
    expect(streamRes.status).toBe(200)
    const sseText = await streamRes.text()
    expect(sseText).toContain('"type":"end"')
    expect(sseText).toContain('"reconcile":true')
  })

  test('tracks background shells, monitors, subagents, disables idle reaping by default, and serves /chats/:id/tasks', async () => {
    // 1. Default idleMinutes is 0 (idle reaping disabled by default)
    const prevIdle = process.env.AGENTBOARD_ACP_IDLE_MINUTES
    delete process.env.AGENTBOARD_ACP_IDLE_MINUTES
    try {
      const specs = getRegisteredAcpAgents()
      expect(specs.every((s) => s.idleMinutes === 0)).toBe(true)
    } finally {
      if (prevIdle !== undefined) process.env.AGENTBOARD_ACP_IDLE_MINUTES = prevIdle
    }

    // 2. SessionTaskTracker tracks native asyncTasks, subagents + child updates, and tool fallback
    const tracker = new SessionTaskTracker()
    const shell = tracker.applyAsyncTaskSpawned({
      asyncTaskId: 'bg-shell-1',
      name: 'Build',
      taskType: 'local_bash',
      description: 'python3 -m pcbagent.v3 --continue 214',
      outputFilePath: '/tmp/v3-214.output',
      canStop: true,
    })
    expect(shell).toMatchObject({ id: 'bg-shell-1', kind: 'shell', status: 'running' })

    const sub = tracker.applySubagentSpawned({
      subagentSessionId: 'sub-1',
      name: 'Codebase Researcher',
      task: 'Inspect layout engine',
      prompt: 'Check layout bugs',
    })
    expect(sub).toMatchObject({ id: 'sub-1', kind: 'subagent', status: 'running' })
    expect(
      tracker.applySubagentChildUpdate('sub-1', {
        sessionUpdate: 'tool_call',
        title: 'Read layout.ts',
      })
    ).toBe(true)
    expect(
      tracker.applySubagentChildUpdate('sub-1', {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Found root cause in line 42.' },
      })
    ).toBe(true)
    expect(tracker.getLogBuffer('sub-1')).toContain('Found root cause in line 42.')
    const liveTranscript = tracker.getSubagentTranscript('sub-1')
    expect(liveTranscript?.messages.map((m) => m.content)).toEqual(['Check layout bugs'])
    expect(liveTranscript?.activeParts.some((p) => p.type === 'tool' && p.title === 'Read layout.ts')).toBe(true)
    expect(tracker.activeCount).toBe(2)

    const fallbackMon = tracker.observeToolCall({
      toolCallId: 'tool-mon-1',
      rawInput: { description: 'Watch v3:214 progress' },
      rawOutput: 'Monitor started (task mon-99, expires in 30m)',
    })
    expect(fallbackMon).toMatchObject({ id: 'mon-99', kind: 'monitor', status: 'running' })
    expect(tracker.activeCount).toBe(3)

    tracker.applySubagentState({ subagentSessionId: 'sub-1', state: 'completed' })
    expect(tracker.activeCount).toBe(2)
    const finishedTranscript = tracker.getSubagentTranscript('sub-1')
    expect(finishedTranscript?.messages).toHaveLength(2)
    expect(finishedTranscript?.messages[1]?.content).toContain('Found root cause in line 42.')
    expect(finishedTranscript?.activeParts).toEqual([])

    // 3. HTTP /chats/:id/tasks returns empty list cleanly for a chat without active tasks
    const createRes = await app.request('http://localhost/chats', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ systemUser: 'alice', agentId: 'agy', title: 'Task Route Test' }),
    })
    const { chat } = (await createRes.json()) as { chat: { id: string } }
    const tasksRes = await app.request(`http://localhost/chats/${chat.id}/tasks?systemUser=alice`)
    expect(tasksRes.status).toBe(200)
    expect(await tasksRes.json()).toEqual({ tasks: [] })
  })
})

describe('buildPromptBlocks (image & file attachments)', () => {
  test('embeds base64 image block + resource_link + fallback text when agent supports images', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-acp-img-'))
    const imgPath = path.join(tmpDir, 'shot.png')
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    await fs.writeFile(imgPath, pngBytes)
    try {
      const blocks = await buildPromptBlocks(
        '',
        [{ id: imgPath, name: 'shot.png', path: imgPath, mime: 'image/png' }],
        { supportsImage: true, isLocal: true }
      )
      expect(blocks[0]).toEqual({
        type: 'text',
        text: `请查看以下上传的附件：\n- ${imgPath}`,
      })
      expect(blocks[1]).toEqual({
        type: 'image',
        mimeType: 'image/png',
        data: pngBytes.toString('base64'),
      })
      expect(blocks[2]).toEqual({
        type: 'resource_link',
        uri: `file://${imgPath}`,
        name: 'shot.png',
        mimeType: 'image/png',
      })
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('falls back to resource_link only when supportsImage is false or file is non-image', async () => {
    const blocks = await buildPromptBlocks(
      '请分析这份日志',
      [{ id: '/tmp/app.log', name: 'app.log', path: '/tmp/app.log', mime: 'text/plain' }],
      { supportsImage: false, isLocal: true }
    )
    expect(blocks).toEqual([
      { type: 'text', text: '请分析这份日志' },
      {
        type: 'resource_link',
        uri: 'file:///tmp/app.log',
        name: 'app.log',
        mimeType: 'text/plain',
      },
    ])
  })
})

const MOCK_STEERING_AGENT_SCRIPT = `
import fs from 'node:fs'

const mode = process.argv[2]
const logPath = process.argv[3]
const flagPath = process.argv[4]

function writeLine(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n')
}

function logRpc(entry) {
  fs.appendFileSync(logPath, JSON.stringify(entry) + '\\n')
}

let promptCount = 0
let firstPromptId = null
let secondPromptId = null
let permPromptId = null
let buffer = ''

function finishWhenFlagExists(onReady) {
  if (fs.existsSync(flagPath)) {
    onReady()
    return
  }
  const timer = setInterval(() => {
    if (fs.existsSync(flagPath)) {
      clearInterval(timer)
      onReady()
    }
  }, 10)
}

process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let idx = buffer.indexOf('\\n')
  while (idx >= 0) {
    const line = buffer.slice(0, idx).trim()
    buffer = buffer.slice(idx + 1)
    idx = buffer.indexOf('\\n')
    if (!line) continue
    const msg = JSON.parse(line)
    logRpc({
      method: msg.method ?? null,
      id: msg.id ?? null,
      params: msg.params ?? null,
      result: msg.result ?? null,
    })

    if (msg.method === 'initialize') {
      if (mode === 'protocol') {
        writeLine({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: {},
            _meta: { steering: { supported: true } },
          },
        })
      } else {
        writeLine({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: { _meta: { antigravity: {} } },
          },
        })
      }
      continue
    }

    if (msg.method === 'session/new') {
      writeLine({
        jsonrpc: '2.0',
        id: msg.id,
        result: { sessionId: 'mock-sess-1' },
      })
      continue
    }

    if (msg.method === 'session/prompt') {
      promptCount += 1
      const sessionId = msg.params.sessionId
      if (mode === 'protocol') {
        firstPromptId = msg.id
        writeLine({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'Step 1 settled.' },
            },
          },
        })
        writeLine({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'tool-1',
              title: 'Build project',
              kind: 'execute',
              status: 'in_progress',
            },
          },
        })
      } else if (mode === 'agy') {
        if (promptCount === 1) {
          firstPromptId = msg.id
          writeLine({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: 'Agy partial output.' },
              },
            },
          })
          writeLine({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId,
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'agy-tool-1',
                title: 'Run tests',
                kind: 'execute',
                status: 'in_progress',
              },
            },
          })
        } else {
          secondPromptId = msg.id
          writeLine({
            jsonrpc: '2.0',
            id: firstPromptId,
            result: { stopReason: 'end_turn' },
          })
          writeLine({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: 'Steered reply continues.' },
              },
            },
          })
          finishWhenFlagExists(() => {
            writeLine({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId,
                update: {
                  sessionUpdate: 'tool_call_update',
                  toolCallId: 'agy-tool-1',
                  status: 'completed',
                  content: [{ type: 'content', content: { type: 'text', text: 'Tests ok' } }],
                },
              },
            })
            writeLine({
              jsonrpc: '2.0',
              id: secondPromptId,
              result: { stopReason: 'end_turn' },
            })
          })
        }
      } else if (mode === 'agy-perm') {
        if (promptCount === 1) {
          permPromptId = msg.id
          writeLine({
            jsonrpc: '2.0',
            id: 'agent-perm-1',
            method: 'session/request_permission',
            params: {
              sessionId,
              toolCall: { title: 'Write config', rawInput: { path: 'a.txt' } },
              options: [
                { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
                { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
              ],
            },
          })
        } else {
          writeLine({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: 'Queued turn done.' },
              },
            },
          })
          writeLine({
            jsonrpc: '2.0',
            id: msg.id,
            result: { stopReason: 'end_turn' },
          })
        }
      }
      continue
    }

    if (msg.method === '_session/steering') {
      const sessionId = msg.params.sessionId
      writeLine({
        jsonrpc: '2.0',
        id: msg.id,
        result: { outcome: 'injected' },
      })
      finishWhenFlagExists(() => {
        writeLine({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'tool-1',
              status: 'completed',
              content: [{ type: 'content', content: { type: 'text', text: 'Build ok' } }],
            },
          },
        })
        writeLine({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'Lint also passed.' },
            },
          },
        })
        writeLine({
          jsonrpc: '2.0',
          id: firstPromptId,
          result: { stopReason: 'end_turn' },
        })
      })
      continue
    }

    if (msg.id === 'agent-perm-1' && msg.result) {
      const sessionId = 'mock-sess-1'
      writeLine({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Permission turn done.' },
          },
        },
      })
      writeLine({
        jsonrpc: '2.0',
        id: permPromptId,
        result: { stopReason: 'end_turn' },
      })
      continue
    }
  }
})
`

async function waitFor(predicate: () => boolean | Promise<boolean>, label: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function readRpcLog(logPath: string): Promise<
  Array<{
    method: string | null
    id: string | number | null
    params: Record<string, unknown> | null
    result: Record<string, unknown> | null
  }>
> {
  const raw = await fs.readFile(logPath, 'utf8')
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

describe('ACP mid-turn steering', () => {
  const localUser = os.userInfo().username

  async function setupHarness(agentId: string, mode: 'protocol' | 'agy' | 'agy-perm') {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), `ab-acp-steer-${mode}-`))
    const scriptPath = path.join(tmpDir, 'mock-agent.mjs')
    const logPath = path.join(tmpDir, 'rpc.jsonl')
    const flagPath = path.join(tmpDir, 'complete.flag')
    await fs.writeFile(scriptPath, MOCK_STEERING_AGENT_SCRIPT, 'utf8')
    await fs.writeFile(logPath, '', 'utf8')

    const db = new SQLiteDatabase(':memory:')
    const service = new AcpChatService(db, {
      specs: [
        {
          id: agentId,
          name: `Mock ${agentId}`,
          command: [process.execPath, scriptPath, mode, logPath, flagPath],
          idleMinutes: 0,
        },
      ],
    })
    const app = createAcpRoutes({
      chatService: service,
      resolveSystemUser: (requested) => (requested === localUser ? localUser : null),
      defaultCwd: () => tmpDir,
    })

    return {
      tmpDir,
      logPath,
      flagPath,
      db,
      service,
      app,
      cleanup: async () => {
        await service.shutdown()
        db.close()
        await fs.rm(tmpDir, { recursive: true, force: true })
      },
    }
  }

  test('protocol steering (_session/steering) injects mid-turn without session/cancel, carries in-progress tool_call, and clears proc.busy', async () => {
    const h = await setupHarness('claude', 'protocol')
    try {
      const createRes = await h.app.request('http://localhost/chats', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ systemUser: localUser, agentId: 'claude', title: 'Protocol Steer' }),
      })
      expect(createRes.status).toBe(201)
      const { chat } = (await createRes.json()) as { chat: { id: string } }
      const chatId = chat.id

      const send1 = await h.app.request(`http://localhost/chats/${chatId}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ systemUser: localUser, text: 'First message' }),
      })
      expect(send1.status).toBe(202)

      const activeTurnsMap = (h.service as unknown as { activeTurns: Map<string, ActiveTurn> }).activeTurns
      await waitFor(() => {
        const t = activeTurnsMap.get(chatId)
        if (!t) return false
        const hasText = t.parts.some((p) => p.type === 'text' && p.text.includes('Step 1 settled.'))
        const hasTool = t.parts.some(
          (p) => p.type === 'tool' && p.id === 'tool-1' && p.status === 'in_progress'
        )
        return hasText && hasTool
      }, 'initial turn text and in-progress tool')

      const send2 = await h.app.request(`http://localhost/chats/${chatId}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ systemUser: localUser, text: 'Steer: also run lint' }),
      })
      expect(send2.status).toBe(202)
      const steerBody = (await send2.json()) as {
        steered?: boolean
        queued?: boolean
        previousMessage?: ChatMessage
        userMessage?: ChatMessage
      }
      expect(steerBody.steered).toBe(true)
      expect(steerBody.queued).toBe(false)
      expect(steerBody.previousMessage?.role).toBe('assistant')
      expect(steerBody.previousMessage?.content).toBe('Step 1 settled.')
      expect(steerBody.previousMessage?.parts.some((p) => p.type === 'tool')).toBe(false)
      expect(steerBody.userMessage?.role).toBe('user')
      expect(steerBody.userMessage?.content).toBe('Steer: also run lint')

      // Carried in-progress tool should be present on the steered active turn
      const steeredTurn = activeTurnsMap.get(chatId)
      expect(steeredTurn).toBeDefined()
      expect(
        steeredTurn?.parts.some(
          (p) => p.type === 'tool' && p.id === 'tool-1' && p.status === 'in_progress'
        )
      ).toBe(true)

      // Allow mock agent to finish the single open session/prompt
      await fs.writeFile(h.flagPath, 'go', 'utf8')
      await waitFor(() => !h.service.hasActiveTurn(chatId), 'steered prompt completion')

      const storedChat = h.service.store.getChat(chatId)!
      expect(h.service.chatProcess(storedChat).busy).toBe(false)

      const msgs = h.service.store.listMessages(chatId)
      expect(msgs.map((m) => ({ role: m.role, content: m.content }))).toEqual([
        { role: 'user', content: 'First message' },
        { role: 'assistant', content: 'Step 1 settled.' },
        { role: 'user', content: 'Steer: also run lint' },
        { role: 'assistant', content: 'Lint also passed.' },
      ])
      const finalAssistant = msgs[3]!
      const completedTool = finalAssistant.parts.find(
        (p) => p.type === 'tool' && p.id === 'tool-1'
      )
      expect(completedTool).toMatchObject({
        type: 'tool',
        id: 'tool-1',
        status: 'completed',
        output: 'Build ok',
      })

      const rpcLog = await readRpcLog(h.logPath)
      const methods = rpcLog.map((r) => r.method).filter(Boolean)
      expect(methods).not.toContain('session/cancel')
      expect(methods).toContain('_session/steering')
      expect(methods.filter((m) => m === 'session/prompt')).toHaveLength(1)
      const steerCall = rpcLog.find((r) => r.method === '_session/steering')
      expect(steerCall?.params).toMatchObject({
        sessionId: 'mock-sess-1',
        _meta: { steering: { idleBehavior: 'promptRequired' } },
      })
    } finally {
      await h.cleanup()
    }
  })

  test('concurrent_prompt steering (agy) sends second session/prompt without session/cancel and preserves session.turn when first prompt resolves', async () => {
    const h = await setupHarness('agy', 'agy')
    try {
      const createRes = await h.app.request('http://localhost/chats', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ systemUser: localUser, agentId: 'agy', title: 'Agy Steer' }),
      })
      expect(createRes.status).toBe(201)
      const { chat } = (await createRes.json()) as { chat: { id: string } }
      const chatId = chat.id

      await h.app.request(`http://localhost/chats/${chatId}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ systemUser: localUser, text: 'First agy message' }),
      })

      const activeTurnsMap = (h.service as unknown as { activeTurns: Map<string, ActiveTurn> }).activeTurns
      await waitFor(() => {
        const t = activeTurnsMap.get(chatId)
        if (!t) return false
        return (
          t.parts.some((p) => p.type === 'text' && p.text.includes('Agy partial output.')) &&
          t.parts.some((p) => p.type === 'tool' && p.id === 'agy-tool-1' && p.status === 'in_progress')
        )
      }, 'agy initial parts')

      const send2 = await h.app.request(`http://localhost/chats/${chatId}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ systemUser: localUser, text: 'Second agy steer' }),
      })
      expect(send2.status).toBe(202)
      const steerBody = (await send2.json()) as {
        steered?: boolean
        previousMessage?: ChatMessage
        userMessage?: ChatMessage
      }
      expect(steerBody.steered).toBe(true)
      expect(steerBody.previousMessage?.content).toBe('Agy partial output.')
      expect(steerBody.userMessage?.content).toBe('Second agy steer')

      // Wait until the first session/prompt has resolved AND the second prompt's update arrived on session.turn
      await waitFor(() => {
        const t = activeTurnsMap.get(chatId)
        return Boolean(
          t && t.parts.some((p) => p.type === 'text' && p.text.includes('Steered reply continues.'))
        )
      }, 'steered reply text after first prompt resolved')

      const storedChat = h.service.store.getChat(chatId)!
      const proc = h.service.chatProcess(storedChat)
      expect(proc.busy).toBe(true)
      expect(proc.getSession('mock-sess-1')?.turn).toBe(activeTurnsMap.get(chatId))
      // First prompt resolving must not have appended a duplicate assistant message
      expect(h.service.store.listMessages(chatId)).toHaveLength(3)

      await fs.writeFile(h.flagPath, 'go', 'utf8')
      await waitFor(() => !h.service.hasActiveTurn(chatId), 'agy second prompt completion')
      expect(proc.busy).toBe(false)

      const msgs = h.service.store.listMessages(chatId)
      expect(msgs.map((m) => ({ role: m.role, content: m.content }))).toEqual([
        { role: 'user', content: 'First agy message' },
        { role: 'assistant', content: 'Agy partial output.' },
        { role: 'user', content: 'Second agy steer' },
        { role: 'assistant', content: 'Steered reply continues.' },
      ])
      const completedTool = msgs[3]!.parts.find((p) => p.type === 'tool' && p.id === 'agy-tool-1')
      expect(completedTool).toMatchObject({
        type: 'tool',
        id: 'agy-tool-1',
        status: 'completed',
        output: 'Tests ok',
      })

      const rpcLog = await readRpcLog(h.logPath)
      const methods = rpcLog.map((r) => r.method).filter(Boolean)
      expect(methods).not.toContain('session/cancel')
      expect(methods.filter((m) => m === 'session/prompt')).toHaveLength(2)
    } finally {
      await h.cleanup()
    }
  })

  test('concurrent_prompt (agy) queues instead of steering or cancelling while waitingPermission is true', async () => {
    const h = await setupHarness('agy', 'agy-perm')
    try {
      const createRes = await h.app.request('http://localhost/chats', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ systemUser: localUser, agentId: 'agy', title: 'Agy Perm Queue' }),
      })
      const { chat } = (await createRes.json()) as { chat: { id: string } }
      const chatId = chat.id

      await h.app.request(`http://localhost/chats/${chatId}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ systemUser: localUser, text: 'Needs permission' }),
      })

      const activeTurnsMap = (h.service as unknown as { activeTurns: Map<string, ActiveTurn> }).activeTurns
      let requestId = ''
      await waitFor(() => {
        const t = activeTurnsMap.get(chatId)
        if (!t || !t.waitingPermission) return false
        const permPart = t.parts.find((p) => p.type === 'permission' && p.status === 'pending')
        if (permPart && permPart.type === 'permission') {
          requestId = permPart.requestId
          return true
        }
        return false
      }, 'pending permission prompt')

      const sendWhileWaiting = await h.app.request(`http://localhost/chats/${chatId}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ systemUser: localUser, text: 'Follow-up while waiting' }),
      })
      expect(sendWhileWaiting.status).toBe(202)
      const waitBody = (await sendWhileWaiting.json()) as {
        queued?: boolean
        queuedMessages: Array<{ text: string }>
      }
      expect(waitBody.queued).toBe(true)
      expect(waitBody.queuedMessages.map((m) => m.text)).toEqual(['Follow-up while waiting'])

      const midLog = await readRpcLog(h.logPath)
      expect(midLog.map((r) => r.method)).not.toContain('session/cancel')
      expect(midLog.filter((r) => r.method === 'session/prompt')).toHaveLength(1)

      const permRes = await h.app.request(`http://localhost/chats/${chatId}/permission`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ systemUser: localUser, requestId, optionId: 'allow' }),
      })
      expect(permRes.status).toBe(200)

      await waitFor(() => !h.service.hasActiveTurn(chatId), 'permission and queued turn completion')
      const storedChat = h.service.store.getChat(chatId)!
      expect(h.service.chatProcess(storedChat).busy).toBe(false)

      const msgs = h.service.store.listMessages(chatId)
      expect(msgs.map((m) => ({ role: m.role, content: m.content }))).toEqual([
        { role: 'user', content: 'Needs permission' },
        { role: 'assistant', content: 'Permission turn done.' },
        { role: 'user', content: 'Follow-up while waiting' },
        { role: 'assistant', content: 'Queued turn done.' },
      ])

      const rpcLog = await readRpcLog(h.logPath)
      expect(rpcLog.map((r) => r.method)).not.toContain('session/cancel')
    } finally {
      await h.cleanup()
    }
  })

  test('promoting a queued message steers non-destructively when the session is live and never cancels', async () => {
    const h = await setupHarness('claude', 'protocol')
    try {
      const createRes = await h.app.request('http://localhost/chats', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ systemUser: localUser, agentId: 'claude', title: 'Promote Steer' }),
      })
      const { chat } = (await createRes.json()) as { chat: { id: string } }
      const chatId = chat.id

      await h.app.request(`http://localhost/chats/${chatId}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ systemUser: localUser, text: 'Initial task' }),
      })

      const activeTurnsMap = (h.service as unknown as { activeTurns: Map<string, ActiveTurn> }).activeTurns
      await waitFor(() => {
        const t = activeTurnsMap.get(chatId)
        return Boolean(t && t.parts.some((p) => p.type === 'tool' && p.id === 'tool-1'))
      }, 'initial turn tool call')

      // Explicitly queue a follow-up message
      const queueRes = await h.app.request(`http://localhost/chats/${chatId}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ systemUser: localUser, text: 'Queued steer task', mode: 'queue' }),
      })
      expect(queueRes.status).toBe(202)
      const queueBody = (await queueRes.json()) as {
        queued: boolean
        queuedMessage: { id: string; text: string }
      }
      expect(queueBody.queued).toBe(true)

      const originalTurn = activeTurnsMap.get(chatId)!
      const promoteRes = await h.app.request(
        `http://localhost/chats/${chatId}/queue/${queueBody.queuedMessage.id}/interrupt?systemUser=${encodeURIComponent(localUser)}`,
        { method: 'POST' }
      )
      expect(promoteRes.status).toBe(202)
      const promoteBody = (await promoteRes.json()) as {
        started: boolean
        steered?: boolean
        previousMessage?: ChatMessage
        userMessage?: ChatMessage
        queuedMessages: Array<{ id: string }>
      }
      expect(promoteBody.started).toBe(true)
      expect(promoteBody.steered).toBe(true)
      expect(promoteBody.previousMessage?.content).toBe('Step 1 settled.')
      expect(promoteBody.userMessage?.content).toBe('Queued steer task')
      expect(promoteBody.queuedMessages).toEqual([])
      expect(originalTurn.cancelled).toBe(false)

      await fs.writeFile(h.flagPath, 'go', 'utf8')
      await waitFor(() => !h.service.hasActiveTurn(chatId), 'promoted steer completion')

      const storedChat = h.service.store.getChat(chatId)!
      expect(h.service.chatProcess(storedChat).busy).toBe(false)

      const msgs = h.service.store.listMessages(chatId)
      expect(msgs.map((m) => m.content)).toEqual([
        'Initial task',
        'Step 1 settled.',
        'Queued steer task',
        'Lint also passed.',
      ])

      const rpcLog = await readRpcLog(h.logPath)
      const methods = rpcLog.map((r) => r.method).filter(Boolean)
      expect(methods).not.toContain('session/cancel')
      expect(methods).toContain('_session/steering')
    } finally {
      await h.cleanup()
    }
  })
})

const MOCK_TITLE_AGENT_SCRIPT = `
let buffer = ''
process.stdin.setEncoding('utf8')
function writeLine(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n')
}
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let idx = buffer.indexOf('\\n')
  while (idx >= 0) {
    const line = buffer.slice(0, idx).trim()
    buffer = buffer.slice(idx + 1)
    idx = buffer.indexOf('\\n')
    if (!line) continue
    const msg = JSON.parse(line)
    if (msg.method === 'initialize') {
      writeLine({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } })
    } else if (msg.method === 'session/new') {
      writeLine({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'title-sess-1' } })
    } else if (msg.method === 'session/prompt') {
      const sessionId = msg.params.sessionId
      const text = msg.params.prompt?.[0]?.text ?? ''
      const nextTitle = text.includes('second') ? 'Second Agent Title' : 'AI Summarized Title'
      writeLine({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: { sessionUpdate: 'session_info_update', title: nextTitle },
        },
      })
      writeLine({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } },
        },
      })
      writeLine({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
    }
  }
})
`

describe('ACP session_info_update title syncing', () => {
  const localUser = os.userInfo().username

  test('applies session_info_update titles live and preserves manually renamed titles', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-acp-title-'))
    const scriptPath = path.join(tmpDir, 'title-agent.mjs')
    await fs.writeFile(scriptPath, MOCK_TITLE_AGENT_SCRIPT, 'utf8')

    const db = new SQLiteDatabase(':memory:')
    const notifications: Array<{ kind: string; title: string }> = []
    const service = new AcpChatService(db, {
      specs: [
        {
          id: 'agy',
          name: 'Mock AGY',
          command: [process.execPath, scriptPath],
          idleMinutes: 0,
        },
      ],
      onNotify: (n) => notifications.push({ kind: n.kind, title: n.title }),
    })
    const app = createAcpRoutes({
      chatService: service,
      resolveSystemUser: (requested) => (requested === localUser ? localUser : null),
      defaultCwd: () => tmpDir,
    })

    try {
      const createRes = await app.request('http://localhost/chats', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ systemUser: localUser, agentId: 'agy' }),
      })
      const { chat } = (await createRes.json()) as { chat: { id: string; title: string } }
      expect(chat.title).toBe('新聊天')

      const send1 = await app.request(`http://localhost/chats/${chat.id}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          systemUser: localUser,
          text: 'Please analyze the full PCB routing stackup and summarize it',
        }),
      })
      expect(send1.status).toBe(202)

      const streamedEvents: ChatStreamEvent[] = []
      const unsub = service.subscribeStream(chat.id, localUser, (ev) => streamedEvents.push(ev))

      await waitFor(() => !service.hasActiveTurn(chat.id), 'first turn completion')
      unsub?.()

      // Agent title replaced the first-message placeholder in DB, SSE stream, and notification
      expect(service.store.getChat(chat.id)?.title).toBe('AI Summarized Title')
      expect(service.store.getChat(chat.id)?.titleLocked).toBe(false)
      expect(
        streamedEvents.some((ev) => ev.type === 'title' && ev.title === 'AI Summarized Title')
      ).toBe(true)
      expect(notifications.some((n) => n.kind === 'completion' && n.title === 'AI Summarized Title')).toBe(
        true
      )

      // Manual rename locks the title so future session_info_update cannot overwrite it
      const renameRes = await app.request(`http://localhost/chats/${chat.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ systemUser: localUser, title: '我的自定义会话名' }),
      })
      expect(renameRes.status).toBe(200)
      expect(service.store.getChat(chat.id)?.titleLocked).toBe(true)

      const send2 = await app.request(`http://localhost/chats/${chat.id}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ systemUser: localUser, text: 'second turn request' }),
      })
      expect(send2.status).toBe(202)
      await waitFor(() => !service.hasActiveTurn(chat.id), 'second turn completion')

      expect(service.store.getChat(chat.id)?.title).toBe('我的自定义会话名')
    } finally {
      await service.shutdown()
      db.close()
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
