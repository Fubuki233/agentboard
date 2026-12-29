import { beforeEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { AcpChatSummary, ChatBackgroundTask } from '@shared/acp'
import { getChatBoardColumn, getChatStatusMeta } from '../lib/sessionBoard'
import {
  formatElapsedDuration,
  formatFullTimestamp,
  formatMessageTime,
  getTaskElapsedMs,
} from '../utils/time'
import ChatBackgroundTasksBar from '../components/chat/ChatBackgroundTasksBar'
import { useChatStore } from '../stores/chatStore'
import { useSessionStore } from '../stores/sessionStore'
import { useWorkspaceStore } from '../stores/workspaceStore'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: StatusBar } = await import('../components/StatusBar')
const { useBoardSummary } = await import('../hooks/useBoardSummary')

function makeChat(overrides: Partial<AcpChatSummary> & { id: string }): AcpChatSummary {
  return {
    systemUser: 'zyh',
    slot: 'default',
    agentId: 'agy',
    acpSessionId: null,
    cwd: '/shared/agentboard',
    title: overrides.id,
    pinned: false,
    archived: false,
    modeId: null,
    configOptions: [],
    modes: null,
    commands: [],
    liveStatus: 'idle',
    lastMessagePreview: null,
    createdAt: '2026-12-19T03:00:00.000Z',
    updatedAt: '2026-12-19T03:00:00.000Z',
    ...overrides,
  }
}

function textOf(node: ReactTestInstance): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : textOf(child)))
    .join('')
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
  useWorkspaceStore.setState({ view: 'terminal', panes: [] })
  useSessionStore.setState({ sessions: [], unreadSessionIds: [] })
  useChatStore.setState({
    chats: [],
    detailsById: {},
    liveTurns: {},
    unreadChatIds: [],
    selectedChatId: null,
  })
})

describe('unified 4-state ACP chat status', () => {
  test('classifies attention, running, background-only running, review, and idle accurately', () => {
    const waiting = makeChat({ id: 'c-wait', liveStatus: 'waiting' })
    const running = makeChat({ id: 'c-run', liveStatus: 'running' })
    const bgOnly = makeChat({ id: 'c-bg', liveStatus: 'idle', activeBackgroundTaskCount: 2 })
    const idle = makeChat({ id: 'c-idle', liveStatus: 'idle' })

    expect(getChatBoardColumn(waiting, undefined, false)).toBe('attention')
    expect(getChatBoardColumn(running, undefined, false)).toBe('running')
    // Background task running after main turn ended: review while unread, running once read
    expect(getChatBoardColumn(bgOnly, undefined, true)).toBe('review')
    expect(getChatBoardColumn(bgOnly, undefined, false)).toBe('running')
    expect(getChatStatusMeta(bgOnly, undefined, false)).toMatchObject({
      column: 'running',
      isBackgroundOnly: true,
      label: '后台运行中 (2)',
    })
    expect(getChatBoardColumn(idle, undefined, true)).toBe('review')
    expect(getChatBoardColumn(idle, undefined, false)).toBe('idle')
  })

  test('applyChatStatusUpdate updates status, background count, and clears stale liveTurns on idle', () => {
    const chat = makeChat({ id: 'c1', liveStatus: 'running' })
    useChatStore.setState({
      chats: [chat],
      liveTurns: { c1: { startedAt: 1, parts: [], waitingPermission: false } },
    })

    useChatStore.getState().applyChatStatusUpdate({
      chatId: 'c1',
      liveStatus: 'waiting',
      activeBackgroundTaskCount: 1,
    })
    expect(useChatStore.getState().chats[0]?.liveStatus).toBe('waiting')
    expect(useChatStore.getState().chats[0]?.activeBackgroundTaskCount).toBe(1)
    expect(useChatStore.getState().liveTurns.c1?.waitingPermission).toBe(true)

    useChatStore.getState().applyChatStatusUpdate({
      chatId: 'c1',
      liveStatus: 'idle',
      activeBackgroundTaskCount: undefined,
    })
    expect(useChatStore.getState().chats[0]?.liveStatus).toBe('idle')
    expect(useChatStore.getState().liveTurns.c1).toBeUndefined()
  })

  test('noteChatCompleted clears stale liveTurns when no stream is attached', () => {
    const chat = makeChat({ id: 'c2', liveStatus: 'running' })
    useChatStore.setState({
      chats: [chat],
      liveTurns: { c2: { startedAt: 1, parts: [], waitingPermission: false } },
      selectedChatId: null,
    })

    useChatStore.getState().noteChatCompleted('c2')
    expect(useChatStore.getState().liveTurns.c2).toBeUndefined()
    expect(useChatStore.getState().chats[0]?.liveStatus).toBe('idle')
    expect(useChatStore.getState().unreadChatIds).toContain('c2')
  })

  test('the board summary counts ACP chats alongside tmux sessions and the status bar jumps to attention ACP chats', () => {
    useChatStore.setState({
      chats: [
        makeChat({ id: 'c-att', title: 'Approve Deploy', liveStatus: 'waiting' }),
        makeChat({ id: 'c-run', liveStatus: 'running' }),
        makeChat({ id: 'c-bg', liveStatus: 'idle', activeBackgroundTaskCount: 2 }),
        makeChat({ id: 'c-rev', liveStatus: 'idle' }),
        makeChat({ id: 'c-idle', liveStatus: 'idle' }),
        makeChat({ id: 'c-arch', archived: true, liveStatus: 'running' }),
      ],
      unreadChatIds: ['c-rev'],
    })
    const onOpenChat = mock((_id: string) => {})
    let counts: Record<string, number> = {}
    function Probe() {
      counts = useBoardSummary([], null).counts
      return null
    }
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(
        <>
          <Probe />
          <StatusBar
            sessions={[]}
            selectedSessionId={null}
            onOpenSession={() => {}}
            onOpenChat={onOpenChat}
          />
        </>
      )
    })

    expect(counts).toEqual({ attention: 1, running: 2, review: 1, idle: 1 })

    const jumpBtn = renderer.root
      .findAllByType('button')
      .find((b) => textOf(b).includes('Approve Deploy'))
    expect(jumpBtn).toBeDefined()
    act(() => {
      jumpBtn!.props.onClick()
    })
    expect(onOpenChat).toHaveBeenCalledWith('c-att')

    act(() => {
      renderer.unmount()
    })
  })

  test('formats message completion timestamps for same-day, same-year, and prior-year dates', () => {
    const now = new Date(2026, 11, 19, 17, 45, 0)
    const today = new Date(2026, 11, 19, 9, 5, 32).toISOString()
    const yesterday = new Date(2026, 11, 18, 22, 14, 7).toISOString()
    const lastYear = new Date(2025, 0, 2, 8, 3, 9).toISOString()

    expect(formatMessageTime(today, now)).toBe('09:05')
    expect(formatMessageTime(yesterday, now)).toBe('12-18 22:14')
    expect(formatMessageTime(lastYear, now)).toBe('2025-01-02 08:03')
    expect(formatFullTimestamp(today)).toBe('2026-12-19 09:05:32')
  })
})

