// Batch 2 client tests: turn outline & cross-page jump, per-turn deliverables card, and Diff Review tab.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { ChatMessage, ChatPart, ChatSessionProjection, ChatTurnDiffPayload } from '@shared/acp'

interface MockMonacoProps {
  value: string
  filePath: string
  readOnly?: boolean
  diffOriginalValue?: string | null
}

// Mock MonacoFilePreview (pulls in monaco-editor ?worker which needs Vite). Never mock react-dom.
mock.module('../components/MonacoFilePreview', () => ({
  default: (props: MockMonacoProps) => (
    <pre
      data-testid={props.diffOriginalValue != null ? 'mock-monaco-diff' : 'mock-monaco'}
      data-path={props.filePath}
      data-readonly={props.readOnly ? 'true' : 'false'}
      data-diff-original={props.diffOriginalValue ?? undefined}
    >
      {props.value}
    </pre>
  ),
}))

import { useRef } from 'react'
import {
  JUMP_CHAT_MESSAGE_EVENT,
  OPEN_DIFF_REVIEW_EVENT,
  dispatchJumpChatMessage,
  jumpToChatMessage,
  type DiffReviewRequest,
} from '../lib/chatNavigation'
import {
  capTerminalPanes,
  diffReviewPanelId,
  isDiffReviewPanelId,
  isToolPanelId,
  keepPanes,
  parseDiffReviewPanelId,
  terminalPaneCount,
} from '../lib/filePanels'
import { extractTurnDeliverables } from '../lib/turnDeliverables'
import { useMessageWindow, type MessageWindow } from '../hooks/useMessageWindow'
import PinnedPrompt from '../components/chat/PinnedPrompt'
import ChatPartsView from '../components/chat/ChatPartsView'
import { DiffReviewContent } from '../components/DiffReviewPanel'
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

function textOf(node: ReactTestInstance): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : textOf(child)))
    .join('')
}

const activeTimers = new Set<ReturnType<typeof setTimeout>>()

function makeEventWindow() {
  const target = new EventTarget()
  return {
    innerWidth: 1280,
    innerHeight: 800,
    setTimeout: ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const id = originalSetTimeout(() => {
        activeTimers.delete(id)
        fn(...args)
      }, ms)
      activeTimers.add(id)
      return id
    }) as unknown as typeof globalThis.setTimeout,
    clearTimeout: ((id: ReturnType<typeof setTimeout>) => {
      activeTimers.delete(id)
      globalThis.clearTimeout(id)
    }) as unknown as typeof globalThis.clearTimeout,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
  } as unknown as Window & typeof globalThis
}

let storeSnapshot: ReturnType<typeof useChatStore.getState>
const mounted: TestRenderer.ReactTestRenderer[] = []

