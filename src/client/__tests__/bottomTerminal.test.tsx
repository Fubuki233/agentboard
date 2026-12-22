import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { Session } from '@shared/types'
import { useChatStore } from '../stores/chatStore'
import {
  DEFAULT_BOTTOM_TERMINAL_HEIGHT,
  MAX_BOTTOM_TERMINAL_HEIGHT,
  MIN_BOTTOM_TERMINAL_HEIGHT,
  useWorkspaceStore,
} from '../stores/workspaceStore'
import WorkspaceTopBar from '../components/WorkspaceTopBar'

const globalAny = globalThis as typeof globalThis & {
  window?: Window & typeof globalThis
  document?: Document
}

const originalWindow = globalAny.window
const originalDocument = globalAny.document

function instanceText(node: ReactTestInstance): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : instanceText(child)))
    .join('')
}

function makeSession(id: string, name = id): Session {
  return {
    id,
    name,
    tmuxWindow: `agentboard:${id}`,
    projectPath: '/shared/agentboard',
    status: 'waiting',
    lastActivity: '2026-12-18T10:00:00.000Z',
    createdAt: '2026-12-18T09:00:00.000Z',
    source: 'managed',
  }
}

beforeAll(() => {
  globalAny.window = {
    innerWidth: 1280,
    innerHeight: 800,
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

beforeEach(() => {
  useWorkspaceStore.setState({
    view: 'terminal',
    panes: [],
    bottomTerminalOpen: false,
    bottomTerminalHeight: DEFAULT_BOTTOM_TERMINAL_HEIGHT,
    bottomTerminalMaximized: false,
    bottomTerminalIds: [],
    activeBottomTerminalId: null,
    tabTerminalRequest: null,
    filePanelOpen: false,
    portsPanelOpen: false,
  })
  useChatStore.setState({
    agents: [
      { id: 'agy', name: 'Antigravity', available: true, running: true, busy: false, command: ['agy'] },
      { id: 'claude', name: 'Claude Code', available: true, running: false, busy: false, command: ['claude'] },
      { id: 'codex', name: 'Codex', available: true, running: false, busy: false, command: ['codex'] },
    ],
    agentsLoaded: true,
    chats: [],
    chatsLoaded: true,
    selectedChatId: null,
  })
})

const mounted: TestRenderer.ReactTestRenderer[] = []

afterEach(() => {
  for (const renderer of mounted.splice(0)) {
    act(() => {
      renderer.unmount()
    })
  }
})

describe('workspaceStore VS Code-style bottom terminal state', () => {
  test('openBottomTerminal docks session and guarantees mutual exclusion with Dockview panes', () => {
    useWorkspaceStore.setState({ panes: ['chat:c1', 'term-1', 'term-2'] })

    useWorkspaceStore.getState().openBottomTerminal('term-1')

    const state = useWorkspaceStore.getState()
    expect(state.panes).toEqual(['chat:c1', 'term-2'])
    expect(state.bottomTerminalIds).toEqual(['term-1'])
    expect(state.activeBottomTerminalId).toBe('term-1')
    expect(state.bottomTerminalOpen).toBe(true)
  })

  test('moveTerminalToTab removes terminal from bottom drawer and emits tabTerminalRequest', () => {
    useWorkspaceStore.setState({
      bottomTerminalIds: ['term-1'],
      activeBottomTerminalId: 'term-1',
      bottomTerminalOpen: true,
    })

    useWorkspaceStore.getState().moveTerminalToTab('term-1')

    const state = useWorkspaceStore.getState()
    expect(state.bottomTerminalIds).toEqual([])
    expect(state.activeBottomTerminalId).toBeNull()
    expect(state.bottomTerminalOpen).toBe(false)
    expect(state.tabTerminalRequest?.sessionId).toBe('term-1')
  })

  test('pruneSessions and removeSession clean ended sessions from bottomTerminalIds', () => {
    useWorkspaceStore.setState({
      panes: ['term-tab'],
      bottomTerminalIds: ['term-1', 'term-2'],
      activeBottomTerminalId: 'term-2',
      bottomTerminalOpen: true,
    })

    useWorkspaceStore.getState().pruneSessions(new Set(['term-tab', 'term-1']))
    expect(useWorkspaceStore.getState().bottomTerminalIds).toEqual(['term-1'])
    expect(useWorkspaceStore.getState().activeBottomTerminalId).toBe('term-1')
    expect(useWorkspaceStore.getState().bottomTerminalOpen).toBe(true)

    useWorkspaceStore.getState().removeSession('term-1')
    expect(useWorkspaceStore.getState().bottomTerminalIds).toEqual([])
    expect(useWorkspaceStore.getState().activeBottomTerminalId).toBeNull()
    expect(useWorkspaceStore.getState().bottomTerminalOpen).toBe(false)
  })

  test('clamps bottomTerminalHeight within bounds', () => {
    useWorkspaceStore.getState().setBottomTerminalHeight(50)
    expect(useWorkspaceStore.getState().bottomTerminalHeight).toBe(MIN_BOTTOM_TERMINAL_HEIGHT)

    useWorkspaceStore.getState().setBottomTerminalHeight(2000)
    expect(useWorkspaceStore.getState().bottomTerminalHeight).toBe(MAX_BOTTOM_TERMINAL_HEIGHT)
  })
})

describe('WorkspaceTopBar bottom terminal toggle', () => {
  test('renders terminal toggle button with docked count and invokes callback', () => {
    useWorkspaceStore.setState({
      view: 'terminal',
      bottomTerminalOpen: true,
      bottomTerminalIds: ['t1', 't2'],
    })
    const onToggle = mock(() => {})

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(
        <WorkspaceTopBar
          sessions={[makeSession('t1'), makeSession('t2')]}
          selectedSessionId={null}
          onOpen={() => {}}
          onToggleBottomTerminal={onToggle}
        />
      )
    })
    mounted.push(renderer)

    const btn = renderer.root.findByProps({ 'data-testid': 'toggle-bottom-terminal' })
    expect(btn.props['aria-pressed']).toBe(true)
    expect(instanceText(btn)).toContain('终端')
    expect(instanceText(btn)).toContain('2')

    act(() => {
      btn.props.onClick()
    })
    expect(onToggle).toHaveBeenCalledTimes(1)
  })
})
