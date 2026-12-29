import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import type { ReactElement } from 'react'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { AcpChatSummary } from '@shared/acp'
import type { MonitorHostState, Session, SystemMetrics } from '@shared/types'

await import('../i18n/index')
const { default: PhoneNextButton } = await import('../components/phone/PhoneNextButton')
const { default: PhoneMenuButton } = await import('../components/phone/PhoneMenuButton')
const { useChatStore } = await import('../stores/chatStore')
const { useSessionStore } = await import('../stores/sessionStore')
const { useWorkspaceStore } = await import('../stores/workspaceStore')
const { useHostMetricsStore } = await import('../stores/hostMetricsStore')

const session = (id: string): Session => ({
  id,
  name: id,
  tmuxWindow: `agentboard:${id}`,
  projectPath: '/tmp/project',
  status: 'permission',
  lastActivity: '2026-11-09T10:00:00.000Z',
  createdAt: '2026-11-09T09:00:00.000Z',
  source: 'managed',
})
const chat = (id: string) =>
  ({ id, title: id, liveStatus: 'waiting', archived: false }) as AcpChatSummary

const mounted: TestRenderer.ReactTestRenderer[] = []

function reset() {
  useWorkspaceStore.setState({ bottomTerminalOpen: false, activeBottomTerminalId: null })
  useSessionStore.setState({ unreadSessionIds: [] })
  useChatStore.setState({ chats: [], liveTurns: {}, unreadChatIds: [], selectedChatId: null })
  useHostMetricsStore.setState({ hosts: [], metrics: {}, samples: {} })
}
beforeAll(reset)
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
const find = (root: ReactTestInstance, testId: string) =>
  root.findAll((node) => typeof node.type === 'string' && node.props['data-testid'] === testId)
const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('')

function renderNext(sessions: Session[], selectedSessionId: string | null) {
  const onOpenSession = mock((_id: string) => {})
  const onOpenChat = mock((_id: string) => {})
  const root = render(
    <PhoneNextButton
      sessions={sessions}
      selectedSessionId={selectedSessionId}
      onOpenSession={onOpenSession}
      onOpenChat={onOpenChat}
    />
  )
  return { button: find(root, 'phone-next-attention')[0], onOpenSession, onOpenChat }
}

describe('PhoneNextButton', () => {
  test('counts what waits elsewhere and opens the first', () => {
    useChatStore.setState({ chats: [chat('c1'), chat('c2')], selectedChatId: 'c1' })
    const { button, onOpenSession, onOpenChat } = renderNext([session('s1'), session('s2')], 's1')
    expect(textOf(button!)).toBe('2')
    act(() => button!.props.onClick())
    expect(onOpenSession).toHaveBeenCalledWith('s2')
    expect(onOpenChat).not.toHaveBeenCalled()
  })

  test('opens a chat when no terminal waits, and is absent when only the one on screen does', () => {
    useChatStore.setState({ chats: [chat('c1')] })
    const { button, onOpenChat } = renderNext([], null)
    act(() => button!.props.onClick())
    expect(onOpenChat).toHaveBeenCalledWith('c1')

    useChatStore.setState({ selectedChatId: 'c1' })
    expect(renderNext([session('s1')], 's1').button).toBeUndefined()
  })
})

const HOST: MonitorHostState = { id: 'local', name: 'this-box', target: 'localhost', port: 0, source: 'local', status: 'ok' }
const sample = (percent: number): SystemMetrics => ({
  sampledAt: 1,
  cpu: { percent, cores: 4, load: [1, 1, 1] },
  memory: null,
  disks: [],
})

describe('PhoneMenuButton', () => {
  test.each([
    ['normal readings', HOST, 20, 0],
    ['a high reading', HOST, 96, 1],
    ['an offline machine', { ...HOST, status: 'error' as const }, 20, 1],
  ])('%s', (_label, host, percent, dots) => {
    useHostMetricsStore.setState({ hosts: [host], metrics: { local: sample(percent) } })
    const onClick = mock(() => {})
    const root = render(<PhoneMenuButton onClick={onClick} />)
    expect(find(root, 'phone-menu-dot')).toHaveLength(dots)
    act(() => find(root, 'phone-menu')[0]!.props.onClick())
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})
