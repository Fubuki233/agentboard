import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { AcpChatSummary } from '@shared/acp'
import type { ChatSessionUsage, ChatCliStatus } from '@shared/acp'
import { formatCliStatusLines, formatCliUsage } from '../components/chat/chatCliFormat'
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

async function type(r: TestRenderer.ReactTestRenderer, value: string) {
  const textarea = r.root.findByProps({ 'data-testid': 'chat-composer-input' })
  await act(async () => {
    textarea.props.onChange({ target: { value } })
  })
  await act(async () => {
    r.root.findByProps({ 'data-testid': 'chat-composer-input' }).props.onKeyDown({
      key: 'Enter',
      shiftKey: false,
      nativeEvent: { isComposing: false },
      preventDefault: () => {},
    })
    await flushUpdates()
  })
}

const notice = (r: TestRenderer.ReactTestRenderer) =>
  r.root.findAllByProps({ 'data-testid': 'chat-cli-notice' })
const draft = (r: TestRenderer.ReactTestRenderer) =>
  r.root.findByProps({ 'data-testid': 'chat-composer-input' }).props.value

const cliCalls = () => fetchCalls.filter((c) => c.url.includes('/cli/'))
const find = (r: TestRenderer.ReactTestRenderer, id: string) => r.root.findAllByProps({ 'data-testid': id })

describe('ChatPane Claude CLI commands', () => {
  test('/logout shows a confirm dialog and only calls the API after confirming', async () => {
    routes['/cli/logout'] = { auth: { state: 'unauthenticated', accounts: [] } }
    const r = await mount(makeChat({}))
    await type(r, '/logout')
    expect(find(r, 'chat-logout-confirm').length).toBeGreaterThan(0)
    expect(cliCalls().filter((c) => c.url.includes('/cli/logout'))).toHaveLength(0)
    expect(sent).toHaveLength(0)
    await act(async () => {
      find(r, 'chat-logout-confirm-button')[0]!.props.onClick()
      await flushUpdates()
    })
    const calls = cliCalls().filter((c) => c.url.includes('/cli/logout'))
    expect(calls).toHaveLength(1)
    expect(calls[0]!.method).toBe('POST')
    expect(find(r, 'chat-logout-confirm')).toHaveLength(0)
  })

  test('/rewind lists points from the API and picking one calls rewind with its cursorId', async () => {
    const t = new Date().toISOString()
    routes['/cli/rewind-points'] = {
      points: [
        { cursorId: 'before:a', messageId: 'ma', text: 'older question', createdAt: t },
        { cursorId: 'before:b', messageId: 'mb', text: 'newer question', createdAt: t },
      ],
    }
    routes['/cli/rewind'] = { rewound: true, removedMessageIds: ['mb'] }
    const r = await mount(makeChat({}))
    await type(r, '/rewind')
    expect(find(r, 'chat-rewind-modal').length).toBeGreaterThan(0)
    expect(find(r, 'chat-rewind-point-ma').length).toBeGreaterThan(0)
    expect(find(r, 'chat-rewind-point-mb').length).toBeGreaterThan(0)
    expect(find(r, 'chat-rewind-empty')).toHaveLength(0)
    expect(cliCalls().some((c) => c.url.includes('/cli/rewind') && c.method === 'POST')).toBe(false)
    await act(async () => {
      find(r, 'chat-rewind-point-ma')[0]!.props.onClick()
      await flushUpdates()
    })
    const post = cliCalls().find((c) => c.url.endsWith('/cli/rewind') || c.url.includes('/cli/rewind?'))
    const posts = cliCalls().filter((c) => c.method === 'POST' && c.url.includes('/cli/rewind'))
    expect(posts).toHaveLength(1)
    expect(JSON.parse(posts[0]!.body!)).toMatchObject({ cursorId: 'before:a' })
    expect(post).toBeDefined()
  })

  test('/rewind with no points shows the empty state', async () => {
    routes['/cli/rewind-points'] = { points: [] }
    const r = await mount(makeChat({}))
    await type(r, '/rewind')
    expect(find(r, 'chat-rewind-empty').length).toBeGreaterThan(0)
  })

  test('/rewind is refused while the chat is running', async () => {
    const r = await mount(makeChat({ liveStatus: 'running' }))
    await type(r, '/rewind')
    expect(find(r, 'chat-rewind-modal')).toHaveLength(0)
    expect(cliCalls()).toHaveLength(0)
    expect(sent).toHaveLength(0)
  })

  test('/cost is answered locally for claude chats', async () => {
    const usage: ChatSessionUsage = {
      costAmount: 1.5,
      costCurrency: 'USD',
      contextUsed: 10,
      contextSize: 100,
      tokens: { inputTokens: 1, outputTokens: 2, cachedReadTokens: 3, cachedWriteTokens: 4, totalTokens: 10 },
      turns: 1,
      updatedAt: new Date().toISOString(),
    }
    routes['/cli/usage'] = { usage }
    const r = await mount(makeChat({}))
    await type(r, '/cost')
    expect(sent).toHaveLength(0)
    expect(cliCalls().some((c) => c.url.includes('/cli/usage'))).toBe(true)
    expect(instanceText(notice(r)[0]!)).toContain('$1.50')
  })

  test('/cost is not handled locally for a non-claude chat', async () => {
    const r = await mount(makeChat({ agentId: 'agy' }))
    await type(r, '/cost')
    expect(cliCalls()).toHaveLength(0)
    expect(find(r, 'chat-logout-confirm')).toHaveLength(0)
  })
})

describe('chatCliFormat', () => {
  test('status with quota windows has percentages and no separator dots', () => {
    const status: ChatCliStatus = {
      supported: true,
      auth: {
        state: 'authenticated',
        accounts: [{ label: 'Max', email: 'a@b.c', organization: 'Org', active: true, description: 'plan' }],
      },
      quota: [
        {
          poolId: 'plan',
          label: 'Plan',
          meters: [
            { meterId: 'five_hour', label: '5h', usedPercent: 42, resetsAt: '2030-01-01T10:00:00Z' },
            { meterId: 'seven_day', label: '7d', usedPercent: 7 },
          ],
        },
      ],
      sessionStatus: 'open',
    }
    const text = formatCliStatusLines(status).join('\n')
    expect(text).toContain('42%')
    expect(text).toContain('7%')
    expect(text).not.toMatch(/[·•・]/)
    const usageText = formatCliUsage({
      costAmount: 0.25,
      costCurrency: 'USD',
      contextUsed: 5,
      contextSize: 10,
      tokens: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 1, cachedWriteTokens: 1, totalTokens: 4 },
      turns: 1,
      updatedAt: '',
    })
    expect(usageText).not.toMatch(/[·•・]/)
  })
})