describe('subagent & background shell elapsed duration', () => {
  test('formats elapsed durations cleanly across seconds, minutes, and hours', () => {
    expect(formatElapsedDuration(0)).toBe('0s')
    expect(formatElapsedDuration(45_900)).toBe('45s')
    expect(formatElapsedDuration(125_000)).toBe('2m 05s')
    expect(formatElapsedDuration(3_840_000)).toBe('1h 04m')
  })

  test('computes running duration from startedAt and completed duration from usage or updatedAt', () => {
    const nowMs = Date.parse('2026-12-19T05:10:00.000Z')
    const runningShell: ChatBackgroundTask = {
      id: 'shell-1',
      kind: 'shell',
      name: '后台 Shell',
      description: 'npm run build',
      status: 'running',
      startedAt: '2026-12-19T05:07:55.000Z',
      updatedAt: '2026-12-19T05:08:00.000Z',
    }
    expect(getTaskElapsedMs(runningShell, nowMs)).toBe(125_000)

    const completedSubagent: ChatBackgroundTask = {
      id: 'sub-1',
      kind: 'subagent',
      name: 'QA Engineer',
      status: 'completed',
      startedAt: '2026-12-19T05:00:00.000Z',
      updatedAt: '2026-12-19T05:03:20.000Z',
    }
    expect(getTaskElapsedMs(completedSubagent, nowMs)).toBe(200_000)

    const withUsage: ChatBackgroundTask = {
      ...completedSubagent,
      usage: { totalTokens: 1000, toolUses: 3, durationMs: 42_000 },
    }
    expect(getTaskElapsedMs(withUsage, nowMs)).toBe(42_000)
  })

  test('ChatBackgroundTasksBar displays running duration on both subagent and shell pills', () => {
    const startedAt = new Date(Date.now() - 95_000).toISOString()
    const tasks: ChatBackgroundTask[] = [
      {
        id: 'sub-live',
        kind: 'subagent',
        name: 'Reviewer',
        status: 'running',
        startedAt,
        updatedAt: startedAt,
      },
      {
        id: 'shell-live',
        kind: 'shell',
        name: '后台 Shell',
        description: 'python3 train.py',
        status: 'running',
        startedAt,
        updatedAt: startedAt,
      },
    ]

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(
        <ChatBackgroundTasksBar
          chatId="chat-1"
          systemUser="zyh"
          tasks={tasks}
        />
      )
    })

    const subDur = renderer.root.findByProps({ 'data-testid': 'bg-task-duration-sub-live' })
    const shellDur = renderer.root.findByProps({ 'data-testid': 'bg-task-duration-shell-live' })
    expect(textOf(subDur)).toMatch(/^1m 3[456]s$/)
    expect(textOf(shellDur)).toMatch(/^1m 3[456]s$/)

    act(() => {
      renderer.unmount()
    })
  })

  test('formats message completion timestamps for same-day, same-year, and prior-year dates', () => {
    const now = new Date(2026, 11, 19, 17, 45, 0)
    const today = new Date(2026, 11, 19, 9, 5, 32).toISOString()
    const yesterday = new Date(2026, 11, 18, 22, 14, 7).toISOString()
    const lastYear = new Date(2025, 0, 2, 8, 3, 9).toISOString()

    expect(formatMessageTime(today, now)).toBe('09:05')
    expect(formatMessageTime(yesterday, now)).toBe('12-18 22:14')
    expect(formatMessageTime(lastYear, now)).toBe('2025-01-02 08:03')
    expect(formatFullTimestamp(today)).toBe('2026-12-19 09:05:32')
  })
})
