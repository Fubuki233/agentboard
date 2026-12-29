import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { AcpChatDetail, AcpChatSummary, ChatPart } from '@shared/acp'
import type { Session } from '@shared/types'
import {
  chatPanelId,
  filePanelId,
  isChatPanelId,
  isToolPanelId,
  keepPanes,
  parseChatPanelId,
} from '../lib/filePanels'
import ChatPartsView from '../components/chat/ChatPartsView'
import ChatBackgroundTasksBar from '../components/chat/ChatBackgroundTasksBar'
import ChatComposer from '../components/chat/ChatComposer'
import SubagentSessionView from '../components/chat/SubagentSessionView'
import ChatPane from '../components/chat/ChatPane'
import AgentSidebar from '../components/chat/AgentSidebar'
import TerminalControls from '../components/TerminalControls'
import {
  buildTmuxCommandForAcpChat,
  mapTmuxAgentToAcpId,
} from '../lib/sessionModeSwitch'
import { useChatStore } from '../stores/chatStore'
import { useWorkspaceStore } from '../stores/workspaceStore'

const globalAny = globalThis as typeof globalThis & {
  window?: Window & typeof globalThis
  document?: Document
}

const originalWindow = globalAny.window
const originalDocument = globalAny.document
const originalSetTimeout = globalThis.setTimeout

function instanceText(node: TestRenderer.ReactTestInstance): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : instanceText(child)))
    .join('')
}

const flushUpdates = () => new Promise((resolve) => originalSetTimeout(resolve, 60))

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
  await new Promise((resolve) => originalSetTimeout(resolve, 64))
  globalAny.window = originalWindow
  globalAny.document = originalDocument
})

beforeEach(() => {
  useChatStore.setState({ defaultSessionMode: 'acp' })
  useChatStore.setState({
    agents: [],
    agentsLoaded: false,
    chats: [],
    chatsLoaded: true,
    detailsById: {},
    liveTurns: {},
    loadingChatIds: {},
    errorByChatId: {},
    selectedChatId: null,
  })
})

afterEach(() => {
  useChatStore.setState({ defaultSessionMode: 'acp' })
  useChatStore.setState({
    chats: [],
    chatsLoaded: false,
    selectedChatId: null,
  })
})

describe('filePanels chat helpers', () => {
  test('round-trips chat panel ids and classifies chat and tool panels', () => {
    const id = chatPanelId('chat-123')
    expect(id).toBe('chat:chat-123')
    expect(parseChatPanelId(id)).toBe('chat-123')
    expect(isChatPanelId(id)).toBe(true)
    expect(isToolPanelId(id)).toBe(true)

    expect(parseChatPanelId('chat:')).toBeNull()
    expect(isChatPanelId('chat:')).toBe(false)
    expect(parseChatPanelId('session-1')).toBeNull()
    expect(isToolPanelId('session-1')).toBe(false)
  })

  test('keepPanes preserves chat panels and chat-scoped file panels when tmux session set is empty', () => {
    const chatId = chatPanelId('c1')
    const chatFileId = filePanelId(chatId, '/repo/src/index.ts')
    const deadTerminalFileId = filePanelId('dead-term', '/repo/README.md')

    const kept = keepPanes(
      ['dead-term', chatId, chatFileId, deadTerminalFileId],
      new Set<string>()
    )
    expect(kept).toEqual([chatId, chatFileId])
  })
})

describe('ChatPartsView', () => {
  test('shows Claude progress notes as text and keeps other thoughts folded', () => {
    const parts: ChatPart[] = [{ type: 'thought', id: 'note-1', text: '七项里已合并三项' }]
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<ChatPartsView parts={parts} thoughtsAsText />)
    })
    expect(instanceText(renderer.root)).toContain('七项里已合并三项')
    expect(instanceText(renderer.root)).not.toContain('思考过程')

    act(() => renderer.update(<ChatPartsView parts={parts} />))
    expect(instanceText(renderer.root)).toContain('思考过程')
    expect(instanceText(renderer.root)).not.toContain('七项里已合并三项')
    act(() => renderer.unmount())
  })

  test('renders text with mermaid, collapsible thought, plan, tool diff/paths, permission, outputs, and error', async () => {
    const openedFiles: Array<{ path: string; line?: number }> = []
    const answeredPermissions: Array<{ requestId: string; optionId: string | null }> = []

    const parts: ChatPart[] = [
      {
        type: 'thought',
        id: 'thought-1',
        text: 'Inspecting project files',
        seconds: 1.2,
      },
      {
        type: 'plan',
        id: 'plan-1',
        entries: [
          { content: 'Read config', status: 'completed' },
          { content: 'Patch module', status: 'in_progress' },
        ],
      },
      {
        type: 'tool',
        id: 'tool-1',
        title: 'Edit file',
        status: 'completed',
        seconds: 0.5,
        locations: [{ path: '/repo/src/app.ts', line: 42 }],
        diffs: [{ path: '/repo/src/app.ts', oldText: 'const a = 1', newText: 'const a = 2' }],
      },
      {
        type: 'permission',
        id: 'perm-1',
        requestId: 'req-1',
        title: 'Run test suite?',
        options: [
          { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
        status: 'pending',
      },
      {
        type: 'text',
        id: 'text-1',
        text: 'Summary:\n\n```mermaid\nflowchart LR\n  A-->B\n```',
      },
      {
        type: 'outputs',
        id: 'out-1',
        paths: ['/repo/src/output.ts'],
      },
      {
        type: 'error',
        id: 'err-1',
        message: 'Minor warning occurred',
      },
    ]

    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <ChatPartsView
          parts={parts}
          onOpenFile={(path, line) => openedFiles.push({ path, line })}
          onAnswerPermission={(requestId, optionId) =>
            answeredPermissions.push({ requestId, optionId })
          }
        />
      )
      await flushUpdates()
    })

    // Mermaid inside text part
    expect(renderer.root.findAllByProps({ 'data-testid': 'markdown-mermaid' })).toHaveLength(1)

    // Thought starts collapsed, expands on click
    expect(instanceText(renderer.root)).not.toContain('Inspecting project files')
    const thoughtToggle = renderer.root.findAll(
      (node) => node.type === 'button' && instanceText(node).includes('思考过程 1.2s')
    )[0]!
    act(() => {
      thoughtToggle.props.onClick()
    })
    expect(instanceText(renderer.root)).toContain('Inspecting project files')

    // Plan entries rendered
    const fullText = instanceText(renderer.root)
    expect(fullText).toContain('执行计划')
    expect(fullText).toContain('Read config')
    expect(fullText).toContain('Patch module')

    // Tool diff + location button
    expect(fullText).toContain('- const a = 1')
    expect(fullText).toContain('+ const a = 2')
    const locationBtn = renderer.root.findAll(
      (node) => node.type === 'button' && instanceText(node).includes('app.ts:42')
    )[0]!
    act(() => {
      locationBtn.props.onClick()
    })
    const diffPathBtn = renderer.root.findAll(
      (node) => node.type === 'button' && instanceText(node) === '/repo/src/app.ts'
    )[0]!
    act(() => {
      diffPathBtn.props.onClick()
    })

    // Outputs chip
    const outputBtn = renderer.root.findAll(
      (node) => node.type === 'button' && instanceText(node).includes('output.ts')
    )[0]!
    act(() => {
      outputBtn.props.onClick()
    })
    expect(openedFiles).toEqual([
      { path: '/repo/src/app.ts', line: 42 },
      { path: '/repo/src/app.ts', line: undefined },
      { path: '/repo/src/output.ts', line: undefined },
    ])

    // Permission card button
    expect(renderer.root.findAllByProps({ 'data-testid': 'chat-permission-card' })).toHaveLength(1)
    const allowBtn = renderer.root.findAll(
      (node) => node.type === 'button' && instanceText(node) === 'Allow once'
    )[0]!
    act(() => {
      allowBtn.props.onClick()
    })
    expect(answeredPermissions).toEqual([{ requestId: 'req-1', optionId: 'allow' }])

    // Error part
    expect(fullText).toContain('Minor warning occurred')

    act(() => {
      renderer.unmount()
    })
  })
})

