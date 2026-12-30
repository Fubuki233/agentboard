import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { AcpChatDetail, AcpChatSummary, ChatMessage, ChatStreamLoadFrame } from '@shared/acp'
import {
  setChatCacheBackendForTest,
  type ChatCacheBackend,
} from '../lib/chatCache'
import {
  clearChatScrollPositions,
  saveChatScrollPosition,
} from '../lib/chatScrollStore'
import {
  StreamLoadUnsupportedError,
  mergeStreamChunkMessages,
  resolveViewportLoadPlan,
  streamChatLoadApi,
} from '../lib/chatStreamLoad'
import { useChatStore } from '../stores/chatStore'

const encoder = new TextEncoder()
const originalFetch = globalThis.fetch
let storeSnapshot: ReturnType<typeof useChatStore.getState>

function makeSummary(id: string, overrides: Partial<AcpChatSummary> = {}): AcpChatSummary {
  const now = '2026-12-30T05:00:00.000Z'
  return {
    id,
    systemUser: 'zyh',
    slot: null,
    agentId: 'claude',
    acpSessionId: `acp-${id}`,
    cwd: '/work/demo',
    title: `Chat ${id}`,
    pinned: false,
    archived: false,
    modeId: null,
    configOptions: [],
    modes: null,
    commands: [],
    liveStatus: 'idle',
    lastMessagePreview: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

function makeMessage(chatId: string, index: number, text = `msg-${index}`): ChatMessage {
  return {
    id: `m${index}`,
    chatId,
    role: index % 2 === 1 ? 'assistant' : 'user',
    content: text,
    parts: [{ type: 'text', id: `p-${index}`, text }],
    createdAt: new Date(Date.UTC(2026, 11, 30, 0, 0, index)).toISOString(),
  }
}

function createMemoryCacheBackend(): ChatCacheBackend {
  const map = new Map<string, unknown>()
  return {
    async get<T>(key: string) {
      return map.get(key) as T | undefined
    },
    async set(key: string, value: unknown) {
      map.set(key, value)
    },
    async del(key: string) {
      map.delete(key)
    },
    async keys() {
      return [...map.keys()]
    },
  }
}

async function flushAsync(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

beforeEach(() => {
  storeSnapshot = useChatStore.getState()
  clearChatScrollPositions()
  setChatCacheBackendForTest(createMemoryCacheBackend())
})

afterEach(() => {
  globalThis.fetch = originalFetch
  clearChatScrollPositions()
  setChatCacheBackendForTest(null)
  useChatStore.setState(storeSnapshot, true)
})

describe('stream-load-viewport client', () => {
  test('resolveViewportLoadPlan chooses reverse when pinned/empty and forward (afterId or anchorId) when browsing history', () => {
    expect(resolveViewportLoadPlan(null, null)).toEqual({ order: 'reverse' })
    expect(
      resolveViewportLoadPlan(
        { pinned: true, anchorMessageId: 'm5', anchorOffset: 0, scrollTop: 100, updatedAt: 1 },
        null
      )
    ).toEqual({ order: 'reverse' })

    const existing = {
      messages: [makeMessage('c1', 5), makeMessage('c1', 6), makeMessage('c1', 8)],
      hasMoreNewerMessages: true,
    }
    expect(
      resolveViewportLoadPlan(
        { pinned: false, anchorMessageId: 'm5', anchorOffset: 12, scrollTop: 200, updatedAt: 2 },
        existing
      )
    ).toEqual({
      order: 'forward',
      anchorId: 'm5',
      afterId: 'm8',
    })

    expect(
      resolveViewportLoadPlan(
        { pinned: false, anchorMessageId: 'm2', anchorOffset: 0, scrollTop: 50, updatedAt: 3 },
        existing
      )
    ).toEqual({
      order: 'forward',
      anchorId: 'm2',
    })
  })

  test('mergeStreamChunkMessages deduplicates and maintains chronological order for reverse and forward chunks', () => {
    const m1 = makeMessage('c1', 1, 'old-1')
    const m2 = makeMessage('c1', 2, 'old-2')
    const m3 = makeMessage('c1', 3, 'mid-3-v1')
    const m3Updated = makeMessage('c1', 3, 'mid-3-v2')
    const m4 = makeMessage('c1', 4, 'new-4')
    const m5 = makeMessage('c1', 5, 'new-5')

    const reverseMerged = mergeStreamChunkMessages([m3, m4], [m1, m2, m3Updated], 'reverse')
    expect(reverseMerged.map((m) => m.id)).toEqual(['m1', 'm2', 'm3', 'm4'])
    expect(reverseMerged[2]?.content).toBe('mid-3-v2')

    const forwardMerged = mergeStreamChunkMessages([m1, m2, m3], [m3Updated, m4, m5], 'forward')
    expect(forwardMerged.map((m) => m.id)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5'])
    expect(forwardMerged[2]?.content).toBe('mid-3-v2')

    // Interleaved timestamps still sort chronologically.
    const interleaved = mergeStreamChunkMessages([m1, m4], [m2, m3], 'forward')
    expect(interleaved.map((m) => m.id)).toEqual(['m1', 'm2', 'm3', 'm4'])
  })

  test('streamChatLoadApi dispatches meta and chunk 0 immediately as frames arrive and throws StreamLoadUnsupportedError on 404/non-NDJSON', async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(ctrl) {
            controller = ctrl
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
        }
      )) as unknown as typeof fetch

    const events: string[] = []
    const summary = makeSummary('c-stream')
    const metaFrame: ChatStreamLoadFrame = {
      type: 'meta',
      order: 'reverse',
      anchorMessageId: null,
      chat: {
        ...summary,
        activeTurn: null,
        hasMoreMessages: true,
        hasMoreNewerMessages: false,
        totalMessages: 5,
      },
    }
    const chunk0: ChatStreamLoadFrame = {
      type: 'chunk',
      direction: 'reverse',
      messages: [makeMessage('c-stream', 4), makeMessage('c-stream', 5)],
      hasMoreMessages: true,
      hasMoreNewerMessages: false,
      totalMessages: 5,
    }
    const chunk1: ChatStreamLoadFrame = {
      type: 'chunk',
      direction: 'reverse',
      messages: [makeMessage('c-stream', 1), makeMessage('c-stream', 2), makeMessage('c-stream', 3)],
      hasMoreMessages: false,
      hasMoreNewerMessages: false,
      totalMessages: 5,
    }
    const doneFrame: ChatStreamLoadFrame = {
      type: 'done',
      totalMessages: 5,
      hasMoreMessages: false,
      hasMoreNewerMessages: false,
    }

    let finished = false
    const promise = streamChatLoadApi(
      'c-stream',
      { systemUser: 'zyh', order: 'reverse' },
      {
        onMeta: (f) => events.push(`meta:${f.order}`),
        onChunk: (f, idx) => events.push(`chunk:${idx}:${f.messages.map((m) => m.id).join(',')}`),
        onDone: (f) => events.push(`done:${f.totalMessages}`),
      }
    ).then(() => {
      finished = true
    })

    await flushAsync()
    const chunk0Line = `${JSON.stringify(chunk0)}\n`
    const splitAt = Math.floor(chunk0Line.length / 2)
    controller.enqueue(encoder.encode(`${JSON.stringify(metaFrame)}\n${chunk0Line.slice(0, splitAt)}`))
    await flushAsync()
    expect(events).toEqual(['meta:reverse'])
    expect(finished).toBe(false)

    controller.enqueue(encoder.encode(chunk0Line.slice(splitAt)))
    await flushAsync()
    // Chunk 0 callback must fire BEFORE later chunks or stream completion!
    expect(events).toEqual(['meta:reverse', 'chunk:0:m4,m5'])
    expect(finished).toBe(false)

    controller.enqueue(encoder.encode(`${JSON.stringify(chunk1)}\n${JSON.stringify(doneFrame)}\n`))
    controller.close()
    await promise
    expect(finished).toBe(true)
    expect(events).toEqual(['meta:reverse', 'chunk:0:m4,m5', 'chunk:1:m1,m2,m3', 'done:5'])

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch
    await expect(streamChatLoadApi('c-stream', {}, {})).rejects.toBeInstanceOf(
      StreamLoadUnsupportedError
    )

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ chat: summary }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch
    await expect(streamChatLoadApi('c-stream', {}, {})).rejects.toBeInstanceOf(
      StreamLoadUnsupportedError
    )
  })

  test('useChatStore.loadChatDetail commits chunk 0 immediately (clearing loadingChatIds), merges chunks, and falls back to fetchChatDetail', async () => {
    const chatId = 'chat-prog'
    const summary = makeSummary(chatId)
    let controller!: ReadableStreamDefaultController<Uint8Array>

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/stream-load')) {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(ctrl) {
              controller = ctrl
            },
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
          }
        )
      }
      return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch

    const loadPromise = useChatStore.getState().loadChatDetail(chatId, 'zyh')
    await flushAsync()
    expect(useChatStore.getState().loadingChatIds[chatId]).toBe(true)

    controller.enqueue(
      encoder.encode(
        `${JSON.stringify({
          type: 'meta',
          order: 'reverse',
          anchorMessageId: null,
          chat: { ...summary, activeTurn: null, hasMoreMessages: true, hasMoreNewerMessages: false, totalMessages: 6 },
        } satisfies ChatStreamLoadFrame)}\n${JSON.stringify({
          type: 'chunk',
          direction: 'reverse',
          messages: [makeMessage(chatId, 4), makeMessage(chatId, 5), makeMessage(chatId, 6)],
          hasMoreMessages: true,
          hasMoreNewerMessages: false,
          totalMessages: 6,
        } satisfies ChatStreamLoadFrame)}\n`
      )
    )
    await flushAsync()

    // Chunk 0 must already be committed and loading cleared before stream finishes.
    const midState = useChatStore.getState()
    expect(midState.loadingChatIds[chatId]).toBe(false)
    expect(midState.detailsById[chatId]?.messages.map((m) => m.id)).toEqual(['m4', 'm5', 'm6'])

    controller.enqueue(
      encoder.encode(
        `${JSON.stringify({
          type: 'chunk',
          direction: 'reverse',
          messages: [makeMessage(chatId, 1), makeMessage(chatId, 2), makeMessage(chatId, 3)],
          hasMoreMessages: false,
          hasMoreNewerMessages: false,
          totalMessages: 6,
        } satisfies ChatStreamLoadFrame)}\n${JSON.stringify({
          type: 'done',
          totalMessages: 6,
          hasMoreMessages: false,
          hasMoreNewerMessages: false,
        } satisfies ChatStreamLoadFrame)}\n`
      )
    )
    controller.close()

    const result = await loadPromise
    expect(result?.messages.map((m) => m.id)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6'])
    expect(result?.hasMoreMessages).toBe(false)
    expect(result?.hasMoreNewerMessages).toBe(false)

    // Fallback test when /stream-load is unsupported (404).
    const fbId = 'chat-fallback'
    const fbSummary = makeSummary(fbId)
    const fbDetail: AcpChatDetail = {
      ...fbSummary,
      messages: [makeMessage(fbId, 1), makeMessage(fbId, 2)],
      hasMoreMessages: false,
      totalMessages: 2,
      activeTurn: null,
    }
    const calls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      calls.push(url)
      if (url.includes('/stream-load')) {
        return new Response('not found', { status: 404 })
      }
      return new Response(JSON.stringify({ chat: fbDetail }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const fbResult = await useChatStore.getState().loadChatDetail(fbId, 'zyh')
    expect(calls.some((u) => u.includes('/stream-load'))).toBe(true)
    expect(calls.some((u) => u.includes(`/api/chats/${fbId}`))).toBe(true)
    expect(fbResult?.messages.map((m) => m.id)).toEqual(['m1', 'm2'])
  })

  test('useChatStore respects chatScrollStore position (forward from anchor/after vs reverse at bottom) and loadNewerMessages appends via afterId', async () => {
    const chatId = 'chat-viewport'
    const summary = makeSummary(chatId)
    const requestedUrls: string[] = []

    saveChatScrollPosition(chatId, {
      pinned: false,
      anchorMessageId: 'm5',
      anchorOffset: 0,
      scrollTop: 320,
      updatedAt: Date.now(),
    })

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      requestedUrls.push(url)
      if (url.includes('/stream-load') && url.includes('order=forward') && url.includes('anchor=m5') && !url.includes('after=')) {
        const frames: ChatStreamLoadFrame[] = [
          {
            type: 'meta',
            order: 'forward',
            anchorMessageId: 'm5',
            chat: { ...summary, activeTurn: null, hasMoreMessages: true, hasMoreNewerMessages: true, totalMessages: 9 },
          },
          {
            type: 'chunk',
            direction: 'forward',
            messages: [makeMessage(chatId, 5), makeMessage(chatId, 6), makeMessage(chatId, 7)],
            hasMoreMessages: true,
            hasMoreNewerMessages: true,
            totalMessages: 9,
          },
          {
            type: 'done',
            totalMessages: 9,
            hasMoreMessages: true,
            hasMoreNewerMessages: true,
          },
        ]
        return new Response(frames.map((f) => JSON.stringify(f)).join('\n') + '\n', {
          status: 200,
          headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
        })
      }
      if (url.includes(`/api/chats/${chatId}/messages`) && url.includes('after=m7')) {
        return new Response(
          JSON.stringify({
            messages: [makeMessage(chatId, 8), makeMessage(chatId, 9)],
            hasMore: true,
            hasMoreNewer: false,
            total: 9,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      if (url.includes('/stream-load')) {
        const order = url.includes('order=reverse') ? 'reverse' : 'forward'
        const frames: ChatStreamLoadFrame[] = [
          {
            type: 'meta',
            order,
            anchorMessageId: order === 'forward' ? 'm5' : null,
            chat: { ...summary, activeTurn: null, hasMoreMessages: true, hasMoreNewerMessages: false, totalMessages: 9 },
          },
          {
            type: 'chunk',
            direction: order,
            messages: order === 'reverse' ? [makeMessage(chatId, 8), makeMessage(chatId, 9)] : [],
            hasMoreMessages: true,
            hasMoreNewerMessages: false,
            totalMessages: 9,
          },
          {
            type: 'done',
            totalMessages: 9,
            hasMoreMessages: true,
            hasMoreNewerMessages: false,
          },
        ]
        return new Response(frames.map((f) => JSON.stringify(f)).join('\n') + '\n', {
          status: 200,
          headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
        })
      }
      return new Response('{}', { status: 404 })
    }) as unknown as typeof fetch

    const initial = await useChatStore.getState().loadChatDetail(chatId, 'zyh')
    expect(requestedUrls[0]).toContain('order=forward')
    expect(requestedUrls[0]).toContain('anchor=m5')
    expect(initial?.messages.map((m) => m.id)).toEqual(['m5', 'm6', 'm7'])
    expect(initial?.hasMoreNewerMessages).toBe(true)

    const loadedNewer = await useChatStore.getState().loadNewerMessages(chatId, 'zyh')
    expect(loadedNewer).toBe(2)
    expect(requestedUrls[1]).toContain(`/api/chats/${chatId}/messages`)
    expect(requestedUrls[1]).toContain('after=m7')
    const afterNewer = useChatStore.getState().detailsById[chatId]
    expect(afterNewer?.messages.map((m) => m.id)).toEqual(['m5', 'm6', 'm7', 'm8', 'm9'])
    expect(afterNewer?.hasMoreNewerMessages).toBe(false)

    // With anchor m5 cached in detailsById, forced reload uses forward + after=m9.
    await useChatStore.getState().loadChatDetail(chatId, 'zyh', { force: true })
    expect(requestedUrls[2]).toContain('order=forward')
    expect(requestedUrls[2]).toContain('after=m9')

    // When user scrolls back to bottom (pinned: true), forced reload switches to order=reverse.
    saveChatScrollPosition(chatId, {
      pinned: true,
      anchorMessageId: null,
      anchorOffset: 0,
      scrollTop: 999,
      updatedAt: Date.now(),
    })
    await useChatStore.getState().loadChatDetail(chatId, 'zyh', { force: true })
    expect(requestedUrls[3]).toContain('order=reverse')
  })
})
