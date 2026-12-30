import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { AcpChatDetail, AcpChatSummary, ChatMessage } from '@shared/acp'
import ChatPane from '../components/chat/ChatPane'
import { clearChatScrollPositions, saveChatScrollPosition } from '../lib/chatScrollStore'
import { mergeChatDetailMessages, useChatStore } from '../stores/chatStore'

const globalAny = globalThis as typeof globalThis & {
  window?: Window & typeof globalThis
  document?: Document
}

const originalWindow = globalAny.window
const originalDocument = globalAny.document
const originalFetch = globalThis.fetch
const originalSetTimeout = globalThis.setTimeout

const flushUpdates = () => new Promise((resolve) => originalSetTimeout(resolve, 60))

function makeMessage(
  chatId: string,
  index: number,
  role: 'user' | 'assistant' = index % 2 === 1 ? 'user' : 'assistant'
): ChatMessage {
  const id = `m-${index}`
  const ts = `2026-12-20T00:${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}.000Z`
  const content = `Message ${index}`
  return {
    id,
    chatId,
    role,
    content,
    parts: [{ type: 'text', id: `p-${index}`, text: content }],
    createdAt: ts,
  }
}

function makeMessagesRange(chatId: string, start: number, end: number): ChatMessage[] {
  const list: ChatMessage[] = []
  for (let i = start; i <= end; i += 1) {
    list.push(makeMessage(chatId, i))
  }
  return list
}

function makeChatSummary(id: string, overrides: Partial<AcpChatSummary> = {}): AcpChatSummary {
  return {
    id,
    systemUser: 'alice',
    slot: 'default',
    agentId: 'claude',
    acpSessionId: `acp-${id}`,
    cwd: '/repo',
    title: `Chat ${id}`,
    pinned: false,
    archived: false,
    modeId: null,
    configOptions: [],
    modes: null,
    commands: [],
    liveStatus: 'idle',
    lastMessagePreview: 'Latest',
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:10:00.000Z',
    ...overrides,
  }
}

function makeChatDetail(
  id: string,
  messages: ChatMessage[],
  overrides: Partial<AcpChatDetail> = {}
): AcpChatDetail {
  return {
    ...makeChatSummary(id, overrides),
    messages,
    activeTurn: null,
    queuedMessages: [],
    backgroundTasks: [],
    ...overrides,
  }
}

interface MockScrollElement {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  scrollToCalls: Array<{ top?: number; behavior?: ScrollBehavior }>
  scrollTo: (opts: { top?: number; behavior?: ScrollBehavior }) => void
}

function createMockScrollElement(initial: {
  scrollTop?: number
  scrollHeight: number
  clientHeight: number
}): MockScrollElement {
  const el: MockScrollElement = {
    scrollTop: initial.scrollTop ?? 0,
    scrollHeight: initial.scrollHeight,
    clientHeight: initial.clientHeight,
    scrollToCalls: [],
    scrollTo(opts) {
      el.scrollToCalls.push(opts)
      if (typeof opts?.top === 'number' && opts.behavior !== 'smooth') {
        el.scrollTop = opts.top
      }
    },
  }
  return el
}

function findScroller(renderer: TestRenderer.ReactTestRenderer) {
  return renderer.root.find((n) => n.type === 'div' && typeof n.props?.onScroll === 'function')
}

/** Scrolls near the top until every loaded message is mounted; only then are older ones requested. */
async function mountAllLoaded(
  scroller: TestRenderer.ReactTestInstance,
  scrollEl: { scrollTop: number },
  top: number
) {
  await act(async () => {
    scrollEl.scrollTop = top
    scroller.props.onScroll()
    await flushUpdates()
  })
}

function findScrollBottomButton(renderer: TestRenderer.ReactTestRenderer) {
  return renderer.root.findAllByProps({ 'aria-label': '滚动到底部' })
}

function setMockFetch(
  handler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
): void {
  globalThis.fetch = handler as unknown as typeof fetch
}

const initialLoadChatDetail = useChatStore.getState().loadChatDetail
const initialLoadOlderMessages = useChatStore.getState().loadOlderMessages