describe('AgentSidebar', () => {
  const makeChat = (overrides: Partial<AcpChatSummary>): AcpChatSummary => ({
    id: 'chat-1',
    systemUser: 'zyh',
    slot: null,
    agentId: 'agy',
    acpSessionId: null,
    cwd: '/work/project',
    title: 'Default Chat',
    pinned: false,
    archived: false,
    modeId: null,
    configOptions: [],
    modes: null,
    commands: [],
    liveStatus: 'idle',
    lastMessagePreview: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  })

  const makeSession = (overrides: Partial<Session> = {}): Session => ({
    id: 'term-1',
    name: 'dev-shell',
    tmuxWindow: 'agentboard:1',
    projectPath: '/work/terminal',
    status: 'working',
    lastActivity: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    source: 'managed',
    ...overrides,
  })

  test('switches scopes (全部/聊天/终端), filters chats by title/cwd, and invokes onSelectChat', async () => {
    const selectedChats: string[] = []
    useChatStore.setState({
      chats: [
        makeChat({ id: 'c-auth', title: 'Fix login bug', cwd: '/work/auth-service' }),
        makeChat({ id: 'c-ui', title: 'Refactor sidebar', cwd: '/work/frontend' }),
      ],
      chatsLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <AgentSidebar
          systemUser="zyh"
          selectedChatId={null}
          onSelectChat={(id) => selectedChats.push(id)}
          onNewChat={() => {}}
          sessions={[makeSession()]}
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
      await flushUpdates()
    })

    // Default scope 'all' merges both ACP chats and tmux sessions into one list
    expect(renderer.root.findAllByProps({ 'data-testid': 'sidebar-chat-row-c-auth' })).toHaveLength(1)
    expect(renderer.root.findAllByProps({ 'data-testid': 'sidebar-tmux-row-term-1' })).toHaveLength(1)

    // Scope 'chat' hides tmux rows
    const chatScopeBtn = renderer.root.findByProps({ 'data-testid': 'sidebar-scope-chat' })
    act(() => {
      chatScopeBtn.props.onClick()
    })
    expect(renderer.root.findAllByProps({ 'data-testid': 'sidebar-chat-row-c-auth' })).toHaveLength(1)
    expect(renderer.root.findAllByProps({ 'data-testid': 'sidebar-tmux-row-term-1' })).toHaveLength(0)

    // Scope 'terminal' hides chat rows and shows terminal session
    const termScopeBtn = renderer.root.findByProps({ 'data-testid': 'sidebar-scope-terminal' })
    act(() => {
      termScopeBtn.props.onClick()
    })
    expect(renderer.root.findAllByProps({ 'data-testid': 'sidebar-chat-row-c-auth' })).toHaveLength(0)
    expect(renderer.root.findAllByProps({ 'data-testid': 'sidebar-tmux-row-term-1' })).toHaveLength(1)
    expect(instanceText(renderer.root)).toContain('dev-shell')

    // Back to 'all' and filter by cwd
    const allScopeBtn = renderer.root.findByProps({ 'data-testid': 'sidebar-scope-all' })
    const searchInput = renderer.root.findByProps({ 'data-testid': 'sidebar-search' })
    act(() => {
      allScopeBtn.props.onClick()
      searchInput.props.onChange({ target: { value: 'auth-service' } })
    })
    expect(renderer.root.findAllByProps({ 'data-testid': 'sidebar-chat-row-c-auth' })).toHaveLength(1)
    expect(renderer.root.findAllByProps({ 'data-testid': 'sidebar-chat-row-c-ui' })).toHaveLength(0)

    // Filter by title and click chat row
    act(() => {
      searchInput.props.onChange({ target: { value: 'Refactor' } })
    })
    expect(renderer.root.findAllByProps({ 'data-testid': 'sidebar-chat-row-c-auth' })).toHaveLength(0)
    const uiRow = renderer.root.findByProps({ 'data-testid': 'sidebar-chat-row-c-ui' })
    const selectButton = uiRow.findAllByType('button')[0]!
    act(() => {
      selectButton.props.onClick()
    })
    expect(selectedChats).toEqual(['c-ui'])

    act(() => {
      renderer.unmount()
    })
  })

  test('renders only a single 新建聊天 action matching mobile and invokes onNewChat', async () => {
    let newChatClicks = 0
    useChatStore.setState({
      chats: [makeChat({ id: 'c-1', title: 'Active Chat', cwd: '/work/proj' })],
      chatsLoaded: true,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <AgentSidebar
          systemUser="zyh"
          selectedChatId={null}
          onSelectChat={() => {}}
          onNewChat={() => {
            newChatClicks += 1
          }}
          sessions={[makeSession()]}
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
      await flushUpdates()
    })

    const newChatBtn = renderer.root.findByProps({ 'data-testid': 'sidebar-new-chat' })
    expect(instanceText(newChatBtn)).toContain('新建聊天')
    expect(renderer.root.findAllByProps({ 'data-testid': 'sidebar-new-terminal' })).toHaveLength(0)
    expect(renderer.root.findAllByProps({ 'data-testid': 'sidebar-mode-menu' })).toHaveLength(0)

    act(() => {
      newChatBtn.props.onClick()
    })
    expect(newChatClicks).toBe(1)

    act(() => {
      renderer.unmount()
    })
  })

  test('AgentSidebar archives ended ACP chats into 历史记录 and restores them on click', async () => {
    const updatedCalls: Array<{ chatId: string; patch: Record<string, unknown> }> = []
    const selectedChatIds: string[] = []
    const originalUpdateChat = useChatStore.getState().updateChat

    useChatStore.setState({
      chats: [
        makeChat({
          id: 'chat-active',
          title: 'Active ACP Chat',
          agentId: 'agy',
          cwd: '/repo/demo',
          archived: false,
        }),
        makeChat({
          id: 'chat-ended',
          title: 'Ended ACP Chat',
          agentId: 'codex',
          cwd: '/repo/demo',
          archived: true,
        }),
      ],
      chatsLoaded: true,
      updateChat: async (chatId, patch) => {
        updatedCalls.push({ chatId, patch: patch as Record<string, unknown> })
        return makeChat({ id: chatId, archived: Boolean(patch.archived) })
      },
    })

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <AgentSidebar
            systemUser="zyh"
            selectedChatId={null}
            onSelectChat={(id) => selectedChatIds.push(id)}
            onNewChat={() => {}}
            sessions={[] as Session[]}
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

      // Active idle chat is shown with a muted idle indicator dot, ended chat is hidden until 历史记录 is expanded
      expect(instanceText(renderer.root)).toContain('Active ACP Chat')
      expect(instanceText(renderer.root)).not.toContain('Ended ACP Chat')
      const activeDot = renderer.root.findByProps({ 'data-testid': 'sidebar-chat-status-chat-active' })
      expect(activeDot.props['data-status']).toBe('idle')
      expect(String(activeDot.props.className)).toContain('bg-muted')

      // Expand 历史记录 section
      const historyToggle = renderer.root.findAll(
        (node) => node.type === 'button' && instanceText(node).includes('历史记录')
      )[0]!
      await act(async () => {
        historyToggle.props.onClick()
      })
      expect(instanceText(renderer.root)).toContain('Ended ACP Chat')

      // Clicking the ended ACP chat restores it (archived: false) and selects it
      const restoreBtn = renderer.root.findAll(
        (node) => node.type === 'button' && instanceText(node).includes('Ended ACP Chat')
      )[0]!
      await act(async () => {
        await restoreBtn.props.onClick()
      })
      expect(updatedCalls).toEqual([
        { chatId: 'chat-ended', patch: { systemUser: 'zyh', archived: false } },
      ])
      expect(selectedChatIds).toEqual(['chat-ended'])
    } finally {
      useChatStore.setState({ updateChat: originalUpdateChat })
      act(() => {
        renderer?.unmount()
      })
    }
  })
})

describe('sessionModeSwitch helpers', () => {
  test('mapTmuxAgentToAcpId maps known types, command fallbacks, and defaults to agy', () => {
    expect(mapTmuxAgentToAcpId('claude')).toBe('claude')
    expect(mapTmuxAgentToAcpId('claude-rp')).toBe('claude')
    expect(mapTmuxAgentToAcpId('codex')).toBe('codex')
    expect(mapTmuxAgentToAcpId('agy')).toBe('agy')

    expect(mapTmuxAgentToAcpId(undefined, '/usr/local/bin/claude --dangerously-skip-permissions')).toBe('claude')
    expect(mapTmuxAgentToAcpId(undefined, 'codex --model o3')).toBe('codex')
    expect(mapTmuxAgentToAcpId(undefined, '/home/zyh/.local/bin/agy')).toBe('agy')

    expect(mapTmuxAgentToAcpId(undefined, 'zsh')).toBe('agy')
    expect(mapTmuxAgentToAcpId(undefined, undefined)).toBe('agy')
  })

  test('buildTmuxCommandForAcpChat formats resume commands and quotes unsafe session ids', () => {
    expect(buildTmuxCommandForAcpChat({ agentId: 'claude', acpSessionId: null })).toBe('claude')
    expect(buildTmuxCommandForAcpChat({ agentId: 'claude', acpSessionId: 'sess-123' })).toBe(
      'claude --resume sess-123'
    )
    expect(buildTmuxCommandForAcpChat({ agentId: 'codex', acpSessionId: null })).toBe('codex')
    expect(buildTmuxCommandForAcpChat({ agentId: 'codex', acpSessionId: 'codex_99' })).toBe(
      'codex resume codex_99'
    )
    expect(buildTmuxCommandForAcpChat({ agentId: 'agy', acpSessionId: null })).toBe('agy')
    expect(buildTmuxCommandForAcpChat({ agentId: 'agy', acpSessionId: "id with 'space'" })).toBe(
      "agy --resume 'id with '\\''space'\\'''"
    )
    expect(buildTmuxCommandForAcpChat({ agentId: 'custom-agent', acpSessionId: 's1' })).toBe(
      'custom-agent'
    )
  })
})