beforeAll(() => {
  globalAny.window = makeEventWindow()
  globalAny.document = {
    visibilityState: 'visible',
    body: {
      nodeType: 1,
      tagName: 'BODY',
      children: [],
      createNodeMock: () => ({
        focus: () => {},
        contains: () => false,
        getBoundingClientRect: () => ({ width: 200, height: 300, top: 0, left: 0, right: 200, bottom: 300 }),
      }),
    } as unknown as HTMLElement,
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Document
})

afterAll(async () => {
  await wait(50)
  globalAny.window = originalWindow
  globalAny.document = originalDocument
})

beforeEach(() => {
  storeSnapshot = useChatStore.getState()
  globalAny.window = makeEventWindow()
})

afterEach(() => {
  for (const id of activeTimers.values()) globalThis.clearTimeout(id)
  activeTimers.clear()
  globalThis.fetch = originalFetch
  for (const r of mounted.splice(0)) {
    act(() => {
      r.unmount()
    })
  }
  useChatStore.setState(storeSnapshot, true)
})

function makeMsg(i: number, chatId: string, content = `msg-${i}`): ChatMessage {
  return {
    id: `${chatId}-m${i}`,
    chatId,
    role: i % 2 === 0 ? 'user' : 'assistant',
    content,
    parts: [{ type: 'text', id: `p-${i}`, text: content }],
    createdAt: new Date(2026, 0, 1, 0, 0, i).toISOString(),
  }
}

describe('Whole-session turn outline & cross-page jump', () => {
  test('T7 [AC-2a]: useMessageWindow mounts target messageId immediately on JUMP_CHAT_MESSAGE_EVENT for matching chatId', async () => {
    const chatId = 'chat-jump-1'
    const messages = Array.from({ length: 80 }, (_, i) => makeMsg(i, chatId, 'x'.repeat(80)))
    let latest: MessageWindow | null = null

    function Harness() {
      const scrollRef = useRef<HTMLElement | null>({
        scrollTop: 900,
        clientHeight: 600,
        scrollHeight: 8000,
        querySelector: () => null,
      } as unknown as HTMLElement)
      latest = useMessageWindow({ chatId, messages, scrollRef })
      return <div data-mounted-count={latest.mounted.length} />
    }

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<Harness />)
    })
    mounted.push(renderer)

    expect(latest!.mounted.some((m) => m.id === `${chatId}-m0`)).toBe(false)

    // Event for another chat does nothing.
    act(() => {
      dispatchJumpChatMessage({ chatId: 'other-chat', messageId: `${chatId}-m0` })
    })
    expect(latest!.mounted.some((m) => m.id === `${chatId}-m0`)).toBe(false)

    // Event for current chat mounts m0 immediately.
    act(() => {
      dispatchJumpChatMessage({ chatId, messageId: `${chatId}-m0` })
    })
    expect(latest!.mounted.some((m) => m.id === `${chatId}-m0`)).toBe(true)
  })

  test('T8 [AC-2b]: jumpToChatMessage loads older pages via loadOlderMessages and dispatches JUMP_CHAT_MESSAGE_EVENT', async () => {
    const chatId = 'chat-cross-page'
    const page3 = [makeMsg(4, chatId), makeMsg(5, chatId)]
    const page2 = [makeMsg(2, chatId), makeMsg(3, chatId)]
    const page1 = [makeMsg(0, chatId), makeMsg(1, chatId)]

    let currentMessages = [...page3]
    let hasMore = true
    let loads = 0

    const loadOlderMessages = mock(async () => {
      loads += 1
      if (loads === 1) {
        currentMessages = [...page2, ...currentMessages]
      } else {
        currentMessages = [...page1, ...currentMessages]
        hasMore = false
      }
    })

    const received: Array<{ chatId: string; messageId: string }> = []
    const listener = (event: Event) => {
      received.push((event as CustomEvent<{ chatId: string; messageId: string }>).detail)
    }
    globalAny.window!.addEventListener(JUMP_CHAT_MESSAGE_EVENT, listener)

    const ok = await jumpToChatMessage({
      chatId,
      messageId: `${chatId}-m0`,
      systemUser: 'zyh',
      storeAdapter: {
        getState: () => ({
          detailsById: {
            [chatId]: { messages: currentMessages, hasMoreMessages: hasMore },
          },
          loadOlderMessages,
        }),
      },
    })

    globalAny.window!.removeEventListener(JUMP_CHAT_MESSAGE_EVENT, listener)
    expect(ok).toBe(true)
    expect(loads).toBe(2)
    expect(received).toEqual([{ chatId, messageId: `${chatId}-m0` }])
  })

  test('T9 [AC-2c]: PinnedPrompt + TurnOutlinePopover displays whole-session turns without middot and triggers jump & Diff Review', async () => {
    const chatId = 'chat-outline'
    const messages = [makeMsg(2, chatId, 'Second page prompt'), makeMsg(3, chatId, 'Second reply')]
    const projection: ChatSessionProjection = {
      chatId,
      version: 2,
      totalMessages: 4,
      turnCount: 2,
      turns: [
        {
          turnIndex: 1,
          userMessageId: `${chatId}-m0`,
          assistantMessageId: `${chatId}-m1`,
          promptPreview: 'First historical turn',
          createdAt: '2026-01-01T00:00:00.000Z',
          completedAt: '2026-01-01T00:00:05.000Z',
          seconds: 5,
          status: 'completed',
          toolCount: 1,
          modifiedFiles: [
            { path: '/work/demo/a.ts', added: 3, removed: 1, status: 'modified', edits: 1 },
          ],
          outputPaths: ['/work/demo/a.ts'],
        },
        {
          turnIndex: 2,
          userMessageId: `${chatId}-m2`,
          assistantMessageId: `${chatId}-m3`,
          promptPreview: 'Second page prompt',
          createdAt: '2026-01-01T00:00:10.000Z',
          completedAt: '2026-01-01T00:00:12.000Z',
          seconds: 2,
          status: 'completed',
          toolCount: 0,
          modifiedFiles: [],
          outputPaths: [],
        },
      ],
      deliverables: [{ path: '/work/demo/a.ts', added: 3, removed: 1, status: 'modified', edits: 1 }],
    }

    const loadOlderMessages = mock(async () => {
      const older = [makeMsg(0, chatId, 'First historical turn'), makeMsg(1, chatId, 'First reply')]
      const cur = useChatStore.getState().detailsById[chatId]!
      useChatStore.setState({
        detailsById: {
          [chatId]: { ...cur, messages: [...older, ...cur.messages], hasMoreMessages: false },
        },
      })
    })

    useChatStore.setState({
      chats: [
        {
          id: chatId,
          systemUser: 'zyh',
          slot: null,
          agentId: 'claude',
          acpSessionId: 'acp-1',
          cwd: '/work/demo',
          title: 'Outline chat',
          pinned: false,
          archived: false,
          modeId: null,
          configOptions: [],
          modes: null,
          commands: [],
          liveStatus: 'idle',
          lastMessagePreview: null,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:12.000Z',
        },
      ],
      detailsById: {
        [chatId]: {
          id: chatId,
          systemUser: 'zyh',
          slot: null,
          agentId: 'claude',
          acpSessionId: 'acp-1',
          cwd: '/work/demo',
          title: 'Outline chat',
          pinned: false,
          archived: false,
          modeId: null,
          configOptions: [],
          modes: null,
          commands: [],
          liveStatus: 'idle',
          lastMessagePreview: null,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:12.000Z',
          messages,
          hasMoreMessages: true,
          activeTurn: null,
        },
      },
      loadOlderMessages: loadOlderMessages as never,
    })

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes(`/api/chats/${chatId}/projection`)) {
        return new Response(JSON.stringify({ projection }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('{}', { status: 404 })
    }) as unknown as typeof fetch

    function Harness() {
      const scrollRef = useRef<HTMLElement | null>({
        querySelector: () => ({ scrollIntoView: () => {} }),
      } as unknown as HTMLElement)
      return <PinnedPrompt scrollRef={scrollRef} messages={messages} />
    }

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<Harness />)
    })
    mounted.push(renderer)

    const toggleBtn = renderer.root.findByProps({ 'data-testid': 'turn-outline-toggle' })
    await act(async () => {
      toggleBtn.props.onClick()
      await wait(10)
    })

    const popover = renderer.root.findByProps({ 'data-testid': 'turn-outline-popover' })
    const renderedText = textOf(popover)
    expect(renderedText).not.toMatch(/[·•・]/)
    expect(renderedText).toContain('First historical turn')
    expect(renderedText).toContain('Second page prompt')

    const items = renderer.root.findAllByProps({ 'data-testid': 'turn-outline-item' })
    expect(items).toHaveLength(2)

    // Clicking turn 1 Diff Review button dispatches OPEN_DIFF_REVIEW_EVENT.
    const diffEvents: DiffReviewRequest[] = []
    const onDiff = (e: Event) => diffEvents.push((e as CustomEvent<DiffReviewRequest>).detail)
    globalAny.window!.addEventListener(OPEN_DIFF_REVIEW_EVENT, onDiff)

    const diffBtn = renderer.root.findByProps({ 'data-testid': 'turn-outline-diff-btn' })
    act(() => {
      diffBtn.props.onClick({ stopPropagation: () => {} })
    })
    globalAny.window!.removeEventListener(OPEN_DIFF_REVIEW_EVENT, onDiff)
    expect(diffEvents).toHaveLength(1)
    expect(diffEvents[0]).toMatchObject({
      chatId,
      messageId: `${chatId}-m1`,
      turnIndex: 1,
    })

    // Reopen outline and click turn 1 item -> loads older page and dispatches jump event.
    await act(async () => {
      renderer.root.findByProps({ 'data-testid': 'turn-outline-toggle' }).props.onClick()
      await wait(10)
    })
    const jumpEvents: Array<{ chatId: string; messageId: string }> = []
    const onJump = (e: Event) =>
      jumpEvents.push((e as CustomEvent<{ chatId: string; messageId: string }>).detail)
    globalAny.window!.addEventListener(JUMP_CHAT_MESSAGE_EVENT, onJump)

    await act(async () => {
      renderer.root.findAllByProps({ 'data-testid': 'turn-outline-item' })[0]!.props.onClick()
      await wait(10)
    })
    globalAny.window!.removeEventListener(JUMP_CHAT_MESSAGE_EVENT, onJump)

    expect(loadOlderMessages).toHaveBeenCalledTimes(1)
    expect(jumpEvents).toEqual([{ chatId, messageId: `${chatId}-m0` }])
  })
})