beforeAll(() => {
  globalAny.window = {
    innerWidth: 390,
    innerHeight: 844,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({
      matches: true,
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
  await flushUpdates()
  globalAny.window = originalWindow
  globalAny.document = originalDocument
})

beforeEach(() => {
  useChatStore.setState({
    agents: [],
    agentsLoaded: true,
    chats: [],
    chatsLoaded: true,
    detailsById: {},
    liveTurns: {},
    loadingChatIds: {},
    loadingOlderByChatId: {},
    errorByChatId: {},
    selectedChatId: null,
    loadChatDetail: initialLoadChatDetail,
    loadOlderMessages: initialLoadOlderMessages,
  })
})

afterEach(() => {
  globalThis.fetch = originalFetch
  useChatStore.setState({
    chats: [],
    detailsById: {},
    liveTurns: {},
    loadingChatIds: {},
    loadingOlderByChatId: {},
    errorByChatId: {},
    selectedChatId: null,
    loadChatDetail: initialLoadChatDetail,
    loadOlderMessages: initialLoadOlderMessages,
  })
})

describe('mobile chat scroll sync (contract v1)', () => {
  test('A1.1: loadChatDetail merges overlapping local older messages when server returns latest page with hasMoreMessages=true', async () => {
    const chatId = 'chat-a1-merge'
    const all60 = makeMessagesRange(chatId, 1, 60)
    const partialLocal = all60.slice(15) // m-16..m-60 (45 messages)
    const serverLatestPage = all60.slice(30) // m-31..m-60 (30 messages)

    // Direct helper verification: partial older history keeps hasMoreMessages=true
    const partialMerged = mergeChatDetailMessages(serverLatestPage, partialLocal, {
      preserveNewerLocal: false,
      serverHasMore: true,
      existingHasMore: true,
      serverTotalMessages: 60,
    })
    expect(partialMerged.messages.map((m) => m.id)).toEqual(partialLocal.map((m) => m.id))
    expect(partialMerged.hasMoreMessages).toBe(true)

    // End-to-end store loadChatDetail when all 60 messages are already loaded locally
    useChatStore.setState({
      chats: [makeChatSummary(chatId)],
      detailsById: {
        [chatId]: makeChatDetail(chatId, all60, {
          hasMoreMessages: false,
          totalMessages: 60,
        }),
      },
    })

    setMockFetch(async () =>
      new Response(
        JSON.stringify({
          chat: makeChatDetail(chatId, serverLatestPage, {
            hasMoreMessages: true,
            totalMessages: 60,
            updatedAt: '2026-12-20T00:12:00.000Z',
          }),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )

    const synced = await useChatStore.getState().loadChatDetail(chatId, 'alice', { force: true })
    expect(synced?.messages).toHaveLength(60)
    expect(synced?.messages[0]?.id).toBe('m-1')
    expect(synced?.messages[59]?.id).toBe('m-60')
    expect(synced?.hasMoreMessages).toBe(false)
  })

  test('A1.2: loadChatDetail replaces local messages when serverHasMore is false or no overlap exists', async () => {
    const chatId = 'chat-a1-replace'
    const localMessages = makeMessagesRange(chatId, 1, 40)
    const rewoundServerMessages = makeMessagesRange(chatId, 1, 20)

    useChatStore.setState({
      chats: [makeChatSummary(chatId)],
      detailsById: {
        [chatId]: makeChatDetail(chatId, localMessages, {
          hasMoreMessages: true,
          totalMessages: 50,
        }),
      },
    })

    // Case 1: serverHasMore=false (e.g., full snapshot or /rewind) adopts server messages
    setMockFetch(async () =>
      new Response(
        JSON.stringify({
          chat: makeChatDetail(chatId, rewoundServerMessages, {
            hasMoreMessages: false,
            totalMessages: 20,
            updatedAt: '2026-12-20T00:13:00.000Z',
          }),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )

    const rewound = await useChatStore.getState().loadChatDetail(chatId, 'alice', { force: true })
    expect(rewound?.messages.map((m) => m.id)).toEqual(rewoundServerMessages.map((m) => m.id))
    expect(rewound?.hasMoreMessages).toBe(false)

    // Case 2: serverHasMore=true but no overlap with local messages adopts server tail
    const disjointServerMessages = makeMessagesRange(chatId, 51, 80)
    setMockFetch(async () =>
      new Response(
        JSON.stringify({
          chat: makeChatDetail(chatId, disjointServerMessages, {
            hasMoreMessages: true,
            totalMessages: 80,
            updatedAt: '2026-12-20T00:14:00.000Z',
          }),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )

    const disjoint = await useChatStore.getState().loadChatDetail(chatId, 'alice', { force: true })
    expect(disjoint?.messages.map((m) => m.id)).toEqual(disjointServerMessages.map((m) => m.id))
    expect(disjoint?.hasMoreMessages).toBe(true)
  })

  test('A2.1: ChatPane without key scrolls to bottom and resets scroll state when switching between cached chats with identical message counts', async () => {
    const chatA = makeChatDetail('chat-a', makeMessagesRange('chat-a', 31, 60), {
      hasMoreMessages: true,
      totalMessages: 60,
    })
    const chatB = makeChatDetail('chat-b', makeMessagesRange('chat-b', 31, 60), {
      hasMoreMessages: true,
      totalMessages: 60,
    })

    const scrollEl = createMockScrollElement({
      scrollTop: 0,
      scrollHeight: 2000,
      clientHeight: 600,
    })

    let loadOlderForB = 0
    let loadOlderForA = 0

    useChatStore.setState({
      chats: [chatA, chatB],
      detailsById: { [chatA.id]: chatA, [chatB.id]: chatB },
      selectedChatId: chatA.id,
      loadChatDetail: async (id) => useChatStore.getState().detailsById[id] ?? null,
      loadOlderMessages: async (id) => {
        if (id === chatA.id) loadOlderForA += 1
        if (id === chatB.id) loadOlderForB += 1
        return 0
      },
    })

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => {
        renderer = TestRenderer.create(<ChatPane chatId={chatA.id} systemUser="alice" />, {
          createNodeMock: (el) => {
            if (el.type === 'div' && typeof el.props?.onScroll === 'function') {
              return scrollEl
            }
            return null
          },
        })
        await flushUpdates()
      })

      expect(scrollEl.scrollTop).toBe(1400)
      const scroller = findScroller(renderer)

      // Scroll up near top in chatA (not pinned to bottom)
      await mountAllLoaded(scroller, scrollEl, 300)
      expect(loadOlderForA).toBe(0)
      await act(async () => {
        scrollEl.scrollTop = 100
        scroller.props.onScroll()
        await flushUpdates()
      })
      expect(loadOlderForA).toBe(1)
      expect(findScrollBottomButton(renderer)).toHaveLength(1)

      // Reuse same ChatPane instance (no key) to switch to cached chatB (same 30 message count)
      await act(async () => {
        renderer.update(<ChatPane chatId={chatB.id} systemUser="alice" />)
        await flushUpdates()
      })

      expect(scrollEl.scrollTop).toBe(1400)
      expect(findScrollBottomButton(renderer)).toHaveLength(0)

      // Synthetic scroll event settling at bottom must not trigger loadOlderMessages on chatB
      act(() => {
        scroller.props.onScroll()
      })
      expect(loadOlderForB).toBe(0)
    } finally {
      act(() => {
        renderer?.unmount()
      })
    }
  })

  test('A3.1: scrollToBottom("auto") clamps to real maxScrollTop, ignores synthetic scroll, and suppresses loadOlderMessages when nearBottom (including short chat)', async () => {
    const chatId = 'chat-a3-short'
    const shortChat = makeChatDetail(chatId, makeMessagesRange(chatId, 1, 5), {
      hasMoreMessages: true,
      totalMessages: 25,
    })

    // maxScrollTop = 750 - 600 = 150 (<= 200px LOAD_OLDER_TOP_THRESHOLD_PX)
    const scrollEl = createMockScrollElement({
      scrollTop: 0,
      scrollHeight: 750,
      clientHeight: 600,
    })

    let loadOlderCalls = 0
    useChatStore.setState({
      chats: [shortChat],
      detailsById: { [chatId]: shortChat },
      selectedChatId: chatId,
      loadChatDetail: async () => shortChat,
      loadOlderMessages: async () => {
        loadOlderCalls += 1
        return 0
      },
    })

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => {
        renderer = TestRenderer.create(<ChatPane chatId={chatId} systemUser="alice" />, {
          createNodeMock: (el) => {
            if (el.type === 'div' && typeof el.props?.onScroll === 'function') {
              return scrollEl
            }
            return null
          },
        })
        await flushUpdates()
      })

      // Auto scroll uses max(0, scrollHeight - clientHeight) = 150, not scrollHeight = 750
      expect(scrollEl.scrollToCalls.at(-1)).toEqual({ top: 150, behavior: 'auto' })
      expect(scrollEl.scrollTop).toBe(150)

      const scroller = findScroller(renderer)
      // Synthetic scroll fired at 150 must be ignored and not trigger loadOlderMessages
      act(() => {
        scroller.props.onScroll()
      })
      expect(loadOlderCalls).toBe(0)
      expect(findScrollBottomButton(renderer)).toHaveLength(0)

      // Slight upward jitter / keyboard-close clip while still nearBottom (distanceFromBottom = 10 < 80)
      act(() => {
        scrollEl.scrollTop = 140
        scroller.props.onScroll()
      })
      expect(loadOlderCalls).toBe(0)
      expect(findScrollBottomButton(renderer)).toHaveLength(0)
    } finally {
      act(() => {
        renderer?.unmount()
      })
    }
  })

  test('A3.2: scrollToBottom("smooth") preserves pinnedToBottom across downward intermediate frames and yields control on user touch or upward scroll', async () => {
    const chatId = 'chat-a3-smooth'
    const chat = makeChatDetail(chatId, makeMessagesRange(chatId, 11, 40), {
      hasMoreMessages: true,
      totalMessages: 40,
    })

    const scrollEl = createMockScrollElement({
      scrollTop: 0,
      scrollHeight: 2000,
      clientHeight: 600,
    })

    let loadOlderCalls = 0
    useChatStore.setState({
      chats: [chat],
      detailsById: { [chatId]: chat },
      selectedChatId: chatId,
      loadChatDetail: async () => chat,
      loadOlderMessages: async () => {
        loadOlderCalls += 1
        return 0
      },
    })

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => {
        renderer = TestRenderer.create(<ChatPane chatId={chatId} systemUser="alice" />, {
          createNodeMock: (el) => {
            if (el.type === 'div' && typeof el.props?.onScroll === 'function') {
              return scrollEl
            }
            return null
          },
        })
        await flushUpdates()
      })

      const scroller = findScroller(renderer)

      // Scroll up away from bottom (above 200px threshold so loadOlder does not fire yet)
      act(() => {
        scrollEl.scrollTop = 260
        scroller.props.onScroll()
      })
      expect(findScrollBottomButton(renderer)).toHaveLength(1)

      // Click scroll-to-bottom button -> starts smooth scroll
      act(() => {
        findScrollBottomButton(renderer)[0]!.props.onClick()
      })
      expect(scrollEl.scrollToCalls.at(-1)).toEqual({ top: 1400, behavior: 'smooth' })
      expect(findScrollBottomButton(renderer)).toHaveLength(0)

      // Intermediate downward frames must NOT unpin or trigger loadOlderMessages
      act(() => {
        scrollEl.scrollTop = 520
        scroller.props.onScroll()
        scrollEl.scrollTop = 900
        scroller.props.onScroll()
      })
      expect(findScrollBottomButton(renderer)).toHaveLength(0)
      expect(loadOlderCalls).toBe(0)

      // Case 1: User touches and reverses upward during smooth scroll -> immediately yields control
      act(() => {
        scroller.props.onTouchStart()
        scrollEl.scrollTop = 850
        scroller.props.onScroll()
        scroller.props.onTouchEnd()
      })
      expect(findScrollBottomButton(renderer)).toHaveLength(1)

      // Case 2: Without touch, user scrolls backward upward during smooth scroll -> cancels smooth lock & allows loadOlder
      act(() => {
        findScrollBottomButton(renderer)[0]!.props.onClick()
      })
      expect(findScrollBottomButton(renderer)).toHaveLength(0)

      act(() => {
        scrollEl.scrollTop = 920
        scroller.props.onScroll()
      })
      expect(findScrollBottomButton(renderer)).toHaveLength(0)

      await act(async () => {
        scrollEl.scrollTop = 180
        scroller.props.onScroll()
        await flushUpdates()
      })
      expect(findScrollBottomButton(renderer)).toHaveLength(1)
      expect(loadOlderCalls).toBe(1)
    } finally {
      act(() => {
        renderer?.unmount()
      })
    }
  })

  test('A4.1: in-flight loadOlderMessages preserves pendingOlderScrollRef across bottom appends and refreshes anchor via onBeforeCommit when user keeps scrolling', async () => {
    const chatId = 'chat-a4-anchor'
    const initialMessages = makeMessagesRange(chatId, 11, 40)
    const chat = makeChatDetail(chatId, initialMessages, {
      hasMoreMessages: true,
      totalMessages: 50,
    })

    let baseHeight = 2000
    const scrollEl = {
      scrollTop: 0,
      clientHeight: 600,
      scrollToCalls: [] as Array<{ top?: number; behavior?: ScrollBehavior }>,
      get scrollHeight() {
        const prepended = useChatStore.getState().detailsById[chatId]?.messages[0]?.id === 'm-1'
        return prepended ? baseHeight + 500 : baseHeight
      },
      scrollTo(opts: { top?: number; behavior?: ScrollBehavior }) {
        this.scrollToCalls.push(opts)
        if (typeof opts?.top === 'number' && opts.behavior !== 'smooth') {
          this.scrollTop = opts.top
        }
      },
    }

    let resolveOlderFetch!: (res: Response) => void
    setMockFetch(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes(`/api/chats/${chatId}/messages`)) {
        return await new Promise<Response>((resolve) => {
          resolveOlderFetch = resolve
        })
      }
      return new Response(JSON.stringify({ chat }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })

    useChatStore.setState({
      chats: [chat],
      detailsById: { [chatId]: chat },
      selectedChatId: chatId,
      loadChatDetail: async () => useChatStore.getState().detailsById[chatId] ?? null,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => {
        renderer = TestRenderer.create(<ChatPane chatId={chatId} systemUser="alice" />, {
          createNodeMock: (el) => {
            if (el.type === 'div' && typeof el.props?.onScroll === 'function') {
              return scrollEl
            }
            return null
          },
        })
        await flushUpdates()
      })

      const scroller = findScroller(renderer)

      await mountAllLoaded(scroller, scrollEl, 300)

      // Trigger loadOlderMessages in flight at scrollTop = 120
      act(() => {
        scrollEl.scrollTop = 120
        scroller.props.onScroll()
      })
      expect(useChatStore.getState().loadingOlderByChatId[chatId]).toBe(true)

      // While in flight: 1) bottom appends a new message (+100px height)
      await act(async () => {
        baseHeight = 2100
        const cur = useChatStore.getState().detailsById[chatId]!
        useChatStore.setState({
          detailsById: {
            ...useChatStore.getState().detailsById,
            [chatId]: {
              ...cur,
              messages: [...cur.messages, makeMessage(chatId, 41, 'assistant')],
            },
          },
        })
        await flushUpdates()
      })
      // Bottom append must NOT consume pendingOlderScrollRef or move scrollTop
      expect(scrollEl.scrollTop).toBe(120)

      // 2) User keeps scrolling manually (not near bottom) and height settles at 2150 before commit
      act(() => {
        scrollEl.scrollTop = 260
        scroller.props.onScroll()
        baseHeight = 2150
      })

      // 3) Older page resolves -> onBeforeCommit captures (2150, 260) -> commit adds +500px (2650)
      const olderBatch = makeMessagesRange(chatId, 1, 10)
      await act(async () => {
        resolveOlderFetch(
          new Response(
            JSON.stringify({ messages: olderBatch, hasMore: false, total: 51 }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        )
        await flushUpdates()
      })

      expect(useChatStore.getState().detailsById[chatId]?.messages[0]?.id).toBe('m-1')
      // Compensated from refreshed anchor: 260 + (2650 - 2150) = 760
      expect(scrollEl.scrollTop).toBe(760)
    } finally {
      act(() => {
        renderer?.unmount()
      })
    }
  })

  test('A4.2: in-flight loadOlderMessages cancels scroll restoration when user scrolls to bottom, clicks scrollToBottom, or switches chat', async () => {
    const setupPendingChat = async (
      chatId: string,
      extraChats: AcpChatDetail[] = []
    ) => {
      const chat = makeChatDetail(chatId, makeMessagesRange(chatId, 11, 40), {
        hasMoreMessages: true,
        totalMessages: 50,
      })
      let baseHeight = 2000
      const scrollEl = {
        scrollTop: 0,
        clientHeight: 600,
        scrollToCalls: [] as Array<{ top?: number; behavior?: ScrollBehavior }>,
        get scrollHeight() {
          const prepended = useChatStore.getState().detailsById[chatId]?.messages[0]?.id === 'm-1'
          return prepended ? baseHeight + 500 : baseHeight
        },
        scrollTo(opts: { top?: number; behavior?: ScrollBehavior }) {
          this.scrollToCalls.push(opts)
          if (typeof opts?.top === 'number' && opts.behavior !== 'smooth') {
            this.scrollTop = opts.top
          }
        },
      }
      let resolveOlder!: (res: Response) => void
      setMockFetch(async (input) => {
        const url = typeof input === 'string' ? input : input.toString()
        if (url.includes(`/api/chats/${chatId}/messages`)) {
          return await new Promise<Response>((resolve) => {
            resolveOlder = resolve
          })
        }
        return new Response(JSON.stringify({ chat }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      })

      const detailsById: Record<string, AcpChatDetail> = { [chatId]: chat }
      for (const extra of extraChats) detailsById[extra.id] = extra
      useChatStore.setState({
        chats: [chat, ...extraChats],
        detailsById,
        selectedChatId: chatId,
        loadingOlderByChatId: {},
        loadChatDetail: async (id) => useChatStore.getState().detailsById[id] ?? null,
      })

      let renderer!: TestRenderer.ReactTestRenderer
      await act(async () => {
        renderer = TestRenderer.create(<ChatPane chatId={chatId} systemUser="alice" />, {
          createNodeMock: (el) => {
            if (el.type === 'div' && typeof el.props?.onScroll === 'function') {
              return scrollEl
            }
            return null
          },
        })
        await flushUpdates()
      })

      const scroller = findScroller(renderer)
      await mountAllLoaded(scroller, scrollEl, 300)
      act(() => {
        scrollEl.scrollTop = 120
        scroller.props.onScroll()
      })

      return {
        renderer,
        scroller,
        scrollEl,
        resolveWithOlder: async () => {
          await act(async () => {
            resolveOlder(
              new Response(
                JSON.stringify({
                  messages: makeMessagesRange(chatId, 1, 10),
                  hasMore: false,
                  total: 40,
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
              )
            )
            await flushUpdates()
          })
        },
      }
    }

    // Case 1: User scrolls back to bottom while loadOlderMessages is in flight
    const case1 = await setupPendingChat('chat-a4-scroll-bottom')
    try {
      act(() => {
        case1.scrollEl.scrollTop = 1400
        case1.scroller.props.onScroll()
      })
      await case1.resolveWithOlder()
      // Prepended +500px expands maxTop to 1900; must stay pinned at bottom (1900), not 620
      expect(case1.scrollEl.scrollTop).toBe(1900)
    } finally {
      act(() => case1.renderer.unmount())
    }

    // Case 2: User clicks scroll-to-bottom button while loadOlderMessages is in flight (even mid-smooth-scroll)
    const case2 = await setupPendingChat('chat-a4-click-bottom')
    try {
      act(() => {
        findScrollBottomButton(case2.renderer)[0]!.props.onClick()
        case2.scrollEl.scrollTop = 600
        case2.scroller.props.onScroll()
      })
      await case2.resolveWithOlder()
      expect(case2.scrollEl.scrollTop).toBe(1900)
    } finally {
      act(() => case2.renderer.unmount())
    }

    // Case 3: User switches chat while loadOlderMessages is in flight
    const chatB = makeChatDetail('chat-a4-other', makeMessagesRange('chat-a4-other', 1, 30), {
      hasMoreMessages: false,
      totalMessages: 30,
    })
    const case3 = await setupPendingChat('chat-a4-switch', [chatB])
    try {
      await act(async () => {
        case3.renderer.update(<ChatPane chatId={chatB.id} systemUser="alice" />)
        await flushUpdates()
      })
      expect(case3.scrollEl.scrollTop).toBe(1400)

      await case3.resolveWithOlder()
      // Must stay at chatB's bottom (1400), never pulled back by chatA's prepend
      expect(case3.scrollEl.scrollTop).toBe(1400)
    } finally {
      act(() => case3.renderer.unmount())
    }
  })

  test('A5.1: streaming updates do not pull viewport back to bottom when user swipes up (distanceFromBottom > 12) or during active touch', async () => {
    const chatId = 'chat-a5-stream'
    const chat = makeChatDetail(chatId, makeMessagesRange(chatId, 1, 20), {
      liveStatus: 'running',
      hasMoreMessages: false,
    })

    const scrollEl = createMockScrollElement({
      scrollTop: 0,
      scrollHeight: 2000,
      clientHeight: 600,
    })

    useChatStore.setState({
      chats: [chat],
      detailsById: { [chatId]: chat },
      liveTurns: {
        [chatId]: {
          startedAt: 1000,
          parts: [{ type: 'text', id: 'live-1', text: 'Streaming start' }],
          waitingPermission: false,
        },
      },
      selectedChatId: chatId,
      loadChatDetail: async () => chat,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => {
        renderer = TestRenderer.create(<ChatPane chatId={chatId} systemUser="alice" />, {
          createNodeMock: (el) => {
            if (el.type === 'div' && typeof el.props?.onScroll === 'function') {
              return scrollEl
            }
            return null
          },
        })
        await flushUpdates()
      })

      expect(scrollEl.scrollTop).toBe(1400)
      const scroller = findScroller(renderer)

      // Sub-check 1: User swipes up slightly away from bottom (distanceFromBottom = 25 > 12, even though < 80)
      act(() => {
        scrollEl.scrollTop = 1375
        scroller.props.onScroll()
      })
      expect(findScrollBottomButton(renderer)).toHaveLength(1)

      const callsBeforeStream = scrollEl.scrollToCalls.length
      await act(async () => {
        scrollEl.scrollHeight = 2080
        useChatStore.setState({
          liveTurns: {
            [chatId]: {
              startedAt: 1000,
              parts: [{ type: 'text', id: 'live-1', text: 'Streaming start + more text' }],
              waitingPermission: false,
            },
          },
        })
        await flushUpdates()
      })

      expect(scrollEl.scrollTop).toBe(1375)
      expect(scrollEl.scrollToCalls.length).toBe(callsBeforeStream)

      // Return to bottom to test active touch protection
      act(() => {
        findScrollBottomButton(renderer)[0]!.props.onClick()
        scrollEl.scrollTop = 1480
        scroller.props.onScroll()
      })
      expect(scrollEl.scrollTop).toBe(1480)

      // Sub-check 2: While user holds touch (touchstart ~ touchend), streaming updates must NOT force scrollToBottom
      act(() => {
        scroller.props.onTouchStart()
      })

      const callsDuringTouch = scrollEl.scrollToCalls.length
      await act(async () => {
        scrollEl.scrollHeight = 2160
        useChatStore.setState({
          liveTurns: {
            [chatId]: {
              startedAt: 1000,
              parts: [{ type: 'text', id: 'live-1', text: 'Streaming start + more text + touch' }],
              waitingPermission: false,
            },
          },
        })
        await flushUpdates()
      })

      expect(scrollEl.scrollTop).toBe(1480)
      expect(scrollEl.scrollToCalls.length).toBe(callsDuringTouch)

      act(() => {
        scroller.props.onTouchEnd()
      })
    } finally {
      act(() => {
        renderer?.unmount()
      })
    }
  })

  test('A6.1: a long chat left scrolled up opens at its saved message without mounting the rest', async () => {
    const chat = makeChatDetail('chat-a6', makeMessagesRange('chat-a6', 1, 200))
    useChatStore.setState({
      chats: [chat],
      detailsById: { [chat.id]: chat },
      selectedChatId: chat.id,
      loadChatDetail: async () => chat,
    })
    saveChatScrollPosition(chat.id, {
      pinned: false,
      anchorMessageId: 'm-60',
      anchorOffset: 0,
      scrollTop: 900,
      updatedAt: Date.now(),
    })
    const scrollEl = createMockScrollElement({ scrollHeight: 5000, clientHeight: 600 })
    let renderer!: TestRenderer.ReactTestRenderer
    const mounted = () =>
      renderer.root
        .findAll((n) => typeof n.type === 'string' && n.props['data-chat-message-id'] !== undefined)
        .map((n) => String(n.props['data-chat-message-id']))
    try {
      act(() => {
        renderer = TestRenderer.create(<ChatPane chatId={chat.id} systemUser="alice" />, {
          createNodeMock: (el) =>
            el.type === 'div' && typeof el.props?.onScroll === 'function' ? scrollEl : null,
        })
      })
      expect(mounted()[0]).toBe('m-60')
      expect(mounted().length).toBeLessThanOrEqual(60)
      expect(findScrollBottomButton(renderer)).toHaveLength(1)

      await act(async () => {
        findScrollBottomButton(renderer)[0]!.props.onClick()
        await flushUpdates()
      })
      expect(mounted().at(-1)).toBe('m-200')
      expect(mounted()).not.toContain('m-60')
      expect(findScrollBottomButton(renderer)).toHaveLength(0)
    } finally {
      act(() => renderer?.unmount())
      clearChatScrollPositions()
    }
  })
})