describe('Mobile file & image upload controls', () => {
  test('ChatComposer uploads selected image/file and submits attachments even without text', async () => {
    const uploadedRequests: File[][] = []
    const sentPayloads: Array<{ text: string; attachments: Array<{ id: string; name: string; path: string; mime?: string }> }> = []

    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <ChatComposer
          running={false}
          agentName="Antigravity"
          configOptions={[]}
          modes={null}
          commands={[]}
          onUploadFiles={async (files) => {
            uploadedRequests.push(files)
            return files.map((file) => ({
              id: `/work/user_uploads/${file.name}`,
              name: file.name,
              path: `/work/user_uploads/${file.name}`,
              mime: file.type,
            }))
          }}
          onSend={async (text, attachments) => {
            sentPayloads.push({ text, attachments })
          }}
          onStop={() => {}}
          onSelectMode={() => {}}
          onSelectConfigOption={() => {}}
        />
      )
    })

    const attachBtn = renderer.root.findByProps({ 'data-testid': 'chat-attach-button' })
    expect(attachBtn).toBeTruthy()

    const fileInput = renderer.root.findByProps({ 'data-testid': 'chat-file-input' })
    const photo = new File(['png-bytes'], 'photo.png', { type: 'image/png' })
    await act(async () => {
      fileInput.props.onChange({ target: { files: [photo], value: 'C:\\fakepath\\photo.png' } })
      await Promise.resolve()
    })

    expect(uploadedRequests).toHaveLength(1)
    expect(uploadedRequests[0]?.[0]?.name).toBe('photo.png')
    expect(instanceText(renderer.root)).toContain('photo.png')

    const sendBtn = renderer.root.findByProps({ 'data-testid': 'chat-send-button' })
    expect(sendBtn.props.disabled).toBe(false)
    await act(async () => {
      sendBtn.props.onClick()
      await Promise.resolve()
    })

    expect(sentPayloads).toEqual([
      {
        text: '',
        attachments: [
          {
            id: '/work/user_uploads/photo.png',
            name: 'photo.png',
            path: '/work/user_uploads/photo.png',
            mime: 'image/png',
          },
        ],
      },
    ])

    act(() => {
      renderer.unmount()
    })
  })

  test('TerminalControls exposes upload button and forwards selected files to onUploadFiles', async () => {
    const uploaded: File[][] = []
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <TerminalControls
          onSendKey={() => {}}
          sessions={[]}
          currentSessionId={null}
          onSelectSession={() => {}}
          hideSessionSwitcher
          onUploadFiles={async (files) => {
            uploaded.push(files)
          }}
        />
      )
    })

    const uploadLabel = renderer.root.findByProps({ 'data-testid': 'terminal-upload-button' })
    expect(uploadLabel.props['data-allow-native-touch']).toBe('true')

    const fileInput = renderer.root.findByProps({ 'data-testid': 'terminal-file-input' })
    const doc = new File(['hello'], 'report.pdf', { type: 'application/pdf' })
    await act(async () => {
      fileInput.props.onChange({ target: { files: [doc], value: 'C:\\fakepath\\report.pdf' } })
      await Promise.resolve()
    })

    expect(uploaded).toHaveLength(1)
    expect(uploaded[0]?.[0]?.name).toBe('report.pdf')

    act(() => {
      renderer.unmount()
    })
  })

  test('ChatComposer renders Codex-style popover picker for model and mode selection', async () => {
    const selectedConfigs: Array<{ id: string; value: string | boolean }> = []
    const selectedModes: string[] = []

    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <ChatComposer
          running={false}
          agentName="Codex"
          configOptions={[
            {
              type: 'select',
              id: 'model',
              name: '模型',
              category: 'model',
              currentValue: 'gpt-5',
              options: [
                { value: 'gpt-5', name: 'GPT-5', description: '均衡速度与推理' },
                { value: 'o3', name: 'o3', description: '深度推理' },
              ],
            },
          ]}
          modes={{
            current: 'auto',
            available: [
              { id: 'auto', name: '自动审批', description: '常规操作自动执行' },
              { id: 'ask', name: '逐项确认', description: '每次工具调用先询问' },
            ],
          }}
          commands={[]}
          onSend={() => {}}
          onStop={() => {}}
          onSelectMode={(modeId) => selectedModes.push(modeId)}
          onSelectConfigOption={(id, value) => selectedConfigs.push({ id, value })}
        />
      )
    })

    // Open model popover
    const modelTrigger = renderer.root.findByProps({ 'data-testid': 'composer-picker-model' })
    expect(instanceText(modelTrigger)).toContain('GPT-5')
    await act(async () => {
      modelTrigger.props.onClick()
    })

    const modelMenu = renderer.root.findByProps({ 'data-testid': 'composer-picker-menu-model' })
    expect(instanceText(modelMenu)).toContain('深度推理')

    const o3Option = renderer.root.findByProps({ 'data-testid': 'composer-option-model-o3' })
    await act(async () => {
      o3Option.props.onClick()
    })
    expect(selectedConfigs).toEqual([{ id: 'model', value: 'o3' }])

    // Open mode popover
    const modeTrigger = renderer.root.findByProps({ 'data-testid': 'composer-picker-__mode__' })
    await act(async () => {
      modeTrigger.props.onClick()
    })
    const askOption = renderer.root.findByProps({ 'data-testid': 'composer-option-__mode__-ask' })
    await act(async () => {
      askOption.props.onClick()
    })
    expect(selectedModes).toEqual(['ask'])

    act(() => {
      renderer.unmount()
    })
  })

  test('ChatComposer submits exact slash command on Enter without requiring a second press', async () => {
    const sent: string[] = []
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <ChatComposer
          running={false}
          agentName="Antigravity"
          configOptions={[]}
          modes={null}
          commands={[
            { name: 'new', description: '新建会话' },
            { name: 'clear', description: '清空上下文' },
          ]}
          onSend={(text) => {
            sent.push(text)
          }}
          onStop={() => {}}
          onSelectMode={() => {}}
          onSelectConfigOption={() => {}}
        />
      )
    })

    const textarea = renderer.root.findByProps({ 'data-testid': 'chat-composer-input' })
    await act(async () => {
      textarea.props.onChange({ target: { value: '/new' } })
    })

    // Slash menu is open for /new
    expect(renderer.root.findAllByProps({ 'data-testid': 'slash-command-menu' })).toHaveLength(1)

    // Pressing Enter on an exact command match submits immediately
    await act(async () => {
      textarea.props.onKeyDown({
        key: 'Enter',
        shiftKey: false,
        nativeEvent: { isComposing: false },
        preventDefault: () => {},
      })
      await Promise.resolve()
    })

    expect(sent).toEqual(['/new'])

    act(() => {
      renderer.unmount()
    })
  })

  test('ChatComposer renders image thumbnail preview and triggers onPreviewImage on click', async () => {
    const previewed: Array<{ url: string; name: string; path?: string }> = []
    let renderer!: TestRenderer.ReactTestRenderer

    await act(async () => {
      renderer = TestRenderer.create(
        <ChatComposer
          running={false}
          agentName="Antigravity"
          configOptions={[]}
          modes={null}
          commands={[]}
          getAttachmentPreviewUrl={(att) => `/api/files/preview?path=${encodeURIComponent(att.path)}`}
          onPreviewImage={(img) => previewed.push(img)}
          onUploadFiles={async (files) =>
            files.map((file) => ({
              id: `/shared/agentboard/user_uploads/${file.name}`,
              name: file.name,
              path: `/shared/agentboard/user_uploads/${file.name}`,
              mime: file.type,
            }))
          }
          onSend={() => {}}
          onStop={() => {}}
          onSelectMode={() => {}}
          onSelectConfigOption={() => {}}
        />
      )
    })

    const fileInput = renderer.root.findByProps({ 'data-testid': 'chat-file-input' })
    const photo = new File(['jpg-bytes'], '42541.jpg', { type: 'image/jpeg' })
    await act(async () => {
      fileInput.props.onChange({ target: { files: [photo], value: '42541.jpg' } })
      await Promise.resolve()
    })

    const thumbContainer = renderer.root.findByProps({ 'data-testid': 'composer-image-preview' })
    const img = thumbContainer.findByType('img')
    expect(img.props.alt).toBe('42541.jpg')
    expect(String(img.props.src)).toMatch(/^(blob:|\/api\/files\/preview)/)

    const previewBtn = thumbContainer.findAllByType('button')[0]!
    act(() => {
      previewBtn.props.onClick()
    })
    expect(previewed).toHaveLength(1)
    expect(previewed[0]?.name).toBe('42541.jpg')
    expect(previewed[0]?.url).toBe(img.props.src)

    act(() => {
      renderer.unmount()
    })
  })

  test('ChatComposer supports mid-turn message insertion while running and renders queue actions', async () => {
    const sent: string[] = []
    const promoted: string[] = []
    const removed: string[] = []
    let renderer!: TestRenderer.ReactTestRenderer

    await act(async () => {
      renderer = TestRenderer.create(
        <ChatComposer
          running
          agentName="Antigravity"
          configOptions={[]}
          modes={null}
          commands={[]}
          queuedMessages={[
            {
              id: 'q-1',
              text: '顺便检查一下单元测试',
              createdAt: new Date().toISOString(),
            },
          ]}
          onSend={(text) => {
            sent.push(text)
          }}
          onPromoteQueued={(id) => promoted.push(id)}
          onRemoveQueued={(id) => removed.push(id)}
          onStop={() => {}}
          onSelectMode={() => {}}
          onSelectConfigOption={() => {}}
        />
      )
    })

    // Queue list renders item with non-destructive promote and remove buttons
    const queueList = renderer.root.findByProps({ 'data-testid': 'composer-queue-list' })
    expect(instanceText(queueList)).toContain('顺便检查一下单元测试')

    const promoteBtn = renderer.root.findByProps({ 'data-testid': 'queue-promote-q-1' })
    expect(instanceText(promoteBtn)).toContain('立即插入')
    expect(promoteBtn.props['aria-label']).toBe('立即插入会话')
    expect(promoteBtn.props.title).toContain('不会终止正在运行的子代理或脚本')

    act(() => {
      promoteBtn.props.onClick()
      renderer.root.findByProps({ 'data-testid': 'queue-remove-q-1' }).props.onClick()
    })
    expect(promoted).toEqual(['q-1'])
    expect(removed).toEqual(['q-1'])

    // While running with empty input, only Stop button is shown
    expect(renderer.root.findAllByProps({ 'data-testid': 'chat-stop-button' })).toHaveLength(1)
    expect(renderer.root.findAllByProps({ 'data-testid': 'chat-send-button' })).toHaveLength(0)

    // Typing while running reveals the insert-send button alongside Stop and allows Enter submit
    const textarea = renderer.root.findByProps({ 'data-testid': 'chat-composer-input' })
    await act(async () => {
      textarea.props.onChange({ target: { value: '补充一个要求' } })
    })
    expect(renderer.root.findAllByProps({ 'data-testid': 'chat-stop-button' })).toHaveLength(1)
    const sendButtons = renderer.root.findAllByProps({ 'data-testid': 'chat-send-button' })
    expect(sendButtons).toHaveLength(1)
    expect(sendButtons[0]!.props['aria-label']).toBe('插入会话')
    expect(sendButtons[0]!.props.title).toContain('不会终止正在运行的子代理或脚本')

    await act(async () => {
      textarea.props.onKeyDown({
        key: 'Enter',
        shiftKey: false,
        nativeEvent: { isComposing: false },
        preventDefault: () => {},
      })
      await Promise.resolve()
    })
    expect(sent).toEqual(['补充一个要求'])

    act(() => {
      renderer.unmount()
    })
  })
})

