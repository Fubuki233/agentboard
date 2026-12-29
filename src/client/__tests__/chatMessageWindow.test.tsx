// Chat freeze contract v1: a chat mounts only a window of consecutive messages and extends it near an edge.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { AcpChatDetail, ChatMessage } from '@shared/acp'
import ChatPane from '../components/chat/ChatPane'
import { screenfulEnd } from '../lib/chatFirstPaint'
import { useMessageWindow, type MessageWindow } from '../hooks/useMessageWindow'
import { useChatStore } from '../stores/chatStore'

const globalAny = globalThis as typeof globalThis & {
  window?: Window & typeof globalThis
  document?: Document
}
const originalWindow = globalAny.window
const originalDocument = globalAny.document
const originalFetch = globalThis.fetch
const originalSetTimeout = globalThis.setTimeout
const wait = (ms: number) => new Promise((resolve) => originalSetTimeout(resolve, ms))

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
    visibilityState: 'visible',
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Document
})

afterAll(async () => {
  await wait(64)
  globalAny.window = originalWindow
  globalAny.document = originalDocument
})

let storeSnapshot: ReturnType<typeof useChatStore.getState>
let renderer: TestRenderer.ReactTestRenderer | undefined

beforeEach(() => {
  storeSnapshot = useChatStore.getState()
  globalThis.fetch = (async () =>
    new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  act(() => {
    renderer?.unmount()
  })
  renderer = undefined
  useChatStore.setState(storeSnapshot, true)
})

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
const many = (chatId: string, n: number, len = 1) => Array.from({ length: n }, (_, i) => msg(i, chatId, len))

function detail(chatId: string, messages: ChatMessage[], hasMoreMessages = false): AcpChatDetail {
  return {
    id: chatId,
    systemUser: 'zyh',
    slot: null,
    agentId: 'claude',
    acpSessionId: `acp-${chatId}`,
    cwd: '/work/demo',
    title: 't',
    pinned: false,
    archived: false,
    modeId: null,
    configOptions: [],
    modes: null,
    commands: [],
    liveStatus: 'idle',
    lastMessagePreview: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages,
    activeTurn: null,
    queuedMessages: [],
    backgroundTasks: [],
    hasMoreMessages,
  } as AcpChatDetail
}

function setChat(
  chatId: string,
  messages: ChatMessage[],
  extra: { hasMoreMessages?: boolean; loadOlderMessages?: () => Promise<number> } = {}
) {
  const d = detail(chatId, messages, extra.hasMoreMessages)
  useChatStore.setState({
    agents: [{ id: 'claude', name: 'Claude', available: true, running: true }] as never,
    chats: [d],
    detailsById: { [chatId]: d },
    loadChatDetail: (async () => useChatStore.getState().detailsById[chatId]) as never,
    ...(extra.loadOlderMessages ? { loadOlderMessages: extra.loadOlderMessages as never } : {}),
  })
}

function appendMessage(chatId: string, message: ChatMessage) {
  const current = useChatStore.getState().detailsById[chatId]!
  const next = { ...current, messages: [...current.messages, message] }
  act(() => {
    useChatStore.setState({ detailsById: { [chatId]: next } as never, chats: [next] as never })
  })
}

const ids = (r: TestRenderer.ReactTestRenderer) =>
  r.root
    .findAll((n) => typeof n.type === 'string' && n.props['data-chat-message-id'] !== undefined)
    .map((n) => String(n.props['data-chat-message-id']))

// Empty during the very first commit, when create() has not returned yet.
const mountedIds = () => (renderer ? ids(renderer) : [])

const CLIENT_HEIGHT = 600
const MESSAGE_HEIGHT = 100

// A scroller whose content is as tall as the messages currently mounted.
function makeScroller(opts: { scrollTop?: number; messageHeight?: number } = {}) {
  const messageHeight = opts.messageHeight ?? MESSAGE_HEIGHT
  const el = {
    scrollTop: opts.scrollTop ?? 0,
    clientHeight: CLIENT_HEIGHT,
    get scrollHeight() {
      return mountedIds().length * messageHeight
    },
    scrollTo(o: { top?: number; behavior?: string }) {
      if (typeof o?.top === 'number' && o.behavior !== 'smooth') el.scrollTop = o.top
    },
    querySelector(selector: string) {
      const id = /data-chat-message-id="([^"]*)"/.exec(selector)?.[1]
      const index = id ? mountedIds().indexOf(id) : -1
      return index < 0 ? null : { offsetTop: index * messageHeight }
    },
    querySelectorAll: () => [],
  }
  return el
}

function mountPane(chatId: string, scroller?: ReturnType<typeof makeScroller>) {
  act(() => {
    renderer = TestRenderer.create(<ChatPane chatId={chatId} systemUser="zyh" />, {
      createNodeMock: (el) => (scroller && el.type === 'div' && typeof el.props?.onScroll === 'function' ? scroller : null),
    })
  })
  return renderer!
}

const settle = () => act(async () => void (await wait(120)))
const scrollerNode = (r: TestRenderer.ReactTestRenderer) =>
  r.root.find((n) => n.type === 'div' && typeof n.props?.onScroll === 'function')

