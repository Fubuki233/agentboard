// A finished reply must show up even when the page never got the turn's `end` event.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import type { AcpChatSummary, ChatMessage } from '@shared/acp'
import { useChatStore } from '../stores/chatStore'

const originalFetch = globalThis.fetch
const OriginalEventSource = globalThis.EventSource

let seq = 0
let id = ''
let streams: Array<{ emit: (event: unknown) => void; fail: () => void; closed: boolean }> = []
let serverMessages: ChatMessage[] = []
let serverActiveTurn: unknown = null
let detailLoads = 0

const summary = (): AcpChatSummary => ({
  id,
  systemUser: 'alice',
  slot: 'default',
  agentId: 'claude',
  acpSessionId: 's-1',
  cwd: '/tmp/proj',
  title: 'chat',
  pinned: false,
  archived: false,
  modeId: null,
  configOptions: [],
  modes: null,
  commands: [],
  liveStatus: serverActiveTurn ? 'running' : 'idle',
  lastMessagePreview: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:40.000Z',
})

const message = (mid: string, role: 'user' | 'assistant', second: number): ChatMessage => ({
  id: mid,
  chatId: id,
  role,
  content: mid,
  createdAt: `2026-01-01T00:00:${second}.000Z`,
  parts: [{ type: 'text', id: `p-${mid}`, text: mid }],
})

const shown = () => useChatStore.getState().detailsById[id]?.messages.map((m) => m.id)
const live = () => useChatStore.getState().liveTurns[id]
const settle = (ms = 80) => new Promise((resolve) => setTimeout(resolve, ms))

beforeEach(() => {
  id = `chat-missed-${++seq}`
  streams = []
  detailLoads = 0
  serverActiveTurn = null
  serverMessages = [message('question', 'user', 10)]
  globalThis.EventSource = class {
    onmessage: ((ev: MessageEvent) => void) | null = null
    onerror: (() => void) | null = null
    record = {
      emit: (event: unknown) => this.onmessage?.({ data: JSON.stringify(event) } as MessageEvent),
      fail: () => this.onerror?.(),
      closed: false,
    }
    constructor() {
      streams.push(this.record)
    }
    close() {
      this.record.closed = true
    }
  } as unknown as typeof EventSource
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const isDetail = String(input).includes(`/api/chats/${id}`)
    if (isDetail) detailLoads += 1
    const body = isDetail
      ? { chat: { ...summary(), messages: serverMessages, activeTurn: serverActiveTurn } }
      : { chats: [summary()] }
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  useChatStore.setState({
    chats: [{ ...summary(), liveStatus: 'running' }],
    detailsById: { [id]: { ...summary(), liveStatus: 'running', messages: serverMessages, activeTurn: null } },
    liveTurns: { [id]: { startedAt: 1, parts: [], waitingPermission: false } },
    selectedChatId: id,
  })
})

afterEach(() => {
  useChatStore.setState({ chats: [], detailsById: {}, liveTurns: {}, selectedChatId: null })
  globalThis.fetch = originalFetch
  globalThis.EventSource = OriginalEventSource
})

const finishOnServer = () => {
  serverMessages = [...serverMessages, message('reply', 'assistant', 40)]
}

const idleStatus = () =>
  useChatStore.getState().applyChatStatusUpdate({
    chatId: id,
    liveStatus: 'idle',
    updatedAt: '2026-01-01T00:00:40.000Z',
  })

test('the chat list saying the turn is over brings the reply in', async () => {
  finishOnServer()
  await useChatStore.getState().loadChats({ systemUser: 'alice', slot: 'default' })
  await settle()
  expect(live()).toBeUndefined()
  expect(shown()).toEqual(['question', 'reply'])
})

test('an idle status without a stream brings the reply in', async () => {
  finishOnServer()
  idleStatus()
  await settle()
  expect(shown()).toEqual(['question', 'reply'])
})

test('an idle status replaces a stream that went silent', async () => {
  useChatStore.getState().attachStream(id, 'alice')
  streams[0]!.emit({ type: 'turn_start', chatId: id, startedAt: 100 })
  await settle()
  finishOnServer()
  idleStatus()
  await settle(1_700)
  expect(shown()).toEqual(['question', 'reply'])
  expect(live()).toBeUndefined()
  expect(streams[0]!.closed).toBe(true)
})

test('the chat list replaces a stream that went silent', async () => {
  useChatStore.getState().attachStream(id, 'alice')
  streams[0]!.emit({ type: 'turn_start', chatId: id, startedAt: 100 })
  await settle()
  finishOnServer()
  await useChatStore.getState().loadChats({ systemUser: 'alice', slot: 'default' })
  await settle(1_700)
  expect(shown()).toEqual(['question', 'reply'])
  expect(live()).toBeUndefined()
  expect(streams[0]!.closed).toBe(true)
})

test('an idle status followed by the normal end does not reload the chat', async () => {
  useChatStore.getState().attachStream(id, 'alice')
  streams[0]!.emit({ type: 'turn_start', chatId: id, startedAt: 100 })
  await settle()
  idleStatus()
  streams[0]!.emit({ type: 'end', message: message('reply', 'assistant', 40) })
  await settle(1_700)
  expect(shown()).toEqual(['question', 'reply'])
  expect(detailLoads).toBe(0)
})

test('reconnecting into the next turn brings in the reply of the turn before it', async () => {
  useChatStore.getState().attachStream(id, 'alice')
  streams[0]!.emit({ type: 'turn_start', chatId: id, startedAt: 100 })
  await settle()
  // The page reconnects after the reply ended and background work opened another turn.
  useChatStore.getState().attachStream(id, 'alice')
  finishOnServer()
  serverActiveTurn = { startedAt: 200, parts: [], waitingPermission: false }
  streams[1]!.emit({ type: 'turn_start', chatId: id, startedAt: 200 })
  await settle()
  expect(shown()).toEqual(['question', 'reply'])
  expect(live()?.startedAt).toBe(200)
})