describe('ChatPane home hero & image previews', () => {
  const originalLoadChatDetail = useChatStore.getState().loadChatDetail

  afterEach(() => {
    useChatStore.setState({ loadChatDetail: originalLoadChatDetail })
  })

  test('renders Gemini-style empty home screen with colorful logo, prompt, and preserved cwd path', async () => {
    const emptyChat: AcpChatSummary = {
      id: 'chat-home-1',
      systemUser: 'zyh',
      slot: null,
      agentId: 'agy',
      acpSessionId: null,
      cwd: '/shared/agentboard',
      title: '新聊天',
      pinned: false,
      archived: false,
      modeId: null,
      configOptions: [],
      modes: null,
      commands: [],
      liveStatus: 'idle',
      lastMessagePreview: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }

    useChatStore.setState({
      chats: [emptyChat],
      detailsById: {
        'chat-home-1': { ...emptyChat, messages: [], activeTurn: null },
      },
      loadChatDetail: async () => ({ ...emptyChat, messages: [], activeTurn: null }),
    })

    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(<ChatPane chatId="chat-home-1" systemUser="zyh" />)
      await Promise.resolve()
    })

    const pane = renderer.root.findByProps({ 'data-testid': 'chat-pane' })
    expect(pane.props['data-empty']).toBe('true')
    expect(String(pane.props.className)).toContain('ab-chat-home-bg')

    const homeEmpty = renderer.root.findByProps({ 'data-testid': 'chat-home-empty' })
    expect(instanceText(homeEmpty)).toContain('需要我为你做些什么？')
    expect(homeEmpty.findByProps({ 'aria-label': 'Antigravity' }).props['data-colorful']).toBe('true')

    const cwdBtn = renderer.root.findByProps({ 'data-testid': 'chat-home-cwd' })
    expect(instanceText(cwdBtn)).toContain('/shared/agentboard')

    act(() => {
      renderer.unmount()
    })
  })

  test('the chat header menu holds session actions only', async () => {
    const chat: AcpChatSummary = {
      id: 'chat-menu-1',
      systemUser: 'zyh',
      slot: null,
      agentId: 'agy',
      acpSessionId: null,
      cwd: '/shared/agentboard',
      title: '菜单',
      pinned: false,
      archived: false,
      modeId: null,
      configOptions: [],
      modes: null,
      commands: [],
      liveStatus: 'idle',
      lastMessagePreview: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    const detail = { ...chat, messages: [], activeTurn: null }
    useChatStore.setState({ chats: [chat], detailsById: { [chat.id]: detail }, loadChatDetail: async () => detail })

    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(<ChatPane chatId={chat.id} systemUser="zyh" />)
      await Promise.resolve()
    })
    act(() => {
      renderer.root.findByProps({ 'aria-label': '更多会话操作' }).props.onClick()
    })
    const ids = renderer.root
      .findAll((node) => node.type === 'button' && String(node.props['data-testid']).startsWith('session-menu-'))
      .map((node) => String(node.props['data-testid']).slice('session-menu-'.length))
    expect(ids).toEqual(['rename', 'togglePin', 'fork', 'resume', 'exportMarkdown', 'end'])

    act(() => {
      renderer.unmount()
    })
  })

  test('renders image thumbnails in user messages and opens inline lightbox preview on click', async () => {
    const activeChat: AcpChatSummary = {
      id: 'chat-img-1',
      systemUser: 'zyh',
      slot: null,
      agentId: 'agy',
      acpSessionId: null,
      cwd: '/shared/agentboard',
      title: '图片对话',
      pinned: false,
      archived: false,
      modeId: null,
      configOptions: [],
      modes: null,
      commands: [],
      liveStatus: 'idle',
      lastMessagePreview: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }

    const detail = {
      ...activeChat,
      activeTurn: null,
      messages: [
        {
          id: 'msg-user-1',
          chatId: 'chat-img-1',
          role: 'user' as const,
          content: '看看这张图',
          parts: [],
          attachments: [
            {
              id: '/shared/agentboard/user_uploads/42541.jpg',
              name: '42541.jpg',
              path: '/shared/agentboard/user_uploads/42541.jpg',
              mime: 'image/jpeg',
            },
            {
              id: '/shared/agentboard/README.md',
              name: 'README.md',
              path: '/shared/agentboard/README.md',
              mime: 'text/markdown',
            },
          ],
          createdAt: new Date().toISOString(),
        },
      ],
    }

    useChatStore.setState({
      chats: [activeChat],
      detailsById: { 'chat-img-1': detail },
      loadChatDetail: async () => detail,
    })

    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(<ChatPane chatId="chat-img-1" systemUser="zyh" />)
      await Promise.resolve()
    })

    const pane = renderer.root.findByProps({ 'data-testid': 'chat-pane' })
    expect(pane.props['data-empty']).toBeUndefined()

    const previewBtn = renderer.root.findByProps({ 'data-testid': 'user-message-image-preview' })
    const img = previewBtn.findByType('img')
    expect(img.props.alt).toBe('42541.jpg')
    expect(String(img.props.src)).toContain('/api/files/preview?')
    expect(String(img.props.src)).toContain('42541.jpg')
    expect(instanceText(renderer.root)).toContain('README.md')

    // Click thumbnail opens lightbox modal
    act(() => {
      previewBtn.props.onClick()
    })
    const lightbox = renderer.root.findByProps({ 'data-testid': 'chat-image-lightbox' })
    expect(lightbox.findByType('img').props.alt).toBe('42541.jpg')

    // Close button dismisses lightbox
    const closeBtn = lightbox.findByProps({ 'aria-label': '关闭图片预览' })
    act(() => {
      closeBtn.props.onClick()
    })
    expect(renderer.root.findAllByProps({ 'data-testid': 'chat-image-lightbox' })).toHaveLength(0)

    act(() => {
      renderer.unmount()
    })
  })

  test('executes /resume command to open modal, list resumable sessions, and restore a chosen session', async () => {
    const originalFetch = globalThis.fetch
    const originalResumeSession = useChatStore.getState().resumeSession
    const switchedTo: string[] = []

    const emptyChat: AcpChatSummary = {
      id: 'chat-resume-cur',
      systemUser: 'zyh',
      slot: null,
      agentId: 'agy',
      acpSessionId: null,
      cwd: '/shared/agentboard',
      title: '新聊天',
      pinned: false,
      archived: false,
      modeId: null,
      configOptions: [],
      modes: null,
      commands: [],
      liveStatus: 'idle',
      lastMessagePreview: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }

    const restoredChat: AcpChatSummary = {
      ...emptyChat,
      id: 'chat-restored-1',
      acpSessionId: 'sess-remote-1',
      title: '昨天的重构对话',
    }

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/resumable')) {
        return new Response(
          JSON.stringify({
            sessions: [
              {
                sessionId: 'sess-remote-1',
                cwd: '/shared/agentboard',
                title: '昨天的重构对话',
                updatedAt: new Date().toISOString(),
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      return new Response(JSON.stringify({}), { status: 200 })
    }) as typeof fetch

    useChatStore.setState({
      chats: [emptyChat],
      detailsById: { 'chat-resume-cur': { ...emptyChat, messages: [], activeTurn: null } },
      loadChatDetail: async () => ({ ...emptyChat, messages: [], activeTurn: null }),
      resumeSession: async () => ({
        chat: restoredChat,
        detail: { ...restoredChat, messages: [], activeTurn: null },
        switched: true,
      }),
    })

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <ChatPane
            chatId="chat-resume-cur"
            systemUser="zyh"
            onForked={(newId) => switchedTo.push(newId)}
          />
        )
        await Promise.resolve()
      })

      const textarea = renderer.root.findByProps({ 'data-testid': 'chat-composer-input' })
      await act(async () => {
        textarea.props.onChange({ target: { value: '/resume' } })
      })
      await act(async () => {
        textarea.props.onKeyDown({
          key: 'Enter',
          shiftKey: false,
          nativeEvent: { isComposing: false },
          preventDefault: () => {},
        })
        await flushUpdates()
      })

      const modal = renderer.root.findByProps({ 'data-testid': 'chat-resume-modal' })
      expect(instanceText(modal)).toContain('昨天的重构对话')

      const itemBtn = modal.findByProps({ 'data-testid': 'resume-session-item-sess-remote-1' })
      await act(async () => {
        await itemBtn.props.onClick()
        await Promise.resolve()
      })
      expect(switchedTo).toEqual(['chat-restored-1'])
      expect(renderer.root.findAllByProps({ 'data-testid': 'chat-resume-modal' })).toHaveLength(0)
    } finally {
      globalThis.fetch = originalFetch
      useChatStore.setState({ resumeSession: originalResumeSession })
      act(() => {
        renderer?.unmount()
      })
    }
  })
})

