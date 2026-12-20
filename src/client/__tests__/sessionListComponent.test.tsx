import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { AgentSession, Session } from '@shared/types'
import SessionList from '../components/SessionList'
import { useSettingsStore } from '../stores/settingsStore'
import { useSessionStore } from '../stores/sessionStore'
import { useSessionSidebarStore } from '../stores/sessionSidebarStore'

const globalAny = globalThis as typeof globalThis & {
  setTimeout?: typeof setTimeout
  clearTimeout?: typeof clearTimeout
  setInterval?: typeof setInterval
  clearInterval?: typeof clearInterval
  window?: Window & typeof globalThis
  document?: Document
}

const originalSetTimeout = globalAny.setTimeout
const originalClearTimeout = globalAny.clearTimeout
const originalSetInterval = globalAny.setInterval
const originalClearInterval = globalAny.clearInterval
const originalWindow = globalAny.window
const originalDocument = globalAny.document

const baseSession: Session = {
  id: 'session-1',
  name: 'alpha',
  tmuxWindow: 'agentboard:1',
  projectPath: '/tmp/alpha',
  status: 'working',
  lastActivity: '2024-01-01T00:00:00.000Z',
  createdAt: '2024-01-01T00:00:00.000Z',
  source: 'managed',
}

function makeSession(overrides: Partial<Session>): Session {
  return { ...baseSession, ...overrides }
}

function makeAgentSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    sessionId: 'hibernating-1',
    logFilePath: '/tmp/hibernating-1.jsonl',
    projectPath: '/tmp/alpha',
    agentType: 'claude',
    displayName: 'alpha-hibernating',
    createdAt: '2024-01-01T00:00:00.000Z',
    lastActivityAt: '2024-01-01T00:00:00.000Z',
    isActive: false,
    isPinned: true,
    ...overrides,
  }
}

function instanceContainsText(
  instance: TestRenderer.ReactTestInstance,
  text: string
): boolean {
  return instance.children.some((child) =>
    typeof child === 'string'
      ? child.includes(text)
      : instanceContainsText(child, text)
  )
}

// The window/document stubs live in beforeAll/afterAll, NOT beforeEach:
// rendering SessionList schedules async framer-motion frame callbacks that
// can fire between tests, and a per-test restore would put back
// originalWindow — which is undefined whenever no earlier test file in this
// process registered a DOM (order varies with readdir; Linux CI hits it) —
// crashing the frame callback on window.innerWidth between tests.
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

afterAll(async () => {
  // Drain pending framer-motion frame callbacks while the stub window is
  // still in place; only then hand the globals back.
  await new Promise((resolve) => originalSetTimeout?.(resolve, 64))
  globalAny.window = originalWindow
  globalAny.document = originalDocument
})

beforeEach(() => {
  useSettingsStore.setState({
    sessionSortMode: 'created',
    sessionSortDirection: 'desc',
    showProjectName: true,
    showLastUserMessage: true,
    showSessionIdPrefix: false,
    projectFilters: [],
    hostFilters: [],
    selectedSystemUser: 'zyh',
  })

  useSessionSidebarStore.setState({ preferencesBySystemUser: {} })

  useSessionStore.setState({
    exitingSessions: new Map(),
  })
})

afterEach(() => {
  globalAny.setTimeout = originalSetTimeout
  globalAny.clearTimeout = originalClearTimeout
  globalAny.setInterval = originalSetInterval
  globalAny.clearInterval = originalClearInterval
  useSettingsStore.setState({
    sessionSortMode: 'created',
    sessionSortDirection: 'desc',
    showProjectName: true,
    showLastUserMessage: true,
    showSessionIdPrefix: false,
    projectFilters: [],
    hostFilters: [],
    selectedSystemUser: null,
  })
  useSessionSidebarStore.setState({ preferencesBySystemUser: {} })
  useSessionStore.setState({
    exitingSessions: new Map(),
  })
})

