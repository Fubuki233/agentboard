import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import type { ReactElement } from 'react'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { AcpChatSummary } from '@shared/acp'
import type { MonitorHostState, Session, SystemMetrics } from '@shared/types'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: StatusBar } = await import('../components/StatusBar')
const { default: DesktopSidebar } = await import('../components/DesktopSidebar')
const { useWorkspaceStore } = await import('../stores/workspaceStore')
const { useSessionStore } = await import('../stores/sessionStore')
const { useChatStore } = await import('../stores/chatStore')
const { useHostMetricsStore } = await import('../stores/hostMetricsStore')
const { useMonitorPrefsStore, DEFAULT_MONITOR_PREFS } = await import('../stores/monitorPrefsStore')

function makeSession(id: string, status: Session['status']): Session {
  return {
    id,
    name: id,
    tmuxWindow: `agentboard:${id}`,
    projectPath: '/tmp/project',
    status,
    lastActivity: '2026-11-09T10:00:00.000Z',
    createdAt: '2026-11-09T09:00:00.000Z',
    source: 'managed',
  }
}

function makeChat(id: string, liveStatus: AcpChatSummary['liveStatus']): AcpChatSummary {
  return {
    id,
    systemUser: 'zyh',
    slot: 'default',
    agentId: 'agy',
    acpSessionId: null,
    cwd: '/tmp/project',
    title: `chat ${id}`,
    pinned: false,
    archived: false,
    modeId: null,
    configOptions: [],
    modes: null,
    commands: [],
    liveStatus,
    lastMessagePreview: null,
    createdAt: '2026-12-19T03:00:00.000Z',
    updatedAt: '2026-12-19T03:00:00.000Z',
  }
}

const HOST: MonitorHostState = { id: 'local', name: 'this-box', target: 'localhost', port: 0, source: 'local', status: 'ok' }
const SAMPLE: SystemMetrics = {
  sampledAt: 1,
  cpu: { percent: 42, cores: 4, load: [1, 1, 1] },
  memory: { totalBytes: 100, usedBytes: 63, availableBytes: 37, cacheBytes: 0, swapTotalBytes: 0, swapUsedBytes: 0 },
  disks: [],
}

const mounted: TestRenderer.ReactTestRenderer[] = []

function reset() {
  useWorkspaceStore.setState({ sidebarView: 'sessions', sidebarCollapsed: false, bottomTerminalOpen: false, activeBottomTerminalId: null })
  useSessionStore.setState({ unreadSessionIds: [] })
  useChatStore.setState({ chats: [], liveTurns: {}, unreadChatIds: [], selectedChatId: null })
  useHostMetricsStore.setState({ hosts: [], metrics: {}, samples: {} })
  useMonitorPrefsStore.setState(DEFAULT_MONITOR_PREFS)
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
beforeEach(reset)
afterEach(() => {
  for (const renderer of mounted.splice(0)) act(() => renderer.unmount())
})
afterAll(reset)

function render(element: ReactElement): ReactTestInstance {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(element)
  })
  mounted.push(renderer)
  return renderer.root
}

function textOf(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('')
}

const hostNodes = (root: ReactTestInstance, testId: string) =>
  root.findAll((node) => typeof node.type === 'string' && node.props['data-testid'] === testId)

function renderBar(sessions: Session[], selectedSessionId: string | null = null) {
  const onOpenSession = mock((_id: string) => {})
  const onOpenChat = mock((_id: string) => {})
  const root = render(
    <StatusBar
      sessions={sessions}
      selectedSessionId={selectedSessionId}
      onOpenSession={onOpenSession}
      onOpenChat={onOpenChat}
    />
  )
  return { root, onOpenSession, onOpenChat, next: () => hostNodes(root, 'status-next-attention')[0] }
}

describe('StatusBar next target', () => {
  test('names the first waiting session other than the selected one and opens it', () => {
    useChatStore.setState({ chats: [makeChat('c1', 'waiting')] })
    const sessions = [makeSession('s1', 'permission'), makeSession('s2', 'permission')]
    const { next, onOpenSession, onOpenChat } = renderBar(sessions, 's1')
    expect(textOf(next()!)).toBe('Next waiting on you: s2')
    act(() => next()!.props.onClick())
    expect(onOpenSession).toHaveBeenCalledWith('s2')
    expect(onOpenChat).not.toHaveBeenCalled()
  })

  test('falls back to a waiting chat that is not selected', () => {
    useChatStore.setState({
      chats: [makeChat('c1', 'waiting'), makeChat('c2', 'waiting')],
      selectedChatId: 'c1',
    })
    const { next, onOpenSession, onOpenChat } = renderBar([makeSession('s1', 'permission')], 's1')
    expect(textOf(next()!)).toBe('Next waiting on you: chat c2')
    act(() => next()!.props.onClick())
    expect(onOpenChat).toHaveBeenCalledWith('c2')
    expect(onOpenSession).not.toHaveBeenCalled()
  })

  test('skips the terminal already open in the bottom panel', () => {
    useWorkspaceStore.setState({ bottomTerminalOpen: true, activeBottomTerminalId: 's1' })
    const { next } = renderBar([makeSession('s1', 'permission'), makeSession('s2', 'permission')])
    expect(textOf(next()!)).toBe('Next waiting on you: s2')
  })

  test('is absent when nothing waits', () => {
    useChatStore.setState({ chats: [makeChat('c1', 'running')] })
    expect(renderBar([makeSession('s1', 'working')]).next()).toBeUndefined()
  })
})

describe('session counts in the sidebar header', () => {
  test('counts sessions per column', () => {
    const root = render(
      <DesktopSidebar
        sessions={[makeSession('s1', 'permission'), makeSession('s2', 'working'), makeSession('s3', 'working')]}
        selectedSessionId={null}
        sessionList={null}
        explorerSession={null}
        systemUser="zyh"
        canEmbedPreview={false}
        onSelectSession={() => {}}
        onOpenSettings={() => {}}
        account={{ connectionStatus: 'connected', userName: 'operator', tailscaleIp: null }}
      />
    )
    const counts = hostNodes(root, 'session-counts')[0]!
      .findAll((node) => node.type === 'span' && typeof node.props.title === 'string')
      .map((node) => textOf(node))
    expect(counts).toEqual(['Needs you1', 'Running2', 'To review0', 'Idle0'])
  })
})

describe('StatusBar machines', () => {
  test('shows cpu and memory, and a click opens that machine in the monitor', () => {
    useHostMetricsStore.setState({ hosts: [HOST], metrics: { local: SAMPLE } })
    useWorkspaceStore.setState({ sidebarCollapsed: true })
    const { root } = renderBar([])
    const item = hostNodes(root, 'status-host-local')[0]!
    expect(textOf(hostNodes(item, 'status-metric-cpu')[0]!)).toBe('42%')
    expect(textOf(hostNodes(item, 'status-metric-ram')[0]!)).toBe('63%')

    act(() => item.props.onClick())
    expect(useMonitorPrefsStore.getState()).toMatchObject({ layout: 'chart', chartHostId: 'local' })
    expect(useWorkspaceStore.getState()).toMatchObject({ sidebarView: 'monitor', sidebarCollapsed: false })
  })

  test('an offline machine shows the offline text instead of values', () => {
    useHostMetricsStore.setState({ hosts: [{ ...HOST, status: 'error' }], metrics: { local: SAMPLE } })
    const item = hostNodes(renderBar([]).root, 'status-host-local')[0]!
    expect(textOf(item)).toContain(i18n.t('workspace.monitor.status.error'))
    expect(hostNodes(item, 'status-metric-cpu')).toHaveLength(0)
  })
})