describe('Per-turn deliverables card, filePanels, and Diff Review panel', () => {
  test('T10 [AC-3a]: extractTurnDeliverables merges repeated diffs, totals lines, and deduplicates outputs.paths', () => {
    const parts: ChatPart[] = [
      {
        type: 'tool',
        id: 't1',
        title: 'Edit foo.ts',
        status: 'completed',
        diffs: [{ path: '/work/foo.ts', oldText: 'a\nb', newText: 'a\nx' }],
      },
      {
        type: 'tool',
        id: 't2',
        title: 'Edit foo.ts again and create bar.ts',
        status: 'completed',
        diffs: [
          { path: '/work/foo.ts', oldText: 'a\nx', newText: 'a\nx\ny' },
          { path: '/work/bar.ts', oldText: '', newText: 'hello\nworld' },
        ],
      },
      {
        type: 'outputs',
        id: 'o1',
        paths: ['/work/foo.ts', '/work/extra.md', '/work/extra.md'],
      },
    ]

    const result = extractTurnDeliverables(parts)
    expect(result.allPaths).toEqual(['/work/foo.ts', '/work/bar.ts', '/work/extra.md'])
    expect(result.extraPaths).toEqual(['/work/extra.md'])
    expect(result.totalAdded).toBe(4) // foo: +2, bar: +2
    expect(result.totalRemoved).toBe(1) // foo: -1, bar: -0
    expect(result.files).toEqual([
      {
        path: '/work/foo.ts',
        oldText: 'a\nb',
        newText: 'a\nx\ny',
        added: 2,
        removed: 1,
        status: 'modified',
        edits: 2,
      },
      {
        path: '/work/bar.ts',
        oldText: '',
        newText: 'hello\nworld',
        added: 2,
        removed: 0,
        status: 'added',
        edits: 1,
      },
    ])
  })

  test('T11 [AC-3b]: ChatPartsView renders TurnDeliverablesCard once at turn end without bare outputs chips and dispatches OPEN_DIFF_REVIEW_EVENT', () => {
    const onOpenFile = mock((_path: string) => {})
    const parts: ChatPart[] = [
      { type: 'text', id: 'txt', text: 'Updated files.' },
      {
        type: 'tool',
        id: 'tool-1',
        title: 'Edit a.ts',
        status: 'completed',
        diffs: [{ path: '/work/demo/a.ts', oldText: 'old', newText: 'new\nline2' }],
      },
      { type: 'outputs', id: 'out-1', paths: ['/work/demo/a.ts', '/work/demo/out.txt'] },
    ]

    useChatStore.setState({
      selectedChatId: 'c1',
      chats: [
        {
          id: 'c1',
          systemUser: 'zyh',
          slot: null,
          agentId: 'claude',
          acpSessionId: null,
          cwd: '/work/demo',
          title: 'c1',
          pinned: false,
          archived: false,
          modeId: null,
          configOptions: [],
          modes: null,
          commands: [],
          liveStatus: 'idle',
          lastMessagePreview: null,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<ChatPartsView parts={parts} onOpenFile={onOpenFile} />)
    })
    mounted.push(renderer)

    const cards = renderer.root.findAllByProps({ 'data-testid': 'turn-deliverables-card' })
    expect(cards).toHaveLength(1)
    // No bare legacy "产出文件" block outside TurnDeliverablesCard.
    expect(textOf(renderer.root)).not.toContain('产出文件')

    // Click file button inside deliverables card -> calls onOpenFile.
    const fileButtons = cards[0]!.findAll((node) => node.type === 'button' && node.props.title === '/work/demo/out.txt')
    expect(fileButtons).toHaveLength(1)
    act(() => {
      fileButtons[0]!.props.onClick()
    })
    expect(onOpenFile).toHaveBeenCalledWith('/work/demo/out.txt')

    // Click Diff Review button -> dispatches OPEN_DIFF_REVIEW_EVENT.
    const events: DiffReviewRequest[] = []
    const onOpen = (e: Event) => events.push((e as CustomEvent<DiffReviewRequest>).detail)
    globalAny.window!.addEventListener(OPEN_DIFF_REVIEW_EVENT, onOpen)

    const diffBtn = renderer.root.findByProps({ 'data-testid': 'turn-diff-review-btn' })
    act(() => {
      diffBtn.props.onClick({ currentTarget: {} })
    })
    globalAny.window!.removeEventListener(OPEN_DIFF_REVIEW_EVENT, onOpen)

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      chatId: 'c1',
      cwd: '/work/demo',
      outputPaths: ['/work/demo/a.ts', '/work/demo/out.txt'],
    })
  })

  test('T12 [AC-3c]: filePanels supports diffReviewPanelId round-trip, tool classification, and keepPanes retention', () => {
    const id = diffReviewPanelId('chat:abc', 'turn/1:"special"')
    expect(isDiffReviewPanelId(id)).toBe(true)
    expect(parseDiffReviewPanelId(id)).toEqual({ chatId: 'chat:abc', turnKey: 'turn/1:"special"' })
    expect(parseDiffReviewPanelId('diff-review:bad')).toBeNull()
    expect(isDiffReviewPanelId('chat:abc')).toBe(false)

    expect(isToolPanelId(id)).toBe(true)
    expect(terminalPaneCount(['t0', id, 't1'])).toBe(2)
    expect(keepPanes(['t0', id, 'dead-term'], new Set(['t0']))).toEqual(['t0', id])
    expect(capTerminalPanes(['t0', id, 't1'])).toEqual(['t0', id, 't1'])
  })

  test('T13 [AC-3d]: DiffReviewContent fetches uncompacted /diffs, switches files, updates Monaco diff props, and opens file in editor', async () => {
    const payload: ChatTurnDiffPayload = {
      chatId: 'c-diff',
      messageId: 'm-assist',
      turnIndex: 3,
      promptPreview: 'Fix auth & routes',
      files: [
        {
          path: '/work/demo/src/a.ts',
          oldText: 'const a = 1',
          newText: 'const a = 2\nconst b = 3',
          added: 2,
          removed: 1,
          status: 'modified',
          edits: 1,
        },
        {
          path: '/work/demo/src/b.ts',
          oldText: '',
          newText: 'export const ok = true',
          added: 1,
          removed: 0,
          status: 'added',
          edits: 1,
        },
      ],
      outputPaths: ['/work/demo/src/a.ts', '/work/demo/src/b.ts'],
    }

    let fetchedUrl = ''
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      fetchedUrl = String(input)
      return new Response(JSON.stringify({ diff: payload }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const onOpenFile = mock((_p: string) => {})
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <DiffReviewContent
          chatId="c-diff"
          systemUser="zyh"
          cwd="/work/demo"
          messageId="m-assist"
          onOpenFile={onOpenFile}
        />
      )
      await wait(25)
    })
    mounted.push(renderer)

    expect(fetchedUrl).toContain('/api/chats/c-diff/turns/m-assist/diffs')
    expect(fetchedUrl).toContain('systemUser=zyh')

    let monaco = renderer.root.findByProps({ 'data-testid': 'mock-monaco-diff' })
    expect(monaco.props['data-path']).toBe('/work/demo/src/a.ts')
    expect(monaco.props['data-diff-original']).toBe('const a = 1')
    expect(textOf(monaco)).toBe('const a = 2\nconst b = 3')

    // Switch to second file in file list.
    const fileItems = renderer.root.findAllByProps({ 'data-testid': 'diff-review-file-item' })
    expect(fileItems).toHaveLength(2)
    await act(async () => {
      fileItems[1]!.props.onClick()
      await wait(10)
    })

    monaco = renderer.root.findByProps({ 'data-testid': 'mock-monaco-diff' })
    expect(monaco.props['data-path']).toBe('/work/demo/src/b.ts')
    expect(monaco.props['data-diff-original']).toBe('')
    expect(textOf(monaco)).toBe('export const ok = true')

    // Open active file in editor.
    act(() => {
      renderer.root.findByProps({ 'data-testid': 'diff-review-open-file' }).props.onClick()
    })
    expect(onOpenFile).toHaveBeenCalledWith('/work/demo/src/b.ts')
  })

  test('T14 [AC-3e]: DiffReviewContent falls back to inline diffs when /diffs fetch fails', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })) as unknown as typeof fetch

    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <DiffReviewContent
          chatId="c-fallback"
          systemUser="zyh"
          cwd="/work/demo"
          messageId="m-live"
          inlineDiffs={[
            {
              path: '/work/demo/inline.ts',
              oldText: 'before',
              newText: 'after',
              added: 1,
              removed: 1,
              status: 'modified',
              edits: 1,
            },
          ]}
          inlineOutputPaths={['/work/demo/inline.ts']}
        />
      )
      await wait(25)
    })
    mounted.push(renderer)

    const monaco = renderer.root.findByProps({ 'data-testid': 'mock-monaco-diff' })
    expect(monaco.props['data-path']).toBe('/work/demo/inline.ts')
    expect(monaco.props['data-diff-original']).toBe('before')
    expect(textOf(monaco)).toBe('after')
  })
})
