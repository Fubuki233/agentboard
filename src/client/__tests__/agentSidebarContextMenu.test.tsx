// Right-clicking a sidebar row opens its action menu at the cursor.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { AcpChatSummary } from '@shared/acp'
import type { Session } from '@shared/types'
import AgentSidebar from '../components/chat/AgentSidebar'
import { useChatStore } from '../stores/chatStore'

const globalAny = globalThis as typeof globalThis & {
  window?: Window & typeof globalThis
  document?: Document
}
const originalWindow = globalAny.window
const originalDocument = globalAny.document

function instanceText(node: TestRenderer.ReactTestInstance): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : instanceText(child)))
    .join('')
}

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
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Document
})

afterAll(() => {
  globalAny.window = originalWindow
  globalAny.document = originalDocument
})

const now = new Date().toISOString()

const chat: AcpChatSummary = {
  id: 'chat-1',
  systemUser: 'zyh',
  slot: null,
  agentId: 'claude',
  acpSessionId: null,
  cwd: '/work/project',
  title: 'Fix login bug',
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
} as AcpChatSummary

const session: Session = {
  id: 'term-1',
  name: 'dev-shell',
  tmuxWindow: 'agentboard:1',
  projectPath: '/work/terminal',
  status: 'waiting',
  lastActivity: now,
  createdAt: now,
  source: 'managed',
}

// An open menu left mounted would re-render during later test files, without a window.
let mounted: TestRenderer.ReactTestRenderer | null = null
afterEach(() => {
  act(() => mounted?.unmount())
  mounted = null
})

function renderSidebar() {
  useChatStore.setState({ chats: [chat], chatsLoaded: true })
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(
      <AgentSidebar
        systemUser="zyh"
        selectedChatId={null}
        onSelectChat={() => {}}
        onNewChat={() => {}}
        sessions={[session]}
        activeAgentSessions={[]}
        hibernatingSessions={[]}
        historySessions={[]}
        selectedSessionId={null}
        selectedHibernatingSessionId={null}
        onSelectSession={() => {}}
        onSelectHibernating={() => {}}
        onRenameSession={() => {}}
        onResumeSession={() => {}}
        onHibernateSession={() => {}}
        onKillSession={() => {}}
        onDuplicateSession={() => {}}
        onMoveToHistory={() => {}}
        onNewSession={() => {}}
        loading={false}
        error={null}
      />
    )
  })
  mounted = renderer
  return renderer
}

function rightClick(row: TestRenderer.ReactTestInstance, x: number, y: number) {
  let prevented = false
  act(() => {
    row.props.onContextMenu({
      clientX: x,
      clientY: y,
      preventDefault: () => {
        prevented = true
      },
    })
  })
  return prevented
}

describe('AgentSidebar row context menu', () => {
  test('right-clicking a chat row opens its menu at the cursor', () => {
    const renderer = renderSidebar()
    const row = renderer.root.findByProps({ 'data-testid': 'sidebar-chat-row-chat-1' })
    const endItems = () => row.findAllByProps({ 'data-testid': 'session-menu-end' })
    expect(endItems()).toHaveLength(0)

    expect(rightClick(row, 120, 300)).toBe(true)

    expect(endItems()).toHaveLength(1)
    const menu = row.findAll((node) => node.type === 'div' && node.props.style?.top === 300)[0]
    expect(menu?.props.style.left).toBe(120)
    expect(String(menu?.props.className)).toContain('fixed')
  })

  test('the menu stays inside the viewport near the bottom-right edge', () => {
    const renderer = renderSidebar()
    const row = renderer.root.findByProps({ 'data-testid': 'sidebar-chat-row-chat-1' })
    rightClick(row, 1020, 760)
    const menu = row.findAll((node) => node.type === 'div' && typeof node.props.style?.left === 'number')[0]
    expect(menu?.props.style.left).toBeLessThanOrEqual(1024 - 192 - 8)
    const items = row.findAllByProps({ role: 'menuitem' }).length
    expect(items).toBeGreaterThan(0)
    expect(menu?.props.style.top).toBeLessThanOrEqual(768 - items * 30 - 8)
  })

  test('right-clicking a terminal row opens the terminal menu', () => {
    const renderer = renderSidebar()
    const rows = renderer.root.findAll(
      (node) => node.type === 'div' && typeof node.props.onContextMenu === 'function' && instanceText(node).includes('dev-shell')
    )
    const row = rows[rows.length - 1]!
    rightClick(row, 80, 200)
    expect(row.findAllByProps({ 'data-testid': 'session-menu-duplicate' })).toHaveLength(1)
  })

  test('the ⋯ button still opens the menu under the row', () => {
    const renderer = renderSidebar()
    const row = renderer.root.findByProps({ 'data-testid': 'sidebar-chat-row-chat-1' })
    const button = row.findByProps({ 'aria-label': '操作 Fix login bug' })
    act(() => {
      button.props.onClick({ stopPropagation: () => {} })
    })
    expect(row.findAllByProps({ 'data-testid': 'session-menu-end' })).toHaveLength(1)
    const menu = row.findAll((node) => node.type === 'div' && String(node.props.className).includes('top-full'))
    expect(menu).toHaveLength(1)
  })
})
