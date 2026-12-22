import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { Session } from '@shared/types'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: TerminalTab } = await import('../components/TerminalTab')
const { WorkspaceContext } = await import('../components/workspaceContext')
const { useSessionStore } = await import('../stores/sessionStore')

const SESSION_ID = 'tab-1'

const session: Session = {
  id: SESSION_ID,
  name: 'tab',
  tmuxWindow: `agentboard:${SESSION_ID}`,
  projectPath: '/tmp/tab',
  status: 'waiting',
  lastActivity: '2026-11-09T10:00:00.000Z',
  createdAt: '2026-11-09T09:00:00.000Z',
  source: 'managed',
}

const actions = {
  selectedSessionId: null,
  systemUser: '',
  explorerSession: null,
  newSessionPage: { onOpenChat: () => {}, onCreateTerminal: () => {}, onOpenAdvancedTerminal: () => {} },
  hibernatingSessions: [],
  onRename: () => {},
  onHibernate: () => {},
  onKill: () => {},
  onResume: () => {},
  onMoveToHistory: () => {},
  onNewSession: () => {},
}

type TabProps = Parameters<typeof TerminalTab>[0]
type VisibilityListener = (event: { isVisible: boolean }) => void

/**
 * Dockview panel api as the tab reads it: `isVisible` plus `onDidVisibilityChange`.
 * `setVisible` simulates the tab being shown or hidden in its group.
 */
function fakePanelProps(isVisible: boolean) {
  const listeners = new Set<VisibilityListener>()
  const api = {
    isVisible,
    isMaximized: () => false,
    onDidVisibilityChange: (listener: VisibilityListener) => {
      listeners.add(listener)
      return { dispose: () => listeners.delete(listener) }
    },
  }
  const containerApi = {
    onDidMaximizedGroupChange: () => ({ dispose: () => {} }),
  }
  const params = { sessionId: SESSION_ID, kind: 'live', preview: false }
  const setVisible = (visible: boolean) => {
    api.isVisible = visible
    for (const listener of listeners) listener({ isVisible: visible })
  }
  const props = { api, containerApi, params } as unknown as TabProps
  return { props, setVisible }
}

const globalAny = globalThis as Record<string, unknown>
const originalWindow = globalAny.window

beforeAll(async () => {
  await i18n.changeLanguage('en')
  // TerminalTab schedules the pulse through window.setTimeout.
  globalAny.window = {
    setTimeout: (callback: () => void, delay: number) => setTimeout(callback, delay),
    clearTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  }
})

afterAll(() => {
  globalAny.window = originalWindow
})

beforeEach(() => {
  useSessionStore.setState({ sessions: [session], unreadSessionIds: [] })
})

const mounted: TestRenderer.ReactTestRenderer[] = []
afterEach(() => {
  for (const renderer of mounted.splice(0)) {
    act(() => {
      renderer.unmount()
    })
  }
})

function renderTab(isVisible: boolean) {
  const panel = fakePanelProps(isVisible)
  let renderer: TestRenderer.ReactTestRenderer | undefined
  act(() => {
    renderer = TestRenderer.create(
      <WorkspaceContext.Provider value={actions}>
        <TerminalTab {...panel.props} />
      </WorkspaceContext.Provider>
    )
  })
  mounted.push(renderer!)
  return { renderer: renderer!, setVisible: (visible: boolean) => act(() => panel.setVisible(visible)) }
}

function hasClass(root: ReactTestInstance, name: string): boolean {
  return root.findAll((node) => typeof node.props.className === 'string' && node.props.className.split(/\s+/).includes(name)).length > 0
}

describe('TerminalTab done state', () => {
  test('an unread session in a hidden tab gets ab-tab-done', () => {
    useSessionStore.setState({ unreadSessionIds: [SESSION_ID] })
    const { renderer } = renderTab(false)
    expect(hasClass(renderer.root, 'ab-tab-done')).toBe(true)
  })

  test('an unread session in the visible tab does not get ab-tab-done', () => {
    useSessionStore.setState({ unreadSessionIds: [SESSION_ID] })
    const { renderer } = renderTab(true)
    expect(hasClass(renderer.root, 'ab-tab-done')).toBe(false)
  })

  test('a read session in a hidden tab does not get ab-tab-done', () => {
    const { renderer } = renderTab(false)
    expect(hasClass(renderer.root, 'ab-tab-done')).toBe(false)
  })

  test('showing the tab clears ab-tab-done', () => {
    useSessionStore.setState({ unreadSessionIds: [SESSION_ID] })
    const { renderer, setVisible } = renderTab(false)
    expect(hasClass(renderer.root, 'ab-tab-done')).toBe(true)
    setVisible(true)
    expect(hasClass(renderer.root, 'ab-tab-done')).toBe(false)
  })
})

describe('TerminalTab pulse', () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  test('does not pulse on mount, even when already unread', () => {
    useSessionStore.setState({ unreadSessionIds: [SESSION_ID] })
    const { renderer } = renderTab(false)
    expect(hasClass(renderer.root, 'ab-tab-pulse')).toBe(false)
  })

  test('pulses for 1.8s when the session becomes unread while mounted', async () => {
    const { renderer } = renderTab(false)
    expect(hasClass(renderer.root, 'ab-tab-pulse')).toBe(false)
    act(() => {
      useSessionStore.setState({ unreadSessionIds: [SESSION_ID] })
    })
    expect(hasClass(renderer.root, 'ab-tab-pulse')).toBe(true)
    await act(async () => {
      await wait(1900)
    })
    expect(hasClass(renderer.root, 'ab-tab-pulse')).toBe(false)
  })
})