describe('SessionList component', () => {
  test('orders sessions by status and selects on click', () => {
    useSettingsStore.setState({
      sessionSortMode: 'status',
      sessionSortDirection: 'desc',
    })

    const sessions = [
      makeSession({
        id: 'waiting-old',
        status: 'waiting',
        lastActivity: '2024-01-01T00:00:00.000Z',
      }),
      makeSession({
        id: 'unknown',
        status: 'unknown',
        lastActivity: '2024-01-05T00:00:00.000Z',
      }),
      makeSession({
        id: 'permission',
        status: 'permission',
        lastActivity: '2024-01-04T00:00:00.000Z',
      }),
      makeSession({
        id: 'working',
        status: 'working',
        lastActivity: '2024-01-02T00:00:00.000Z',
      }),
      makeSession({
        id: 'waiting-new',
        status: 'waiting',
        lastActivity: '2024-01-03T00:00:00.000Z',
      }),
    ]

    const selected: string[] = []

    const renderer = TestRenderer.create(
      <SessionList
        sessions={sessions}
        selectedSessionId={null}
        loading={false}
        error={null}
        onSelect={(sessionId) => selected.push(sessionId)}
        onRename={() => {}}
      />
    )

    const cards = renderer.root.findAllByProps({
      'data-testid': 'session-card',
    })

    expect(cards.map((card) => card.props['data-session-id'])).toEqual([
      'permission',
      'waiting-new',
      'waiting-old',
      'working',
      'unknown',
    ])

    act(() => {
      cards[0].props.onClick()
    })

    expect(selected).toEqual(['permission'])

    act(() => {
      renderer.unmount()
    })
  })

  test('highlights sessions that finished unseen', () => {
    useSessionStore.setState({ unreadSessionIds: ['done'] })
    let renderer!: TestRenderer.ReactTestRenderer
    // Inside act so the store subscription is attached before it changes
    act(() => {
      renderer = TestRenderer.create(
        <SessionList
          sessions={[
            makeSession({ id: 'done', status: 'waiting' }),
            makeSession({ id: 'seen', status: 'waiting' }),
          ]}
          selectedSessionId={null}
          loading={false}
          error={null}
          onSelect={() => {}}
          onRename={() => {}}
        />
      )
    })
    const unreadRows = () =>
      renderer.root
        .findAll((node) => typeof node.type === 'string' && node.props['data-testid'] === 'session-card')
        .filter((card) =>
          card.findAll(
            (node) =>
              typeof node.props.className === 'string' &&
              node.props.className.split(/\s+/).includes('session-row') &&
              node.props.className.split(/\s+/).includes('unread')
          ).length > 0
        )
        .map((card) => card.props['data-session-id'])

    expect(unreadRows()).toEqual(['done'])
    act(() => {
      useSessionStore.getState().markSessionRead('done')
    })
    expect(unreadRows()).toEqual([])
    act(() => renderer.unmount())
  })

  test('shows context menu on long press and renames via menu', () => {
    globalAny.setTimeout = ((callback: () => void, delay?: number) => {
      if (delay === 500) {
        callback()
      }
      return 1 as unknown as ReturnType<typeof setTimeout>
    }) as typeof setTimeout
    globalAny.clearTimeout = (() => {}) as typeof clearTimeout

    const renameCalls: Array<{ id: string; name: string }> = []

    const renderer = TestRenderer.create(
      <SessionList
        sessions={[baseSession]}
        selectedSessionId={null}
        loading={false}
        error={null}
        onSelect={() => {}}
        onRename={(sessionId, newName) => {
          renameCalls.push({ id: sessionId, name: newName })
        }}
      />
    )

    const card = renderer.root.findByProps({ 'data-testid': 'session-card' })

    // Simulate long press with touch event including coordinates
    act(() => {
      card.props.onTouchStart({ touches: [{ clientX: 100, clientY: 200 }] })
    })

    // Context menu should appear
    const contextMenu = renderer.root.findByProps({ role: 'menu' })
    expect(contextMenu).toBeTruthy()

    // Find and click the Rename button in context menu
    const renameButton = contextMenu.findAllByProps({ role: 'menuitem' })[0]
    act(() => {
      renameButton.props.onClick({ stopPropagation: () => {} })
    })

    // Now the input should appear for renaming
    const input = renderer.root.findByType('input')

    act(() => {
      input.props.onChange({ target: { value: '  Beta  ' } })
    })

    act(() => {
      input.props.onKeyDown({ key: 'Enter', preventDefault: () => {} })
    })

    expect(renameCalls).toEqual([{ id: 'session-1', name: 'Beta' }])

    act(() => {
      renderer.unmount()
    })
  })

  test('pins and hides running sessions locally for the selected system user', () => {
    const killCalls: string[] = []
    const sessions = [
      makeSession({
        id: 'older',
        name: 'older',
        createdAt: '2024-01-01T00:00:00.000Z',
      }),
      makeSession({
        id: 'newer',
        name: 'newer',
        createdAt: '2024-01-02T00:00:00.000Z',
      }),
    ]

    useSettingsStore.setState({
      selectedSystemUser: 'zyh',
      sessionSortMode: 'created',
      sessionSortDirection: 'asc',
    })

    const renderer = TestRenderer.create(
      <SessionList
        sessions={sessions}
        selectedSessionId="newer"
        loading={false}
        error={null}
        onSelect={() => {}}
        onRename={() => {}}
        onKill={(sessionId) => killCalls.push(sessionId)}
      />
    )

    const openMenu = (sessionId: string) => {
      const matchingCards = renderer.root.findAllByProps({ 'data-testid': 'session-card' })
        .filter((candidate) => candidate.props['data-session-id'] === sessionId)
      const card = matchingCards.find((candidate) => candidate.props['data-hidden'] === 'true')
        ?? matchingCards[matchingCards.length - 1]
      if (!card) throw new Error(`Missing session card ${sessionId}`)
      act(() => {
        card.props.onContextMenu({
          preventDefault: () => {},
          stopPropagation: () => {},
          clientX: 10,
          clientY: 20,
        })
      })
      return renderer.root.findByProps({ role: 'menu' })
    }

    const clickMenuItem = (label: string) => {
      const menu = renderer.root.findByProps({ role: 'menu' })
      const item = menu.findAllByProps({ role: 'menuitem' }).find((button) =>
        instanceContainsText(button, label)
      )
      if (!item) throw new Error(`Missing menu item ${label}`)
      act(() => item.props.onClick({ stopPropagation: () => {} }))
    }

    openMenu('newer')
    clickMenuItem('Pin to top')

    let cards = renderer.root.findAllByProps({ 'data-testid': 'session-card' })
    expect(cards.map((card) => card.props['data-session-id'])).toEqual(['newer', 'older'])
    expect(cards[0].props['data-pinned']).toBe('true')

    openMenu('newer')
    clickMenuItem('Hide')

    cards = renderer.root.findAllByProps({ 'data-testid': 'session-card' })
    const hiddenCard = cards.find((card) =>
      card.props['data-session-id'] === 'newer' && card.props['data-hidden'] === 'true'
    )
    expect(hiddenCard?.props['data-hidden']).toBe('true')
    expect(JSON.stringify(renderer.toJSON())).toContain('Hidden')
    expect(killCalls).toEqual([])

    // A different Unix user in the same browser gets an independent sidebar view.
    act(() => {
      useSettingsStore.setState({ selectedSystemUser: 'sr' })
    })
    cards = renderer.root.findAllByProps({ 'data-testid': 'session-card' })
    const srActiveCards = cards.filter((card) => card.props['data-hidden'] !== 'true')
    expect(srActiveCards.map((card) => card.props['data-session-id'])).toEqual(['older', 'newer'])

    // Switching back restores zyh's local hidden section and allows recovery.
    act(() => {
      useSettingsStore.setState({ selectedSystemUser: 'zyh' })
    })
    openMenu('newer')
    clickMenuItem('Show in Active')
    cards = renderer.root.findAllByProps({ 'data-testid': 'session-card' })
    const restoredActiveCards = cards.filter((card) => card.props['data-hidden'] !== 'true')
    expect(restoredActiveCards.map((card) => card.props['data-session-id'])).toEqual(['newer', 'older'])

    act(() => renderer.unmount())
  })

  test('keeps a persisted hidden session through an empty reconnect snapshot', () => {
    useSessionSidebarStore.setState({
      preferencesBySystemUser: {
        zyh: {
          pinnedSessionIds: [],
          hiddenSessionIds: [baseSession.id],
          hiddenExpanded: true,
        },
      },
    })

    const renderer = TestRenderer.create(
      <SessionList
        sessions={[]}
        selectedSessionId={null}
        loading={false}
        error={null}
        onSelect={() => {}}
        onRename={() => {}}
      />
    )

    expect(
      useSessionSidebarStore.getState().preferencesBySystemUser.zyh.hiddenSessionIds
    ).toEqual([baseSession.id])

    act(() => {
      renderer.update(
        <SessionList
          sessions={[baseSession]}
          selectedSessionId={null}
          loading={false}
          error={null}
          onSelect={() => {}}
          onRename={() => {}}
        />
      )
    })

    const hiddenCard = renderer.root.findAllByProps({
      'data-testid': 'session-card',
    }).find((card) => card.props['data-session-id'] === baseSession.id)
    expect(hiddenCard?.props['data-hidden']).toBe('true')

    act(() => renderer.unmount())
  })

  test('renders hibernating subsection and selects hibernating sessions', () => {
    const selectedHibernating: string[] = []
    const renameCalls: Array<{ id: string; name: string }> = []
    const hibernatingSession = makeAgentSession({ sessionId: 'hibernating-42' })

    const renderer = TestRenderer.create(
      <SessionList
        sessions={[baseSession]}
        hibernatingSessions={[hibernatingSession]}
        historySessions={[]}
        selectedSessionId={null}
        selectedHibernatingSessionId={hibernatingSession.sessionId}
        loading={false}
        error={null}
        onSelect={() => {}}
        onSelectHibernating={(sessionId) => selectedHibernating.push(sessionId)}
        onRename={(sessionId, newName) => {
          renameCalls.push({ id: sessionId, name: newName })
        }}
      />
    )

    const html = JSON.stringify(renderer.toJSON())
    expect(html).toContain('Hibernating')
    expect(html).toContain('alpha-hibernating')

    const hibernatingButton = renderer.root.findByProps({
      'data-testid': 'hibernating-session-card',
    })

    act(() => {
      hibernatingButton.props.onClick()
    })

    expect(selectedHibernating).toEqual([hibernatingSession.sessionId])

    act(() => {
      hibernatingButton.props.onContextMenu({
        preventDefault: () => {},
        stopPropagation: () => {},
        clientX: 10,
        clientY: 20,
      })
    })

    const contextMenu = renderer.root.findByProps({ role: 'menu' })
    const renameButton = contextMenu
      .findAllByProps({ role: 'menuitem' })
      .find((button) => {
        const children = Array.isArray(button.props.children)
          ? button.props.children
          : [button.props.children]
        return children.some((child) => child === 'Rename')
      })
    if (!renameButton) {
      throw new Error('Expected Hibernating rename button')
    }

    act(() => {
      renameButton.props.onClick({ stopPropagation: () => {} })
    })

    const input = renderer.root.findByType('input')
    act(() => {
      input.props.onChange({ target: { value: '  renamed-hibernate  ' } })
    })
    act(() => {
      input.props.onKeyDown({ key: 'Enter', preventDefault: () => {} })
    })

    expect(renameCalls).toEqual([
      { id: hibernatingSession.sessionId, name: 'renamed-hibernate' },
    ])

    act(() => {
      renderer.unmount()
    })
  })

  test('cancels rename on escape after opening via context menu', () => {
    globalAny.setTimeout = ((callback: () => void, delay?: number) => {
      if (delay === 500) {
        callback()
      }
      return 1 as unknown as ReturnType<typeof setTimeout>
    }) as typeof setTimeout
    globalAny.clearTimeout = (() => {}) as typeof clearTimeout

    const renameCalls: Array<{ id: string; name: string }> = []

    const renderer = TestRenderer.create(
      <SessionList
        sessions={[baseSession]}
        selectedSessionId={null}
        loading={false}
        error={null}
        onSelect={() => {}}
        onRename={(sessionId, newName) => {
          renameCalls.push({ id: sessionId, name: newName })
        }}
      />
    )

    const card = renderer.root.findByProps({ 'data-testid': 'session-card' })

    // Simulate long press with touch event including coordinates
    act(() => {
      card.props.onTouchStart({ touches: [{ clientX: 100, clientY: 200 }] })
    })

    // Find and click the Rename button in context menu
    const contextMenu = renderer.root.findByProps({ role: 'menu' })
    const renameButton = contextMenu.findAllByProps({ role: 'menuitem' })[0]
    act(() => {
      renameButton.props.onClick({ stopPropagation: () => {} })
    })

    const input = renderer.root.findByType('input')

    act(() => {
      input.props.onChange({ target: { value: '  Gamma  ' } })
    })

    act(() => {
      input.props.onKeyDown({ key: 'Escape', preventDefault: () => {} })
    })

    expect(renameCalls).toEqual([])
    expect(() => renderer.root.findByType('input')).toThrow()

    act(() => {
      renderer.unmount()
    })
  })

  test('refresh interval registers and clears on unmount', () => {
    const intervals: Array<{ id: number; delay: number }> = []
    const cleared: number[] = []

    globalAny.setInterval = ((callback: () => void, delay?: number) => {
      const id = 42
      intervals.push({ id, delay: delay ?? 0 })
      return id as unknown as ReturnType<typeof setInterval>
    }) as typeof setInterval
    globalAny.clearInterval = ((id: number) => {
      cleared.push(id)
    }) as typeof clearInterval

    let renderer!: TestRenderer.ReactTestRenderer

    act(() => {
      renderer = TestRenderer.create(
        <SessionList
          sessions={[baseSession]}
          selectedSessionId={null}
          loading={false}
          error={null}
          onSelect={() => {}}
          onRename={() => {}}
        />
      )
    })

    expect(intervals).toEqual([{ id: 42, delay: 30000 }])

    act(() => {
      renderer.unmount()
    })

    expect(cleared).toEqual([42])
  })
})