describe('chatStore message & session race protections', () => {
  const baseChat: AcpChatSummary = {
    id: 'chat-race-1',
    systemUser: 'alice',
    slot: 'default',
    agentId: 'agy',
    acpSessionId: 'acp-race-1',
    cwd: '/tmp/proj',
    title: 'Race Test',
    pinned: false,
    archived: false,
    modeId: 'auto',
    configOptions: [],
    modes: null,
    commands: [],
    liveStatus: 'idle',
    lastMessagePreview: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }

  test('in-flight loadChatDetail does not overwrite a newly sent message or active liveTurn', async () => {
    const originalFetch = globalThis.fetch
    const OriginalEventSource = globalThis.EventSource
    let resolveDetail!: (res: Response) => void
    let detailCalls = 0

    class MockEventSource {
      onmessage: ((ev: MessageEvent) => void) | null = null
      onerror: (() => void) | null = null
      close() {}
    }

    globalThis.EventSource = MockEventSource as unknown as typeof EventSource
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/api/chats/chat-race-1/messages') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            queued: false,
            userMessage: {
              id: 'u-new',
              chatId: 'chat-race-1',
              role: 'user',
              content: '刚发的新消息',
              parts: [{ type: 'text', id: 'p-new', text: '刚发的新消息' }],
              createdAt: '2026-01-01T00:01:00.000Z',
            },
            queuedMessages: [],
            chat: { ...baseChat, liveStatus: 'running', updatedAt: '2026-01-01T00:01:00.000Z' },
          }),
          { status: 202, headers: { 'content-type': 'application/json' } }
        )
      }
      if (url.includes('/api/chats/chat-race-1')) {
        detailCalls += 1
        if (detailCalls === 1) {
          return await new Promise<Response>((resolve) => {
            resolveDetail = resolve
          })
        }
        return new Response(
          JSON.stringify({
            chat: {
              ...baseChat,
              liveStatus: 'running',
              updatedAt: '2026-01-01T00:01:00.000Z',
              messages: [
                {
                  id: 'u-old',
                  chatId: 'chat-race-1',
                  role: 'user',
                  content: '旧消息',
                  parts: [{ type: 'text', id: 'p-old', text: '旧消息' }],
                  createdAt: '2026-01-01T00:00:10.000Z',
                },
                {
                  id: 'u-new',
                  chatId: 'chat-race-1',
                  role: 'user',
                  content: '刚发的新消息',
                  parts: [{ type: 'text', id: 'p-new', text: '刚发的新消息' }],
                  createdAt: '2026-01-01T00:01:00.000Z',
                },
              ],
              activeTurn: { startedAt: 1000, parts: [], waitingPermission: false },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response('{}', { status: 200 })
    }) as typeof fetch

    try {
      useChatStore.setState({
        chats: [baseChat],
        detailsById: {},
        liveTurns: {},
        loadingChatIds: {},
        errorByChatId: {},
      })

      // 1. Start slow GET /api/chats/chat-race-1
      const staleLoad = useChatStore.getState().loadChatDetail('chat-race-1', 'alice', { force: true })
      // 2. While GET is still in flight, user sends a new message
      await useChatStore.getState().sendMessage('chat-race-1', {
        systemUser: 'alice',
        text: '刚发的新消息',
      })
      // 3. Stale GET finally returns old snapshot (only u-old, activeTurn: null)
      resolveDetail(
        new Response(
          JSON.stringify({
            chat: {
              ...baseChat,
              messages: [
                {
                  id: 'u-old',
                  chatId: 'chat-race-1',
                  role: 'user',
                  content: '旧消息',
                  parts: [{ type: 'text', id: 'p-old', text: '旧消息' }],
                  createdAt: '2026-01-01T00:00:10.000Z',
                },
              ],
              activeTurn: null,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      )
      await staleLoad

      const state = useChatStore.getState()
      const ids = state.detailsById['chat-race-1']?.messages.map((m) => m.id) ?? []
      expect(ids).toContain('u-old')
      expect(ids).toContain('u-new')
      expect(state.liveTurns['chat-race-1']).toBeDefined()
    } finally {
      globalThis.fetch = originalFetch
      globalThis.EventSource = OriginalEventSource
    }
  })

  test('a forced reload gets the finished reply while an older request hangs or fails', async () => {
    const originalFetch = globalThis.fetch
    const id = 'chat-hung-1'
    const msg = (mid: string, role: 'user' | 'assistant', at: string) => ({
      id: mid, chatId: id, role, content: mid, createdAt: at,
      parts: [{ type: 'text' as const, id: `p-${mid}`, text: mid }],
    })
    const question = msg('u-1', 'user', '2026-01-01T00:00:10.000Z')
    const reply = msg('a-1', 'assistant', '2026-01-01T00:00:40.000Z')
    const respond = (messages: unknown[]) =>
      new Response(JSON.stringify({ chat: { ...baseChat, id, messages, activeTurn: null } }), {
        headers: { 'content-type': 'application/json' },
      })
    let answerHung!: (res: Response) => void
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      // 1: stuck on the connection the phone lost; 2: fails while the network returns.
      if (calls === 1) return new Promise<Response>((resolve) => (answerHung = resolve))
      if (calls === 2) throw new TypeError('Failed to fetch')
      return respond([question, reply])
    }) as unknown as typeof fetch
    const ids = () => useChatStore.getState().detailsById[id]?.messages.map((m) => m.id)
    try {
      useChatStore.setState({
        chats: [{ ...baseChat, id }],
        detailsById: { [id]: { ...baseChat, id, messages: [question], activeTurn: null } },
        liveTurns: {},
      })
      const load = () =>
        useChatStore.getState().loadChatDetail(id, 'alice', { force: true, silent: true })
      const hung = load()
      await load()
      expect(ids()).toEqual(['u-1'])
      // The failed reload retries by itself.
      await new Promise((resolve) => setTimeout(resolve, 1_100))
      expect(ids()).toEqual(['u-1', 'a-1'])
      // The old response arriving last must not remove the reply again.
      answerHung(respond([question]))
      await hung
      expect(ids()).toEqual(['u-1', 'a-1'])
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('SSE bare reconcile end fetches completed assistant reply instead of swallowing it, and loadChats preserves newly created chats', async () => {
    const originalFetch = globalThis.fetch
    const OriginalEventSource = globalThis.EventSource
    let emitSseMessage: ((ev: MessageEvent) => void) | null = null
    let resolveList!: (res: Response) => void

    class MockEventSource {
      onmessage: ((ev: MessageEvent) => void) | null = null
      onerror: (() => void) | null = null
      constructor() {
        emitSseMessage = (ev: MessageEvent) => {
          this.onmessage?.(ev)
        }
      }
      close() {}
    }

    globalThis.EventSource = MockEventSource as unknown as typeof EventSource
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/api/chats') && init?.method === 'POST' && !url.includes('/messages')) {
        return new Response(
          JSON.stringify({
            chat: {
              ...baseChat,
              id: 'chat-brand-new',
              title: '刚刚新建的会话',
              updatedAt: '2026-01-01T00:05:00.000Z',
            },
          }),
          { status: 201, headers: { 'content-type': 'application/json' } }
        )
      }
      if (url.includes('/api/chats/chat-race-1')) {
        return new Response(
          JSON.stringify({
            chat: {
              ...baseChat,
              liveStatus: 'idle',
              updatedAt: '2026-01-01T00:02:00.000Z',
              messages: [
                {
                  id: 'a-done',
                  chatId: 'chat-race-1',
                  role: 'assistant',
                  content: '后台已完成的回复',
                  parts: [{ type: 'text', id: 't-1', text: '后台已完成的回复' }],
                  createdAt: '2026-01-01T00:02:00.000Z',
                },
              ],
              activeTurn: null,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      if (url.includes('/api/chats')) {
        return await new Promise<Response>((resolve) => {
          resolveList = resolve
        })
      }
      return new Response('{}', { status: 200 })
    }) as typeof fetch

    try {
      useChatStore.setState({
        chats: [baseChat],
        detailsById: {
          'chat-race-1': { ...baseChat, messages: [], activeTurn: null },
        },
        liveTurns: {
          'chat-race-1': {
            startedAt: 1,
            parts: [{ type: 'text', id: 't-1', text: '部分文本' }],
            waitingPermission: false,
          },
        },
      })

      // Attach stream -> receive turn_start (resets parts) -> receive reconcile end
      useChatStore.getState().attachStream('chat-race-1', 'alice')
      expect(emitSseMessage).not.toBeNull()
      emitSseMessage!({
        data: JSON.stringify({ type: 'turn_start', chatId: 'chat-race-1', startedAt: 2 }),
      } as MessageEvent)
      await Promise.resolve()
      expect(useChatStore.getState().liveTurns['chat-race-1']?.parts).toEqual([])

      emitSseMessage!({
        data: JSON.stringify({ type: 'end', reconcile: true }),
      } as MessageEvent)
      await new Promise((r) => setTimeout(r, 20))
      expect(
        useChatStore.getState().detailsById['chat-race-1']?.messages.map((m) => m.content)
      ).toEqual(['后台已完成的回复'])

      // Stale loadChats started BEFORE createChat must not drop the newly created chat
      const staleList = useChatStore.getState().loadChats({
        systemUser: 'alice',
        slot: 'default',
        includeArchived: true,
      })
      await useChatStore.getState().createChat({
        systemUser: 'alice',
        slot: 'default',
        agentId: 'agy',
        cwd: '/tmp/proj',
      })
      resolveList(
        new Response(JSON.stringify({ chats: [baseChat] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      )
      await staleList
      expect(useChatStore.getState().chats.map((c) => c.id)).toContain('chat-brand-new')
    } finally {
      globalThis.fetch = originalFetch
      globalThis.EventSource = OriginalEventSource
    }
  })

  test('ChatBackgroundTasksBar supports collapsing/expanding, entering subagent sessions, and inspecting shell output', async () => {
    const originalFetch = globalThis.fetch
    const stopped: string[] = []
    const enteredSubagents: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/api/chats/chat-bg-1/tasks/shell-1/output')) {
        return new Response(
          JSON.stringify({
            task: {
              id: 'shell-1',
              kind: 'shell',
              name: '后台 Shell',
              description: 'v3:214 续跑',
              status: 'running',
              canStop: true,
              outputFilePath: '/tmp/v3-214.output',
              startedAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:01:00.000Z',
            },
            output: 'Round 2 passed (1.94 CNY)\n',
            truncated: false,
            source: 'file',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      if (url.includes('/api/chats/chat-bg-1/tasks/sub-1/output')) {
        return new Response(
          JSON.stringify({
            task: {
              id: 'sub-1',
              kind: 'subagent',
              name: 'QA 审查员',
              description: '检查布局回归',
              status: 'running',
              canStop: true,
              startedAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:01:00.000Z',
            },
            output: '',
            truncated: false,
            source: 'stream',
            messages: [
              {
                id: 'sub-prompt',
                chatId: 'sub-1',
                role: 'user',
                content: '请检查布局回归',
                parts: [{ type: 'text', id: 'p1', text: '请检查布局回归' }],
                createdAt: '2026-01-01T00:00:00.000Z',
              },
            ],
            activeParts: [
              { type: 'tool', id: 't1', title: 'Read layout.ts', status: 'completed' },
              { type: 'text', id: 'tx1', text: '发现一处边距偏移。' },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response('{}', { status: 200 })
    }) as typeof fetch

    let renderer: TestRenderer.ReactTestRenderer | null = null
    let subRenderer: TestRenderer.ReactTestRenderer | null = null
    try {
      act(() => {
        renderer = TestRenderer.create(
          <ChatBackgroundTasksBar
            chatId="chat-bg-1"
            systemUser="alice"
            tasks={[
              {
                id: 'shell-1',
                kind: 'shell',
                name: '后台 Shell',
                description: 'v3:214 续跑',
                status: 'running',
                canStop: true,
                outputFilePath: '/tmp/v3-214.output',
                startedAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:01:00.000Z',
              },
              {
                id: 'sub-1',
                kind: 'subagent',
                name: 'QA 审查员',
                description: '检查布局回归',
                status: 'running',
                canStop: true,
                startedAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:01:00.000Z',
              },
              {
                id: 'old-1',
                kind: 'shell',
                name: '历史命令',
                description: '已结束的历史任务',
                status: 'stopped',
                canStop: false,
                startedAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:30.000Z',
              },
            ]}
            onEnterSubagent={(id) => enteredSubagents.push(id)}
            onStopTask={(id) => {
              stopped.push(id)
            }}
          />
        )
      })

      expect(renderer!.root.findByProps({ 'data-testid': 'chat-background-tasks-bar' })).toBeTruthy()
      expect(renderer!.root.findByProps({ 'data-testid': 'bg-task-pill-shell-1' })).toBeTruthy()
      expect(renderer!.root.findByProps({ 'data-testid': 'bg-task-pill-sub-1' })).toBeTruthy()
      // Ended task is hidden behind the history toggle when running tasks exist
      expect(renderer!.root.findAllByProps({ 'data-testid': 'bg-task-pill-old-1' })).toHaveLength(0)

      // Clicking subagent pill enters subagent session view instead of shell modal
      act(() => {
        renderer!.root.findByProps({ 'data-testid': 'bg-task-open-sub-1' }).props.onClick()
      })
      expect(enteredSubagents).toEqual(['sub-1'])

      // Collapse & expand bar
      act(() => {
        renderer!.root.findByProps({ 'data-testid': 'bg-tasks-toggle' }).props.onClick()
      })
      expect(renderer!.root.findAllByProps({ 'data-testid': 'bg-tasks-list' })).toHaveLength(0)
      act(() => {
        renderer!.root.findByProps({ 'data-testid': 'bg-tasks-toggle' }).props.onClick()
      })
      expect(renderer!.root.findAllByProps({ 'data-testid': 'bg-tasks-list' })).toHaveLength(1)

      // Open live output inspector for shell-1
      const openBtn = renderer!.root.findByProps({ 'data-testid': 'bg-task-open-shell-1' })
      await act(async () => {
        openBtn.props.onClick()
        await Promise.resolve()
        await Promise.resolve()
      })
      const outputPre = renderer!.root.findByProps({ 'data-testid': 'chat-task-inspector-output' })
      expect(outputPre.props.children).toContain('Round 2 passed')

      // Stop sub-1
      const stopBtn = renderer!.root.findByProps({ 'data-testid': 'bg-task-stop-sub-1' })
      await act(async () => {
        stopBtn.props.onClick()
        await Promise.resolve()
      })
      expect(stopped).toEqual(['sub-1'])

      // Render SubagentSessionView and verify prompt + live parts + back button
      let backed = false
      await act(async () => {
        subRenderer = TestRenderer.create(
          <SubagentSessionView
            chatId="chat-bg-1"
            systemUser="alice"
            parentTitle="主会话"
            task={{
              id: 'sub-1',
              kind: 'subagent',
              name: 'QA 审查员',
              description: '检查布局回归',
              status: 'running',
              canStop: true,
              startedAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:01:00.000Z',
            }}
            onBack={() => {
              backed = true
            }}
          />
        )
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(subRenderer!.root.findByProps({ 'data-testid': 'subagent-session-view' })).toBeTruthy()
      expect(subRenderer!.root.findByProps({ 'data-testid': 'subagent-live-parts' })).toBeTruthy()
      act(() => {
        subRenderer!.root.findByProps({ 'data-testid': 'subagent-back-button' }).props.onClick()
      })
      expect(backed).toBe(true)
    } finally {
      globalThis.fetch = originalFetch
      act(() => {
        renderer?.unmount()
        subRenderer?.unmount()
      })
    }
  })

  test('ChatPane transitions from loading/missing chat to loaded chat without hook mismatch (#310), intercepts file:// links in-app, and tracks unread completion', async () => {
    const originalFetch = globalThis.fetch
    const openedFiles: Array<{ path: string; line?: number }> = []
    useChatStore.setState({
      chats: [],
      detailsById: {},
      liveTurns: {},
      loadingChatIds: { 'c-slot-switch': true },
      errorByChatId: {},
      unreadChatIds: [],
      selectedChatId: null,
    })

    const loadedDetail: AcpChatDetail = {
      id: 'c-slot-switch',
      systemUser: 'zyh',
      slot: 'default',
      agentId: 'claude',
      cwd: '/shared/agentboard',
      title: 'Slot Switch Chat',
      acpSessionId: null,
      modeId: null,
      pinned: false,
      archived: false,
      liveStatus: 'idle',
      lastMessagePreview: '',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      messages: [],
      configOptions: [],
      modes: null,
      commands: [],
      queuedMessages: [],
      backgroundTasks: [],
      activeTurn: null,
    }

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ detail: loadedDetail }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as unknown as typeof fetch

    let renderer: TestRenderer.ReactTestRenderer | null = null
    let partsRenderer: TestRenderer.ReactTestRenderer | null = null
    try {
      // First render with chat missing (e.g. during slot switch)
      await act(async () => {
        renderer = TestRenderer.create(<ChatPane chatId="c-slot-switch" systemUser="zyh" />)
      })
      // Second render once chat loads must NOT throw React #310
      await act(async () => {
        useChatStore.setState({
          chats: [loadedDetail],
          detailsById: {
            'c-slot-switch': loadedDetail,
          },
          loadingChatIds: { 'c-slot-switch': false },
        })
        await flushUpdates()
      })
      expect(renderer!.root.findByProps({ 'data-testid': 'chat-pane' })).toBeTruthy()

      // Verify file:// links are NOT stripped by react-markdown and do NOT open target="_blank"
      act(() => {
        partsRenderer = TestRenderer.create(
          <ChatPartsView
            parts={[
              {
                type: 'text',
                id: 'p-file-link',
                text: 'See [ChatPane.tsx](file:///shared/agentboard/src/client/components/chat/ChatPane.tsx#L10-L20) and [Docs](https://example.com)',
              },
            ]}
            onOpenFile={(path, line) => openedFiles.push({ path, line })}
          />
        )
      })
      const links = partsRenderer!.root.findAllByType('a')
      const fileLink = links.find((a) => instanceText(a).includes('ChatPane.tsx'))!
      const webLink = links.find((a) => instanceText(a).includes('Docs'))!
      expect(fileLink.props.target).toBeUndefined()
      expect(webLink.props.target).toBe('_blank')
      let prevented = false
      act(() => {
        fileLink.props.onClick({
          preventDefault: () => {
            prevented = true
          },
          stopPropagation: () => {},
        })
      })
      expect(prevented).toBe(true)
      expect(openedFiles).toEqual([
        { path: '/shared/agentboard/src/client/components/chat/ChatPane.tsx', line: 10 },
      ])

      // Verify unread completion highlight state marks non-selected chat and clears on select
      useChatStore.setState({ selectedChatId: 'other-chat', unreadChatIds: [] })
      useChatStore.getState().noteChatCompleted('c-slot-switch')
      expect(useChatStore.getState().unreadChatIds).toContain('c-slot-switch')
      useChatStore.getState().setSelectedChatId('c-slot-switch')
      expect(useChatStore.getState().unreadChatIds).not.toContain('c-slot-switch')
    } finally {
      globalThis.fetch = originalFetch
      act(() => {
        renderer?.unmount()
        partsRenderer?.unmount()
      })
    }
  })

  test('chatStore.sendMessage applies steered previousMessage + userMessage in order whether HTTP resolves before or after SSE end without wiping liveTurns parts', async () => {
    const originalFetch = globalThis.fetch
    const OriginalEventSource = globalThis.EventSource
    const streams: Array<{ emit: (payload: unknown) => void; closed: boolean }> = []
    let resolvePendingSend: ((res: Response) => void) | null = null
    let sendCallCount = 0

    class MockEventSource {
      onmessage: ((ev: MessageEvent) => void) | null = null
      onerror: (() => void) | null = null
      constructor() {
        const entry = {
          emit: (payload: unknown) => {
            this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent)
          },
          closed: false,
        }
        streams.push(entry)
      }
      close() {
        const idx = streams.length - 1
        if (idx >= 0) streams[idx]!.closed = true
      }
    }

    const u0 = {
      id: 'u-0',
      chatId: 'chat-race-1',
      role: 'user' as const,
      content: '初始问题',
      parts: [{ type: 'text' as const, id: 'p-u0', text: '初始问题' }],
      createdAt: '2026-01-01T00:00:10.000Z',
    }
    const prevMsg1 = {
      id: 'a-settled-1',
      chatId: 'chat-race-1',
      role: 'assistant' as const,
      content: '前半段输出',
      parts: [{ type: 'text' as const, id: 'p-a1', text: '前半段输出' }],
      createdAt: '2026-01-01T00:00:20.000Z',
    }
    const userMsg1 = {
      id: 'u-steer-1',
      chatId: 'chat-race-1',
      role: 'user' as const,
      content: '插话 1',
      parts: [{ type: 'text' as const, id: 'p-u1', text: '插话 1' }],
      createdAt: '2026-01-01T00:00:30.000Z',
    }
    const finalMsg1 = {
      id: 'a-final-1',
      chatId: 'chat-race-1',
      role: 'assistant' as const,
      content: '插话 1 的完整回复',
      parts: [{ type: 'text' as const, id: 'p-af1', text: '插话 1 的完整回复' }],
      createdAt: '2026-01-01T00:00:40.000Z',
    }
    const prevMsg2 = {
      id: 'a-settled-2',
      chatId: 'chat-race-1',
      role: 'assistant' as const,
      content: '第二轮前半段',
      parts: [{ type: 'text' as const, id: 'p-a2', text: '第二轮前半段' }],
      createdAt: '2026-01-01T00:01:10.000Z',
    }
    const userMsg2 = {
      id: 'u-steer-2',
      chatId: 'chat-race-1',
      role: 'user' as const,
      content: '插话 2',
      parts: [{ type: 'text' as const, id: 'p-u2', text: '插话 2' }],
      createdAt: '2026-01-01T00:01:20.000Z',
    }

    globalThis.EventSource = MockEventSource as unknown as typeof EventSource
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/api/chats/chat-race-1/messages') && init?.method === 'POST') {
        sendCallCount += 1
        if (sendCallCount === 1) {
          return new Response(
            JSON.stringify({
              steered: true,
              previousMessage: prevMsg1,
              userMessage: userMsg1,
              queued: false,
              queuedMessages: [],
              chat: { ...baseChat, liveStatus: 'running', updatedAt: '2026-01-01T00:00:30.000Z' },
            }),
            { status: 202, headers: { 'content-type': 'application/json' } }
          )
        }
        return await new Promise<Response>((resolve) => {
          resolvePendingSend = resolve
        })
      }
      return new Response('{}', { status: 200 })
    }) as typeof fetch

    try {
      // Order 1: HTTP resolves BEFORE SSE end
      useChatStore.setState({
        chats: [{ ...baseChat, liveStatus: 'running' }],
        detailsById: {
          'chat-race-1': {
            ...baseChat,
            liveStatus: 'running',
            messages: [u0],
            activeTurn: { startedAt: 100, parts: [], waitingPermission: false },
            queuedMessages: [],
          },
        },
        liveTurns: {
          'chat-race-1': {
            startedAt: 100,
            parts: [{ type: 'text', id: 'p-a1', text: '前半段输出' }],
            waitingPermission: false,
          },
        },
      })

      useChatStore.getState().attachStream('chat-race-1', 'alice')
      expect(streams).toHaveLength(1)

      await useChatStore.getState().sendMessage('chat-race-1', {
        systemUser: 'alice',
        text: '插话 1',
      })

      let state = useChatStore.getState()
      expect(state.detailsById['chat-race-1']?.messages.map((m) => m.id)).toEqual([
        'u-0',
        'a-settled-1',
        'u-steer-1',
      ])
      expect(state.liveTurns['chat-race-1']?.parts).toEqual([])
      expect(streams).toHaveLength(2)

      // Steered turn streams and completes on the new SSE stream
      streams[1]!.emit({
        type: 'part',
        part: { type: 'text', id: 'p-af1', text: '插话 1 的完整回复' },
      })
      streams[1]!.emit({
        type: 'end',
        message: finalMsg1,
        cancelled: false,
      })

      state = useChatStore.getState()
      expect(state.detailsById['chat-race-1']?.messages.map((m) => m.id)).toEqual([
        'u-0',
        'a-settled-1',
        'u-steer-1',
        'a-final-1',
      ])

      // Order 2: SSE end (handoff) arrives BEFORE HTTP resolves, with live streamed parts on new turn
      useChatStore.getState().attachStream('chat-race-1', 'alice')
      expect(streams).toHaveLength(3)

      const pendingHttp = useChatStore.getState().sendMessage('chat-race-1', {
        systemUser: 'alice',
        text: '插话 2',
      })
      // Wait for fetch to be invoked and set resolvePendingSend
      await new Promise((r) => setTimeout(r, 10))
      expect(resolvePendingSend).not.toBeNull()

      // SSE handoff end arrives first
      streams[2]!.emit({
        type: 'end',
        message: prevMsg2,
        nextUserMessage: userMsg2,
        queuedMessages: [],
        cancelled: false,
      })
      // Microtask re-attaches stream #4 for the new steered turn
      await new Promise((r) => setTimeout(r, 10))
      expect(streams).toHaveLength(4)

      // New steered turn starts streaming live parts before HTTP resolves
      streams[3]!.emit({
        type: 'part',
        part: { type: 'text', id: 'p-live-2', text: '已开始流式回答' },
      })

      // Now HTTP POST resolves
      resolvePendingSend!(
        new Response(
          JSON.stringify({
            steered: true,
            previousMessage: prevMsg2,
            userMessage: userMsg2,
            queued: false,
            queuedMessages: [],
            chat: { ...baseChat, liveStatus: 'running', updatedAt: '2026-01-01T00:01:20.000Z' },
          }),
          { status: 202, headers: { 'content-type': 'application/json' } }
        )
      )
      await pendingHttp

      state = useChatStore.getState()
      expect(state.detailsById['chat-race-1']?.messages.map((m) => m.id)).toEqual([
        'u-0',
        'a-settled-1',
        'u-steer-1',
        'a-final-1',
        'a-settled-2',
        'u-steer-2',
      ])
      // Must NOT wipe streamed liveTurns parts or open a redundant stream
      expect(state.liveTurns['chat-race-1']?.parts).toEqual([
        { type: 'text', id: 'p-live-2', text: '已开始流式回答' },
      ])
      expect(streams).toHaveLength(4)
    } finally {
      globalThis.fetch = originalFetch
      globalThis.EventSource = OriginalEventSource
    }
  })

  test('ChatPane opens FilePreviewModal on mobile (fileTabsAvailable=false) when tapping a Markdown file link', async () => {
    const originalFetch = globalThis.fetch
    const requestedUrls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      requestedUrls.push(url)
      if (url.includes('/files/resolve')) {
        return new Response(
          JSON.stringify({
            path: '/home/alice/notes.md',
            name: 'notes.md',
            type: 'file',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      if (url.includes('/files/content')) {
        return new Response('# Notes\nHello mobile', {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        })
      }
      return new Response(JSON.stringify({ chat: mobileDetail }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    const mobileChat: AcpChatSummary = {
      id: 'chat-mobile-file',
      systemUser: 'alice',
      slot: 'default',
      agentId: 'agy',
      acpSessionId: 'acp-mobile-file',
      cwd: '/home/alice',
      title: '移动端文件链接测试',
      pinned: false,
      archived: false,
      modeId: null,
      configOptions: [],
      modes: null,
      commands: [],
      liveStatus: 'idle',
      lastMessagePreview: '查看 notes.md',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:10.000Z',
    }
    const mobileDetail: AcpChatDetail = {
      ...mobileChat,
      messages: [
        {
          id: 'm-1',
          chatId: mobileChat.id,
          role: 'assistant',
          content: '请查看 [notes.md](file:///home/alice/notes.md#L12)',
          parts: [
            {
              type: 'text',
              id: 'p-1',
              text: '请查看 [notes.md](file:///home/alice/notes.md#L12)',
            },
          ],
          createdAt: '2026-01-01T00:00:10.000Z',
        },
      ],
      activeTurn: null,
      queuedMessages: [],
    }

    useWorkspaceStore.setState({ fileTabsAvailable: false, fileRequest: null })
    useChatStore.setState({
      chats: [mobileChat],
      detailsById: { [mobileChat.id]: mobileDetail },
      selectedChatId: mobileChat.id,
      liveTurns: {},
    })

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <ChatPane chatId={mobileChat.id} systemUser="alice" />
        )
        await flushUpdates()
      })

      const fileLinks = renderer.root.findAll(
        (node) =>
          node.type === 'a' &&
          typeof node.props?.href === 'string' &&
          node.props.href.includes('/home/alice/notes.md')
      )
      expect(fileLinks.length).toBeGreaterThan(0)

      await act(async () => {
        fileLinks[0]!.props.onClick({
          preventDefault: () => {},
          stopPropagation: () => {},
        })
        await flushUpdates()
        await flushUpdates()
      })

      // On mobile (fileTabsAvailable=false), must open FilePreviewModal instead of queuing an unconsumed fileRequest
      expect(useWorkspaceStore.getState().fileRequest).toBeNull()
      const previewModals = renderer.root.findAllByProps({ 'data-testid': 'file-preview-modal' })
      expect(previewModals.length).toBe(1)
      expect(requestedUrls.some((u) => u.includes('/files/resolve') && u.includes('notes.md'))).toBe(
        true
      )
    } finally {
      act(() => {
        renderer?.unmount()
      })
      globalThis.fetch = originalFetch
      useWorkspaceStore.setState({ fileTabsAvailable: false, fileRequest: null })
    }
  })

  test('chatStore.attachStream coalesces a burst of 2,000 SSE delta/tasks events into a single store update', async () => {
    const OriginalEventSource = globalThis.EventSource
    let emit!: (payload: unknown) => void
    class BurstEventSource {
      onmessage: ((ev: MessageEvent) => void) | null = null
      onerror: (() => void) | null = null
      constructor() {
        emit = (payload: unknown) => {
          this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent)
        }
      }
      close() {}
    }

    globalThis.EventSource = BurstEventSource as unknown as typeof EventSource
    const chatId = 'chat-burst-1'
    const burstChat: AcpChatSummary = {
      id: chatId,
      systemUser: 'alice',
      slot: 'default',
      agentId: 'agy',
      acpSessionId: 'acp-burst-1',
      cwd: '/home/alice',
      title: 'Burst SSE Test',
      pinned: false,
      archived: false,
      modeId: null,
      configOptions: [],
      modes: null,
      commands: [],
      liveStatus: 'running',
      lastMessagePreview: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }

    useChatStore.setState({
      chats: [burstChat],
      detailsById: {
        [chatId]: {
          ...burstChat,
          messages: [],
          activeTurn: { startedAt: 1, parts: [], waitingPermission: false },
          queuedMessages: [],
        },
      },
      liveTurns: { [chatId]: { startedAt: 1, parts: [], waitingPermission: false } },
    })

    let storeUpdates = 0
    const unsubStore = useChatStore.subscribe(() => {
      storeUpdates += 1
    })

    try {
      useChatStore.getState().attachStream(chatId, 'alice')
      emit({ type: 'turn_start', chatId, startedAt: 123 })
      emit({ type: 'part', part: { type: 'text', id: 'text-1', text: '' } })
      for (let i = 0; i < 1500; i += 1) {
        emit({ type: 'text_delta', partId: 'text-1', delta: 'x' })
      }
      for (let i = 0; i < 500; i += 1) {
        emit({
          type: 'tasks',
          tasks: [
            {
              id: 'bg-1',
              kind: 'subagent',
              name: `tick-${i}`,
              status: 'running',
              startedAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:01.000Z',
            },
          ],
        })
      }

      // Wait for microtask/batched flush
      await new Promise((r) => originalSetTimeout(r, 80))

      expect(storeUpdates).toBe(1)
      const live = useChatStore.getState().liveTurns[chatId]
      expect(live?.parts[0]).toEqual({ type: 'text', id: 'text-1', text: 'x'.repeat(1500) })
      expect(useChatStore.getState().detailsById[chatId]?.backgroundTasks?.[0]?.name).toBe(
        'tick-499'
      )
    } finally {
      unsubStore()
      emit({ type: 'end', cancelled: true })
      globalThis.EventSource = OriginalEventSource
    }
  })

  test('ChatPane keeps main chat mounted and restores scroll position when returning from SubagentSessionView', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/tasks/sub-1/output')) {
        return new Response(
          JSON.stringify({
            task: subTask,
            output: 'subagent log',
            truncated: false,
            source: 'stream',
            messages: [],
            activeParts: [],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response(JSON.stringify({ chat: subDetail }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    const subTask = {
      id: 'sub-1',
      kind: 'subagent' as const,
      name: 'Researcher',
      status: 'running' as const,
      canStop: true,
      startedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:05.000Z',
    }
    const subChat: AcpChatSummary = {
      id: 'chat-sub-scroll',
      systemUser: 'alice',
      slot: 'default',
      agentId: 'claude',
      acpSessionId: 'acp-sub-scroll',
      cwd: '/home/alice',
      title: 'Subagent Scroll Test',
      pinned: false,
      archived: false,
      modeId: null,
      configOptions: [],
      modes: null,
      commands: [],
      liveStatus: 'idle',
      lastMessagePreview: 'reply',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:10.000Z',
    }
    const subDetail: AcpChatDetail = {
      ...subChat,
      messages: [
        {
          id: 'm-1',
          chatId: subChat.id,
          role: 'assistant',
          content: 'Long conversation content',
          parts: [{ type: 'text', id: 'p-1', text: 'Long conversation content' }],
          createdAt: '2026-01-01T00:00:10.000Z',
        },
      ],
      activeTurn: null,
      queuedMessages: [],
      backgroundTasks: [subTask],
    }

    useChatStore.setState({
      chats: [subChat],
      detailsById: { [subChat.id]: subDetail },
      selectedChatId: subChat.id,
      liveTurns: {},
    })

    const scrollEl = {
      scrollTop: 420,
      scrollHeight: 2000,
      clientHeight: 600,
      scrollTo(opts: { top?: number }) {
        if (typeof opts?.top === 'number') this.scrollTop = opts.top
      },
    }

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => {
        renderer = TestRenderer.create(<ChatPane chatId={subChat.id} systemUser="alice" />, {
          createNodeMock: (el) => {
            if (el.type === 'div' && typeof el.props?.onScroll === 'function') {
              return scrollEl
            }
            return null
          },
        })
        await flushUpdates()
      })

      // User scrolled to middle (not pinned to bottom)
      const scroller = renderer.root.find((n) => n.type === 'div' && typeof n.props?.onScroll === 'function')
      act(() => {
        scrollEl.scrollTop = 420
        scroller.props.onScroll()
      })

      // Open subagent session via ChatBackgroundTasksBar
      const enterBtn = renderer.root.findByProps({ 'data-testid': 'bg-task-open-sub-1' })
      await act(async () => {
        enterBtn.props.onClick()
        await flushUpdates()
      })

      expect(renderer.root.findByProps({ 'data-testid': 'subagent-session-view' })).toBeTruthy()
      // Main chat pane stays mounted underneath (overlay pattern)
      expect(renderer.root.findByProps({ 'data-testid': 'chat-pane' })).toBeTruthy()

      // Simulate browser resetting scrollTop while hidden/covered and click Back
      scrollEl.scrollTop = 0
      const backBtn = renderer.root.findByProps({ 'data-testid': 'subagent-back-button' })
      await act(async () => {
        backBtn.props.onClick()
        await flushUpdates()
      })

      expect(renderer.root.findAllByProps({ 'data-testid': 'subagent-session-view' })).toHaveLength(0)
      expect(scrollEl.scrollTop).toBe(420)
    } finally {
      act(() => {
        renderer?.unmount()
      })
      globalThis.fetch = originalFetch
    }
  })

  test('automatically loads older messages when scrolling up near the top and preserves scroll anchor', async () => {
    const olderChat: AcpChatDetail = {
      id: 'chat-older-scroll',
      systemUser: 'alice',
      slot: 'default',
      agentId: 'agy',
      acpSessionId: 'sess-older',
      cwd: '/repo',
      title: 'Long History Chat',
      pinned: false,
      archived: false,
      modeId: null,
      configOptions: [],
      modes: null,
      commands: [],
      liveStatus: 'idle',
      lastMessagePreview: 'Latest reply',
      createdAt: '2026-12-19T00:00:00.000Z',
      updatedAt: '2026-12-19T00:05:00.000Z',
      hasMoreMessages: true,
      totalMessages: 40,
      messages: [
        {
          id: 'm-10',
          chatId: 'chat-older-scroll',
          role: 'user',
          content: 'Question 10',
          parts: [{ type: 'text', id: 't-10', text: 'Question 10' }],
          createdAt: '2026-12-19T00:04:00.000Z',
        },
        {
          id: 'm-11',
          chatId: 'chat-older-scroll',
          role: 'assistant',
          content: 'Answer 10',
          parts: [{ type: 'text', id: 't-11', text: 'Answer 10' }],
          createdAt: '2026-12-19T00:05:00.000Z',
        },
      ],
      activeTurn: null,
    }

    const scrollEl = {
      scrollTop: 1200,
      scrollHeight: 1800,
      clientHeight: 600,
      scrollTo: ({ top }: { top?: number }) => {
        if (typeof top === 'number') scrollEl.scrollTop = top
      },
    }

    let loadOlderCalls = 0
    const originalLoadOlder = useChatStore.getState().loadOlderMessages
    const originalLoadDetail = useChatStore.getState().loadChatDetail

    useChatStore.setState({
      chats: [olderChat],
      detailsById: { [olderChat.id]: olderChat },
      selectedChatId: olderChat.id,
      loadingOlderByChatId: {},
      loadChatDetail: async () => olderChat,
      loadOlderMessages: async (id) => {
        loadOlderCalls += 1
        // Simulate prepending older messages expanding scrollHeight by +500px
        scrollEl.scrollHeight += 500
        const current = useChatStore.getState().detailsById[id]!
        useChatStore.setState({
          detailsById: {
            ...useChatStore.getState().detailsById,
            [id]: {
              ...current,
              hasMoreMessages: false,
              messages: [
                {
                  id: 'm-1',
                  chatId: id,
                  role: 'user',
                  content: 'Older question',
                  parts: [{ type: 'text', id: 't-1', text: 'Older question' }],
                  createdAt: '2026-12-19T00:01:00.000Z',
                },
                ...current.messages,
              ],
            },
          },
        })
        return 1
      },
    })

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => {
        renderer = TestRenderer.create(<ChatPane chatId={olderChat.id} systemUser="alice" />, {
          createNodeMock: (el) => {
            if (el.type === 'div' && typeof el.props?.onScroll === 'function') {
              return scrollEl
            }
            return null
          },
        })
        await flushUpdates()
      })

      // Initial mount pinned to bottom must NOT trigger loadOlderMessages
      expect(loadOlderCalls).toBe(0)

      const scroller = renderer.root.find((n) => n.type === 'div' && typeof n.props?.onScroll === 'function')

      // Scrolling up into the top threshold (<= 200px) auto-triggers loadOlderMessages
      await act(async () => {
        scrollEl.scrollTop = 120
        scroller.props.onScroll()
        await flushUpdates()
      })

      expect(loadOlderCalls).toBe(1)
      // Scroll anchor preserved: prevTop (120) + delta (500) = 620
      expect(scrollEl.scrollTop).toBe(620)
      expect(instanceText(renderer.root)).toContain('Older question')
    } finally {
      act(() => {
        renderer?.unmount()
      })
      useChatStore.setState({
        loadOlderMessages: originalLoadOlder,
        loadChatDetail: originalLoadDetail,
      })
    }
  })
})
