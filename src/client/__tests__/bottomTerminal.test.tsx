import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { AcpChatSummary } from '@shared/acp'
import type { Session } from '@shared/types'
import { useChatStore } from '../stores/chatStore'
import { TERMINAL_PRESET_COMMAND } from '../stores/settingsStore'
import {
  DEFAULT_BOTTOM_TERMINAL_HEIGHT,
  MAX_BOTTOM_TERMINAL_HEIGHT,
  MIN_BOTTOM_TERMINAL_HEIGHT,
  useWorkspaceStore,
} from '../stores/workspaceStore'
import NewChatModal from '../components/chat/NewChatModal'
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

describe('NewChatModal unified agent/terminal creation', () => {
  test('omits ACP/tmux mode toggle, defaults AI harnesses to ACP, and uses tmux for Terminal', async () => {
    const createChatMock = mock(
      async (_input: {
        systemUser?: string
        slot?: string
        agentId: string
        cwd: string
        title?: string
        acpSessionId?: string
      }): Promise<AcpChatSummary> => ({
        id: 'chat-new',
        agentId: 'claude',
        cwd: '/shared/agentboard',
        title: '新对话',
        pinned: false,
        archived: false,
        systemUser: 'zyh',
        slot: 'default',
        liveStatus: 'idle',
        acpSessionId: null,
        modeId: null,
        configOptions: [],
        modes: null,
        commands: [],
        lastMessagePreview: null,
        createdAt: '2026-12-18T10:00:00.000Z',
        updatedAt: '2026-12-18T10:00:00.000Z',
      })
    )
    const loadAgentsMock = mock(async () => {})
    const originalCreateChat = useChatStore.getState().createChat
    const originalLoadAgents = useChatStore.getState().loadAgents
    useChatStore.setState({ createChat: createChatMock, loadAgents: loadAgentsMock })

    const onCreated = mock((_id: string) => {})
    const onCreateTerminal = mock((_cwd: string, _name?: string, _cmd?: string) => {})
    const onClose = mock(() => {})

    try {
      let renderer!: TestRenderer.ReactTestRenderer
      await act(async () => {
        renderer = TestRenderer.create(
          <NewChatModal
            isOpen={true}
            systemUser="zyh"
            initialCwd="/shared/agentboard"
            hasOpenAcpChat={true}
            onClose={onClose}
            onCreated={onCreated}
            onCreateTerminal={onCreateTerminal}
          />
        )
      })
      mounted.push(renderer)

      // No ACP / tmux toggle buttons
      expect(renderer.root.findAllByProps({ 'data-testid': 'new-chat-mode-acp' })).toHaveLength(0)
      expect(renderer.root.findAllByProps({ 'data-testid': 'new-chat-mode-tmux' })).toHaveLength(0)

      // Selecting Claude Code creates an ACP chat
      const claudeBtn = renderer.root.findByProps({ 'data-testid': 'new-chat-agent-claude' })
      act(() => {
        claudeBtn.props.onClick()
      })
      const form = renderer.root.findByType('form')
      await act(async () => {
        await form.props.onSubmit({ preventDefault: () => {} })
      })
      expect(createChatMock).toHaveBeenCalledTimes(1)
      expect(createChatMock.mock.calls[0]?.[0]).toMatchObject({
        agentId: 'claude',
        cwd: '/shared/agentboard',
      })
      expect(onCreated).toHaveBeenCalledWith('chat-new')
      expect(onCreateTerminal).toHaveBeenCalledTimes(0)

      // Selecting Terminal shows bottom-drawer placement hint when ACP chat is open & creates tmux shell
      const shellBtn = renderer.root.findByProps({ 'data-testid': 'new-chat-agent-shell' })
      act(() => {
        shellBtn.props.onClick()
      })
      const hint = renderer.root.findByProps({ 'data-testid': 'new-chat-terminal-placement-hint' })
      expect(instanceText(hint)).toContain('下方终端栏')

      await act(async () => {
        await form.props.onSubmit({ preventDefault: () => {} })
      })
      expect(onCreateTerminal).toHaveBeenCalledTimes(1)
      expect(onCreateTerminal.mock.calls[0]).toEqual([
        '/shared/agentboard',
        undefined,
        TERMINAL_PRESET_COMMAND,
      ])
      expect(createChatMock).toHaveBeenCalledTimes(1)
    } finally {
      useChatStore.setState({ createChat: originalCreateChat, loadAgents: originalLoadAgents })
    }
  })

  test('shows standalone tab hint for Terminal when no ACP chat is open', async () => {
    const loadAgentsMock = mock(async () => {})
    const originalLoadAgents = useChatStore.getState().loadAgents
    useChatStore.setState({ loadAgents: loadAgentsMock })

    try {
      let renderer!: TestRenderer.ReactTestRenderer
      await act(async () => {
        renderer = TestRenderer.create(
          <NewChatModal
            isOpen={true}
            systemUser="zyh"
            hasOpenAcpChat={false}
            onClose={() => {}}
            onCreated={() => {}}
            onCreateTerminal={() => {}}
          />
        )
      })
      mounted.push(renderer)

      const shellBtn = renderer.root.findByProps({ 'data-testid': 'new-chat-agent-shell' })
      act(() => {
        shellBtn.props.onClick()
      })
      const hint = renderer.root.findByProps({ 'data-testid': 'new-chat-terminal-placement-hint' })
      expect(instanceText(hint)).toContain('新标签页')
    } finally {
      useChatStore.setState({ loadAgents: originalLoadAgents })
    }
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
