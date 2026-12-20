import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Database as SQLiteDatabase } from 'bun:sqlite'
import type { Hono } from 'hono'
import {
  alignReplayedUserMessages,
  applyUsageUpdate,
  emptySessionUsage,
  parseTerminalAuthMethods,
  type SessionUsageTracker,
} from '../acp/cliSupport'
import { AcpChatStore } from '../acp/store'
import { AcpChatService } from '../acp/service'
import { AcpAgentError } from '../acp/process'
import { createAcpRoutes } from '../acp/routes'

function userMsg(store: AcpChatStore, chatId: string, content: string, role: 'user' | 'assistant' = 'user') {
  return store.appendMessage({ chatId, role, content, parts: [] })
}

describe('cliSupport usage accumulation', () => {
  test('cumulative cost adds deltas; a smaller amount means a replaced process and adds in full', () => {
    const t: SessionUsageTracker = { usage: emptySessionUsage(), lastCostAmount: null }
    const cost = (amount: number) => applyUsageUpdate(t, { cost: { amount, currency: 'USD' } })
    cost(1)
    expect(t.usage.costAmount).toBeCloseTo(1)
    cost(3)
    expect(t.usage.costAmount).toBeCloseTo(3)
    cost(0.5) // process replaced: whole 0.5 is new
    expect(t.usage.costAmount).toBeCloseTo(3.5)
    cost(2) // cumulative again: +1.5
    expect(t.usage.costAmount).toBeCloseTo(5)
    expect(t.usage.costCurrency).toBe('USD')
  })
})

describe('terminal-auth methods', () => {
  test('parses command/args from _meta terminal-auth', () => {
    const methods = parseTerminalAuthMethods(
      [
        {
          id: 'claude-login',
          name: 'Claude login',
          description: 'sign in',
          _meta: { 'terminal-auth': { command: '/usr/bin/claude', args: ['auth', 'login', 'a b'], label: 'x' } },
        },
        { id: 'no-meta', name: 'No terminal' },
      ],
      []
    )
    expect(methods).toHaveLength(1)
    expect(methods[0]).toMatchObject({
      id: 'claude-login',
      name: 'Claude login',
      command: '/usr/bin/claude',
      args: ['auth', 'login', 'a b'],
    })
    expect(methods[0]!.shellCommand).toContain('/usr/bin/claude auth login')
    expect(methods[0]!.shellCommand).toContain("'a b'")
  })
})

describe('replay/store alignment', () => {
  test('aligns by text from the end; unmatched replay entries are excluded', () => {
    const replayed = [{ text: 'first' }, { text: 'only in adapter' }, { text: 'second' }, { text: 'third' }]
    const stored = [{ content: 'first' }, { content: 'second' }, { content: 'third' }]
    const map = alignReplayedUserMessages(replayed, stored)
    expect(map.get(3)).toBe(2)
    expect(map.get(2)).toBe(1)
    expect(map.has(1)).toBe(false)
    expect(map.get(0)).toBe(0)
  })
})

describe('store.deleteMessagesFrom', () => {
  test('removes the message and later ones only', () => {
    const db = new SQLiteDatabase(':memory:')
    const store = new AcpChatStore(db)
    const chat = store.createChat({ systemUser: 'alice', agentId: 'claude', cwd: '/w' })
    const other = store.createChat({ systemUser: 'alice', agentId: 'claude', cwd: '/w' })
    const a = userMsg(store, chat.id, 'a')
    const b = userMsg(store, chat.id, 'b')
    const c = userMsg(store, chat.id, 'c', 'assistant')
    const o = userMsg(store, other.id, 'o')
    const removed = store.deleteMessagesFrom(chat.id, b.id)
    expect(removed).toEqual([b.id, c.id])
    expect(store.listMessages(chat.id).map((m) => m.id)).toEqual([a.id])
    expect(store.listMessages(other.id).map((m) => m.id)).toEqual([o.id])
    expect(store.deleteMessagesFrom(chat.id, 'nope')).toEqual([])
    db.close()
  })
})

