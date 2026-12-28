// Contract v1 unit 4: a chat first paints only its newest messages, then the rest.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { AcpChatSummary } from '@shared/acp'
import type { ChatMessage } from '@shared/acp'
import { firstPaintStart } from '../lib/chatFirstPaint'
import ChatPane from '../components/chat/ChatPane'
import { useChatStore } from '../stores/chatStore'

const globalAny = globalThis as typeof globalThis & {
  window?: Window & typeof globalThis
  document?: Document
}
const originalWindow = globalAny.window
const originalDocument = globalAny.document
const originalSetTimeout = globalThis.setTimeout
const realFetch = globalThis.fetch
const flushUpdates = () => new Promise((resolve) => originalSetTimeout(resolve, 60))

function instanceText(node: TestRenderer.ReactTestInstance): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : instanceText(child)))
    .join('')
}

beforeAll(() => {
  globalAny.window = {
    innerWidth: 1024,
    innerHeight: 768,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
  } as unknown as Window & typeof globalThis
  globalAny.document = {
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Document
})

afterAll(async () => {
  await new Promise((resolve) => originalSetTimeout(resolve, 64))
  globalAny.window = originalWindow
  globalAny.document = originalDocument
})

let storeSnapshot: ReturnType<typeof useChatStore.getState>
let sent: Array<{ chatId: string; text: string }> = []
let renderer: TestRenderer.ReactTestRenderer | undefined

let fetchCalls: Array<{ url: string; method: string; body?: string }> = []
let routes: Record<string, unknown> = {}

beforeEach(() => {
  sent = []
  fetchCalls = []
  routes = {}
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    fetchCalls.push({ url, method: init?.method ?? 'GET', body: init?.body as string | undefined })
    const key = Object.keys(routes).find((k) => url.includes(k))
    return new Response(JSON.stringify(key ? routes[key] : {}), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
  storeSnapshot = useChatStore.getState()
})

afterEach(() => {
  globalThis.fetch = realFetch
  act(() => {
    renderer?.unmount()
  })
  renderer = undefined
  // Restore the whole store so replaced actions/state don't leak into later test files.
  useChatStore.setState(storeSnapshot, true)
})

function makeChat(overrides: Partial<AcpChatSummary>): AcpChatSummary {
  return {
    id: 'chat-lc',
    systemUser: 'zyh',
    slot: null,
    agentId: 'claude',
    acpSessionId: 'acp-sess-42',
    cwd: '/work/demo',
    title: 't',
    pinned: false,
    archived: false,
    modeId: null,
    configOptions: [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'opus-x',
        options: [{ value: 'opus-x', name: 'Opus Test Model' }],
      },
    ],
    modes: null,
    commands: [{ name: 'compact', description: 'compact' }],
    liveStatus: 'idle',
    lastMessagePreview: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  }
}

async function mount(chat: AcpChatSummary) {
  useChatStore.setState({
    agents: [
      { id: 'claude', name: 'Claude Test Agent', available: true, running: true },
    ] as never,
    chats: [chat],
    detailsById: { [chat.id]: { ...chat, messages: [], activeTurn: null } },
    loadChatDetail: async () => ({ ...chat, messages: [], activeTurn: null }),
    sendMessage: (async (chatId: string, input: { text: string }) => {
      sent.push({ chatId, text: input.text })
    }) as never,
  })
  await act(async () => {
    renderer = TestRenderer.create(<ChatPane chatId={chat.id} systemUser="zyh" />)
    await Promise.resolve()
  })
  return renderer!
}


function msg(i: number, chatId: string, len = 1): ChatMessage {
  return {
    id: `${chatId}-m${i}`,
    chatId,
    role: i % 2 ? 'assistant' : 'user',
    content: 'x'.repeat(len),
    parts: [],
    createdAt: new Date(2026, 0, 1, 0, 0, i).toISOString(),
  }
}
const many = (chatId: string, n: number, len = 1) =>
  Array.from({ length: n }, (_, i) => msg(i, chatId, len))

function setChats(...chats: Array<[AcpChatSummary, ChatMessage[]]>) {
  const detailsById: Record<string, unknown> = {}
  for (const [c, messages] of chats) detailsById[c.id] = { ...c, messages, activeTurn: null }
  useChatStore.setState({
    agents: [{ id: 'claude', name: 'Claude Test Agent', available: true, running: true }] as never,
    chats: chats.map(([c]) => c),
    detailsById: detailsById as never,
    loadChatDetail: (async (id: string) => detailsById[id]) as never,
  })
}

const ids = (r: TestRenderer.ReactTestRenderer) =>
  r.root
    .findAll((n) => typeof n.type === 'string' && n.props['data-chat-message-id'] !== undefined)
    .map((n) => String(n.props['data-chat-message-id']))

function createSync(chatId: string) {
  act(() => {
    renderer = TestRenderer.create(<ChatPane chatId={chatId} systemUser="zyh" />)
  })
  return renderer!
}
const settle = () =>
  act(async () => {
    await new Promise((resolve) => originalSetTimeout(resolve, 500))
  })

describe('firstPaintStart', () => {
  test('mounts everything when fewer than 3 messages, and stops at 12 messages', () => {
    expect(firstPaintStart(many('c', 0))).toBe(0)
    expect(firstPaintStart(many('c', 2))).toBe(0)
    expect(firstPaintStart(many('c', 12))).toBe(0)
    expect(firstPaintStart(many('c', 20))).toBe(8)
  })

  test('stops at weight 6000 but always takes at least 3', () => {
    // 5000 each: 5000 < 6000 so a second is taken (10000), then stop; floor of 3 applies.
    expect(firstPaintStart(many('c', 5, 5000))).toBe(2)
    // 2000 each: 3 messages reach 6000 exactly.
    expect(firstPaintStart(many('c', 10, 2000))).toBe(7)
    // 100000 each: still 3.
    expect(firstPaintStart(many('c', 10, 100000))).toBe(7)
  })
})

describe('ChatPane first paint', () => {
  test('first commit mounts only the tail, then every message', async () => {
    const chat = makeChat({ id: 'ca' })
    const messages = many('ca', 30)
    setChats([chat, messages])
    const start = firstPaintStart(messages)
    expect(start).toBeGreaterThan(0)
    const r = createSync('ca')
    expect(ids(r)).toEqual(messages.slice(start).map((m) => m.id))
    await settle()
    expect(ids(r)).toEqual(messages.map((m) => m.id))
  })

  test('a reused pane switching chats paints the new chat tail first; later appends mount all at once', async () => {
    const a = makeChat({ id: 'ca' })
    const b = makeChat({ id: 'cb' })
    const ma = many('ca', 30)
    const mb = many('cb', 30)
    setChats([a, ma], [b, mb])
    const r = createSync('ca')
    await settle()
    expect(ids(r)).toHaveLength(30)
    act(() => {
      r.update(<ChatPane chatId="cb" systemUser="zyh" />)
    })
    expect(ids(r)).toEqual(mb.slice(firstPaintStart(mb)).map((m) => m.id))
    await settle()
    expect(ids(r)).toEqual(mb.map((m) => m.id))
    // A new reply in the same chat: everything stays mounted, nothing is trimmed.
    const next = [...mb, msg(30, 'cb')]
    act(() => {
      useChatStore.setState({
        detailsById: { ...useChatStore.getState().detailsById, cb: { ...b, messages: next, activeTurn: null } } as never,
      })
    })
    expect(ids(r)).toEqual(next.map((m) => m.id))
  })
})