describe('screenfulEnd', () => {
  test('takes at least 3, stops once the weight reaches 6000, and never passes the end', () => {
    // Weight is 300 + content length + 300 per part; 1 character each is 301, far from 6000.
    expect(screenfulEnd(many('c', 10, 100000), 0)).toBe(3)
    expect(screenfulEnd(many('c', 10, 100000), 4)).toBe(7)
    // 700 characters weigh 1000: the sixth message reaches 6000 exactly.
    expect(screenfulEnd(many('c', 20, 700), 2)).toBe(8)
    // 1000 characters weigh 1300: 4 messages are 5200, the fifth passes 6000.
    expect(screenfulEnd(many('c', 20, 1000), 0)).toBe(5)
    // Parts count 300 each: 100 characters and 3 parts weigh 1300.
    const withParts = many('c', 20, 100).map((m) => ({
      ...m,
      parts: [1, 2, 3].map((n) => ({ type: 'text', id: `${m.id}-p${n}`, text: 't' })) as ChatMessage['parts'],
    }))
    expect(screenfulEnd(withParts, 0)).toBe(5)
    // Light messages run to the end of the list and no further.
    expect(screenfulEnd(many('c', 10), 0)).toBe(10)
    expect(screenfulEnd(many('c', 10), 8)).toBe(10)
  })
})

describe('chat message window', () => {
  test('opening a 200 message chat far from its top mounts far fewer than 200, newest included', async () => {
    const messages = many('big', 200)
    setChat('big', messages)
    const r = mountPane('big', makeScroller({ messageHeight: 400 }))
    await settle()
    const mounted = ids(r)
    expect(mounted.length).toBeGreaterThan(0)
    expect(mounted.length).toBeLessThanOrEqual(60)
    expect(mounted[mounted.length - 1]).toBe(messages[199]!.id)
  })

  test('opened at a message far up it mounts a bounded run from there, and showNewest drops it', () => {
    const messages = many('left', 200)
    const scrollRef = { current: null }
    let view!: MessageWindow
    const Probe = () => {
      view = useMessageWindow({ chatId: 'left', messages, scrollRef, openAtId: messages[60]!.id })
      return null
    }
    act(() => {
      renderer = TestRenderer.create(<Probe />)
    })
    expect(view.start).toBe(60)
    expect(view.atEnd).toBe(false)
    expect(view.mounted.length).toBeGreaterThanOrEqual(3)
    expect(view.mounted.length).toBeLessThanOrEqual(60)
    expect(view.mounted).toEqual(messages.slice(60, view.end))

    act(() => view.showNewest())
    expect(view.atEnd).toBe(true)
    expect(view.mounted.at(-1)).toBe(messages[199]!)
    expect(view.mounted).not.toContain(messages[60]!)
    expect(view.mounted.length).toBeLessThanOrEqual(60)
  })

  test('near the top the window extends in order, and older messages are requested only once start is 0', async () => {
    const messages = many('top', 200)
    let olderCalls = 0
    const firstAtCall: string[] = []
    let scroller!: ReturnType<typeof makeScroller>
    setChat('top', messages, {
      hasMoreMessages: true,
      loadOlderMessages: async () => {
        olderCalls += 1
        firstAtCall.push(ids(r)[0]!)
        return 0
      },
    })
    scroller = makeScroller()
    const r = mountPane('top', scroller)
    await settle()
    expect(ids(r)[0]).not.toBe(messages[0]!.id)
    let previousFirst = messages.findIndex((m) => m.id === ids(r)[0])
    let grew = 0
    for (let step = 0; step < 60 && ids(r)[0] !== messages[0]!.id; step += 1) {
      await act(async () => {
        scroller.scrollTop = 0
        scrollerNode(r).props.onScroll()
        await wait(20)
      })
      const mounted = ids(r)
      const first = messages.findIndex((m) => m.id === mounted[0])
      expect(mounted).toEqual(messages.slice(first, 200).map((m) => m.id).slice(0, mounted.length))
      expect(mounted[mounted.length - 1]).toBe(messages[199]!.id)
      if (first < previousFirst) grew += 1
      previousFirst = first
      if (first > 0) expect(olderCalls).toBe(0)
    }
    expect(grew).toBeGreaterThan(1)
    expect(ids(r)[0]).toBe(messages[0]!.id)
    await act(async () => {
      scroller.scrollTop = 300
      scrollerNode(r).props.onScroll()
      scroller.scrollTop = 0
      scrollerNode(r).props.onScroll()
      await wait(20)
    })
    expect(olderCalls).toBeGreaterThan(0)
    expect(firstAtCall.every((id) => id === messages[0]!.id)).toBe(true)
  })

  test('following a chat through 100 appended messages never leaves more than 41 mounted', async () => {
    let messages = many('live', 30)
    setChat('live', messages)
    const r = mountPane('live', makeScroller())
    await settle()
    let max = 0
    for (let i = 30; i < 130; i += 1) {
      const next = msg(i, 'live')
      messages = [...messages, next]
      appendMessage('live', next)
      await act(async () => void (await wait(0)))
      const mounted = ids(r)
      max = Math.max(max, mounted.length)
      expect(mounted[mounted.length - 1]).toBe(next.id)
      expect(mounted.length).toBeLessThanOrEqual(41)
    }
    expect(max).toBeGreaterThan(12)
  })
})
