// Barkeep progress rows and the /progress command in the ACP chat panel.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { AcpChatSummary } from '@shared/acp'
import type { ChatProgressJob } from '@shared/chatProgress'
import ChatPane from '../components/chat/ChatPane'
import { useChatStore } from '../stores/chatStore'
import { useChatProgressStore } from '../stores/chatProgressStore'

const globalAny = globalThis as typeof globalThis & {
  window?: Window & typeof globalThis
  document?: Document
}
const originalWindow = globalAny.window
const originalDocument = globalAny.document
const gl = globalThis as unknown as Record<string, unknown>
const originalElement = gl.Element
const originalHTMLElement = gl.HTMLElement
const originalNode = gl.Node
const originalSetTimeout = globalThis.setTimeout
const realFetch = globalThis.fetch
const flushUpdates = () => new Promise((resolve) => originalSetTimeout(resolve, 60))

function instanceText(node: TestRenderer.ReactTestInstance): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : instanceText(child)))
    .join('')
}

beforeAll(() => {
  gl.Element = class Element {}
  gl.HTMLElement = class HTMLElement {}
  gl.Node = class Node {}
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
  Object.assign(globalAny.window, { Element: gl.Element, HTMLElement: gl.HTMLElement, Node: gl.Node })
  globalAny.document = {
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Document
})

afterAll(async () => {
  await new Promise((resolve) => originalSetTimeout(resolve, 64))
  globalAny.window = originalWindow
  globalAny.document = originalDocument
  gl.Element = originalElement
  gl.HTMLElement = originalHTMLElement
  gl.Node = originalNode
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
  useChatProgressStore.setState({ collapsed: false, snapshots: {} })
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

const NOW = Math.floor(Date.now() / 1000)

function makeJob(name: string): ChatProgressJob {
  return {
    key: name,
    name,
    unit: '条',
    state: 'running',
    done: 420,
    total: 1000,
    percent: 42,
    rate: 12.5,
    etaSeconds: 40,
    message: '',
    label: '',
    current: '',
    details: [],
    startedAt: NOW - 100,
    progressAt: NOW - 1,
    heartbeatAt: NOW - 1,
    finishedAt: null,
  }
}

/** Host elements only, so a component forwarding data-testid is not counted twice. */
const find = (r: TestRenderer.ReactTestRenderer, id: string) =>
  r.root.findAll((node) => typeof node.type === 'string' && node.props['data-testid'] === id)

async function mountWith(jobs: ChatProgressJob[]) {
  routes['/progress'] = { jobs, now: NOW }
  const r = await mount(makeChat({}))
  await act(async () => {
    await flushUpdates()
  })
  return r
}

describe('ChatPane barkeep progress', () => {
  test('one running job shows one row with its name and percent', async () => {
    const r = await mountWith([makeJob('品目回填')])
    const rows = find(r, 'chat-progress-row')
    expect(rows).toHaveLength(1)
    expect(instanceText(rows[0]!)).toContain('品目回填')
    expect(instanceText(rows[0]!)).toContain('42%')
  })

  test('six jobs show three rows and an overflow button', async () => {
    const r = await mountWith([1, 2, 3, 4, 5, 6].map((n) => makeJob(`job-${n}`)))
    expect(find(r, 'chat-progress-row')).toHaveLength(3)
    const more = find(r, 'chat-progress-more')
    expect(more).toHaveLength(1)
    expect(instanceText(more[0]!)).toBe('还有 3 个')
  })

  test('/progress opens the dialog and sends nothing to the agent', async () => {
    const r = await mountWith([makeJob('品目回填')])
    expect(find(r, 'chat-progress-dialog')).toHaveLength(0)
    await type(r, '/progress')
    expect(find(r, 'chat-progress-dialog')).toHaveLength(1)
    expect(sent).toHaveLength(0)
    expect(fetchCalls.filter((c) => c.method !== 'GET' && c.url.includes('/messages'))).toHaveLength(0)
  })

  test('/progress all requests every session', async () => {
    const r = await mountWith([makeJob('品目回填')])
    expect(fetchCalls.some((c) => c.url.includes('scope=all'))).toBe(false)
    await type(r, '/progress all')
    expect(find(r, 'chat-progress-dialog')).toHaveLength(1)
    expect(fetchCalls.some((c) => c.url.includes('/progress') && c.url.includes('scope=all'))).toBe(true)
    expect(sent).toHaveLength(0)
  })

  // A key shared with the composer left a copy of the bar behind on every re-render.
  test('the bar has a key of its own among its siblings', async () => {
    const realError = console.error
    const logged: string[] = []
    console.error = (...args: unknown[]) => void logged.push(args.map(String).join(' '))
    try {
      const r = await mountWith([makeJob('品目回填')])
      await type(r, '/progress')
    } finally {
      console.error = realError
    }
    expect(logged.filter((line) => line.includes('same key'))).toEqual([])
  })
})
