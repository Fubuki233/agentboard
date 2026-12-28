// Contract v1 unit 3: collapsible progress bar and the composer-toolbar ring.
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
  useChatProgressStore.setState({ collapsed: false, snapshots: {} })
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


const NOW = Math.floor(Date.now() / 1000)

function makeJob(name: string, percent: number | null = 42): ChatProgressJob {
  return {
    key: name,
    name,
    unit: '条',
    state: 'running',
    done: 420,
    total: percent === null ? null : 1000,
    percent,
    rate: null,
    etaSeconds: null,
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

async function click(node: TestRenderer.ReactTestInstance) {
  await act(async () => {
    node.props.onClick({ stopPropagation: () => {}, preventDefault: () => {} })
    await flushUpdates()
  })
}

const collapsed = () => useChatProgressStore.getState().collapsed

describe('collapsible progress bar and ring', () => {
  test('collapse button hides the bar and shows the ring', async () => {
    const r = await mountWith([makeJob('a')])
    expect(find(r, 'chat-progress-ring')).toHaveLength(0)
    const button = find(r, 'chat-progress-collapse')
    expect(button).toHaveLength(1)
    expect(button[0]!.props['aria-label']).toBe('收起进度')
    expect(find(r, 'chat-progress-bar')[0]!.findAll((n) => n === button[0])).toHaveLength(1)
    await click(button[0]!)
    expect(collapsed()).toBe(true)
    expect(find(r, 'chat-progress-bar')).toHaveLength(0)
    const ring = find(r, 'chat-progress-ring')
    expect(ring).toHaveLength(1)
    expect(ring[0]!.props['aria-label']).toBe('展开进度')
  })

  test('the ring sits in the toolbar group before attach, voice and send', async () => {
    useChatProgressStore.setState({ collapsed: true })
    const r = await mountWith([makeJob('a')])
    const ring = find(r, 'chat-progress-ring')[0]!
    const attach = find(r, 'chat-attach-button')[0]!
    expect(attach).toBeDefined()
    let group = attach.parent
    while (group && typeof group.type !== 'string') group = group.parent
    const children = group!.children.filter(
      (c): c is TestRenderer.ReactTestInstance => typeof c !== 'string'
    )
    const indexOf = (node: TestRenderer.ReactTestInstance) =>
      children.findIndex((c) => c === node || c.findAll((n) => n === node).length > 0)
    expect(indexOf(ring)).toBeGreaterThanOrEqual(0)
    expect(indexOf(ring)).toBeLessThan(indexOf(attach))
    const later = [
      ...find(r, 'chat-send-button'),
      ...find(r, 'chat-stop-button'),
      ...r.root.findAll(
        (n) => typeof n.type === 'string' && n.props['aria-label'] === '语音输入'
      ),
    ]
    for (const node of later) {
      const i = indexOf(node)
      if (i >= 0) expect(indexOf(ring)).toBeLessThan(i)
    }
  })

  test('clicking the ring expands the bar again', async () => {
    useChatProgressStore.setState({ collapsed: true })
    const r = await mountWith([makeJob('a')])
    expect(find(r, 'chat-progress-bar')).toHaveLength(0)
    await click(find(r, 'chat-progress-ring')[0]!)
    expect(collapsed()).toBe(false)
    expect(find(r, 'chat-progress-bar')).toHaveLength(1)
    expect(find(r, 'chat-progress-ring')).toHaveLength(0)
  })

  test('ring aria-valuenow floors the percent, is absent when unknown, and the count badge needs 2+ jobs', async () => {
    useChatProgressStore.setState({ collapsed: true })
    const bar = (r: TestRenderer.ReactTestRenderer) =>
      find(r, 'chat-progress-ring')[0]!.findAll((n) => n.props.role === 'progressbar')[0]!
    let r = await mountWith([makeJob('a', 42.9)])
    expect(bar(r).props['aria-valuenow']).toBe(42)
    expect(find(r, 'chat-progress-ring-count')).toHaveLength(0)
    await act(async () => {
      r.unmount()
    })
    renderer = undefined
    r = await mountWith([makeJob('a', null)])
    expect(bar(r).props['aria-valuenow']).toBeUndefined()
    await act(async () => {
      r.unmount()
    })
    renderer = undefined
    r = await mountWith([makeJob('a', 10), makeJob('b', 30)])
    expect(bar(r).props['aria-valuenow']).toBe(20)
    const badge = find(r, 'chat-progress-ring-count')
    expect(badge).toHaveLength(1)
    expect(instanceText(badge[0]!)).toBe('2')
  })

  test('collapsed with no jobs shows neither ring nor bar', async () => {
    useChatProgressStore.setState({ collapsed: true })
    const r = await mountWith([])
    expect(find(r, 'chat-progress-ring')).toHaveLength(0)
    expect(find(r, 'chat-progress-bar')).toHaveLength(0)
  })
})