describe('cli routes', () => {
  let db: SQLiteDatabase
  let service: AcpChatService
  let app: Hono
  let chatId: string
  let active = false
  let rewindAnswer: Record<string, unknown> = { rewound: true }
  let failMethods = new Set<string>()
  const requests: string[] = []

  const fakeProc = {
    agentCapabilities: {
      auth: { status: {}, logout: {} },
      quota: {},
      sessionCapabilities: { status: {} },
    },
    spec: { name: 'Claude' },
    running: true,
    async ensureStarted() {},
    async requestAgent(method: string) {
      requests.push(method)
      if (failMethods.has(method)) throw new AcpAgentError(`${method} boom`)
      if (method === 'auth/status') return { state: 'authenticated', accounts: [{ label: 'me' }] }
      if (method === 'quota/status') return { pools: [] }
      if (method === 'session/status') return { status: 'open' }
      if (method === '_session/rewind') return rewindAnswer
      return {}
    },
    async collectRewindCursors() {
      return [
        { text: 'm1', rewindable: false },
        { text: 'ghost', cursorId: 'before:x', rewindable: true },
        { text: 'm2', cursorId: 'before:m2', rewindable: true },
      ]
    },
  }

  beforeEach(() => {
    active = false
    rewindAnswer = { rewound: true }
    failMethods = new Set()
    requests.length = 0
    db = new SQLiteDatabase(':memory:')
    service = new AcpChatService(db, {
      specs: [{ id: 'claude', name: 'Claude', command: ['echo', 'acp'], idleMinutes: 10 }],
    })
    const s = service as unknown as Record<string, unknown>
    s.chatProcess = () => fakeProc
    s.openChatSession = async () => ({ proc: fakeProc, sessionId: 'sess', contextLost: false })
    s.hasActiveTurn = () => active
    chatId = service.store.createChat({
      systemUser: 'alice',
      agentId: 'claude',
      cwd: '/w',
      acpSessionId: 'sess',
    }).id
    app = createAcpRoutes({
      chatService: service,
      resolveSystemUser: (r) => (r === 'alice' ? r : null),
      defaultCwd: () => '/w',
    })
  })

  afterEach(async () => {
    await service.shutdown()
    db.close()
  })

  const get = (path: string) => app.request(`http://localhost/chats/${chatId}/cli/${path}?systemUser=alice`)
  const post = (path: string, body: unknown) =>
    app.request(`http://localhost/chats/${chatId}/cli/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ systemUser: 'alice', ...(body as object) }),
    })

  test('status returns partial data plus *Error when one adapter request fails', async () => {
    failMethods.add('quota/status')
    const res = await get('status')
    expect(res.status).toBe(200)
    const body = (await res.json()) as Record<string, unknown>
    expect(body.supported).toBe(true)
    expect((body.auth as { state: string }).state).toBe('authenticated')
    expect(body.sessionStatus).toBe('open')
    expect(body.quota).toBeNull()
    expect(String(body.quotaError)).toContain('boom')
    expect(body.authError).toBeUndefined()
  })

  test('unknown chat is 404', async () => {
    const res = await app.request('http://localhost/chats/missing/cli/status?systemUser=alice')
    expect(res.status).toBe(404)
  })

  test('rewind: 400 without cursorId, 409 while a turn runs', async () => {
    expect((await post('rewind', {})).status).toBe(400)
    active = true
    const res = await post('rewind', { cursorId: 'before:m2' })
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: string }).error).toBeTruthy()
    expect(requests).not.toContain('_session/rewind')
  })

  test('rewind: rewound:false leaves messages unchanged; rewound:true cuts from the message', async () => {
    const store = service.store
    userMsg(store, chatId, 'm1')
    userMsg(store, chatId, 'reply', 'assistant')
    const m2 = userMsg(store, chatId, 'm2')
    userMsg(store, chatId, 'reply2', 'assistant')

    const points = (await (await get('rewind-points')).json()) as {
      points: Array<{ cursorId: string; messageId: string; text: string }>
    }
    expect(points.points.map((p) => p.cursorId)).toEqual(['before:m2'])
    expect(points.points[0]!.messageId).toBe(m2.id)

    rewindAnswer = { rewound: false, reason: 'busy' }
    const refused = (await (await post('rewind', { cursorId: 'before:m2' })).json()) as {
      rewound: boolean
      reason?: string
      removedMessageIds: string[]
    }
    expect(refused).toMatchObject({ rewound: false, reason: 'busy', removedMessageIds: [] })
    expect(store.listMessages(chatId)).toHaveLength(4)

    rewindAnswer = { rewound: true }
    const ok = (await (await post('rewind', { cursorId: 'before:m2' })).json()) as {
      rewound: boolean
      removedMessageIds: string[]
    }
    expect(ok.rewound).toBe(true)
    expect(ok.removedMessageIds).toHaveLength(2)
    expect(store.listMessages(chatId).map((m) => m.content)).toEqual(['m1', 'reply'])
  })
})