describe('SessionList filter layout', () => {
  const noop = () => {}
  const props = {
    sessions: [] as Session[],
    selectedSessionId: null,
    loading: false,
    error: null,
    onSelect: noop,
    onRename: noop,
  }

  const hasKbd = (renderer: TestRenderer.ReactTestRenderer) => renderer.root.findAllByType('kbd').length > 0

  test('sidebar: the search input and the project filter share one row', () => {
    const renderer = TestRenderer.create(<SessionList {...props} variant="sidebar" />)
    const search = renderer.root.findAll((node) => node.type === 'input' && node.props.type === 'search')[0]!
    const row = renderer.root.findAll(
      (node) => node.type === 'div' && node.findAllByType('input').includes(search) && node.findAll((n) => n.props['aria-label'] === 'Filter by project').length > 0
    )
    expect(row.length).toBeGreaterThan(0)
    act(() => {
      renderer.unmount()
    })
  })

  test('sidebar: no sticky filter bar below the list', () => {
    const renderer = TestRenderer.create(<SessionList {...props} variant="sidebar" />)
    const sticky = renderer.root.findAll((node) => typeof node.props.className === 'string' && node.props.className.includes('sticky top-0'))
    expect(sticky).toHaveLength(0)
    act(() => {
      renderer.unmount()
    })
  })

  test('drawer: keeps the sticky filter bar and no search input', () => {
    const renderer = TestRenderer.create(<SessionList {...props} variant="drawer" />)
    const sticky = renderer.root.findAll((node) => typeof node.props.className === 'string' && node.props.className.includes('sticky top-0'))
    expect(sticky.length).toBeGreaterThan(0)
    expect(renderer.root.findAll((node) => node.type === 'input' && node.props.type === 'search')).toHaveLength(0)
    act(() => {
      renderer.unmount()
    })
  })

  test('sidebar: renders CLI vendor logo alongside status glyph for active sessions', () => {
    const sessions = [
      makeSession({ id: 'claude-1', name: 'claude-win', agentType: 'claude' }),
      makeSession({ id: 'codex-1', name: 'codex-win', agentType: 'codex' }),
      makeSession({ id: 'agy-1', name: 'agy-win', agentType: 'agy' }),
    ]
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(
        <SessionList {...props} sessions={sessions} variant="sidebar" />
      )
    })

    const cards = renderer.root.findAll((node) => node.props['data-testid'] === 'session-card')
    expect(cards).toHaveLength(3)
    expect(renderer.root.findAll((node) => node.type === 'svg' && node.props['aria-label'] === 'Anthropic')).toHaveLength(1)
    expect(renderer.root.findAll((node) => node.type === 'svg' && node.props['aria-label'] === 'OpenAI')).toHaveLength(1)
    expect(renderer.root.findAll((node) => node.type === 'svg' && node.props['aria-label'] === 'Antigravity')).toHaveLength(1)

    act(() => {
      renderer.unmount()
    })
  })

  test('no shortcut key chips in either variant', () => {
    for (const variant of ['sidebar', 'drawer'] as const) {
      const renderer = TestRenderer.create(<SessionList {...props} variant={variant} />)
      expect(hasKbd(renderer)).toBe(false)
      act(() => {
        renderer.unmount()
      })
    }
  })
})
