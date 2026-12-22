import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { AcpChatSummary } from '@shared/acp'
import NewSessionPage from '../components/chat/NewSessionPage'
import { useChatStore } from '../stores/chatStore'
import { useSettingsStore } from '../stores/settingsStore'

const globalAny = globalThis as typeof globalThis & {
  window?: Window & typeof globalThis
  document?: Document
}

const originalWindow = globalAny.window
const originalDocument = globalAny.document
const originalChat = useChatStore.getState()
const originalSettings = useSettingsStore.getState()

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

function makeChat(id: string, patch: Partial<AcpChatSummary> = {}): AcpChatSummary {
  return {
    id,
    agentId: 'claude',
    cwd: '/shared/agentboard',
    title: id,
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
    ...patch,
  }
}

const agent = (id: string, name: string, available = true) => ({
  id,
  name,
  available,
  running: false,
  busy: false,
  command: [id],
})

let createChat = mock(async (_input: { agentId: string; cwd: string }) => makeChat('chat-new'))
let sendMessage = mock(async (_id: string, _input: { text: string }) => {})
let deleteChat = mock(async (_id: string) => {})

const mounted: TestRenderer.ReactTestRenderer[] = []

beforeEach(() => {
  createChat = mock(async (_input: { agentId: string; cwd: string }) => makeChat('chat-new'))
  sendMessage = mock(async (_id: string, _input: { text: string }) => {})
  deleteChat = mock(async (_id: string) => {})
  useChatStore.setState({
    agents: [agent('agy', 'Antigravity'), agent('claude', 'Claude Code'), agent('codex', 'Codex')],
    agentsLoaded: true,
    chats: [],
    chatsLoaded: true,
    createChat,
    sendMessage,
    deleteChat,
    updateChat: mock(async () => makeChat('chat-new')),
    loadAgents: mock(async () => {}),
    loadChats: mock(async () => {}),
  })
  useSettingsStore.setState({ systemUserPaths: {} })
})

afterEach(() => {
  for (const renderer of mounted.splice(0)) {
    act(() => {
      renderer.unmount()
    })
  }
  useChatStore.setState(originalChat, true)
  useSettingsStore.setState(originalSettings, true)
})

async function mountPage(props: { initialCwd?: string } = { initialCwd: '/shared/agentboard' }) {
  const callbacks = {
    onCreated: mock((_id: string) => {}),
    onOpenChat: mock((_id: string) => {}),
    onCreateTerminal: mock((_cwd: string) => {}),
    onOpenAdvancedTerminal: mock((_cwd: string) => {}),
  }
  let renderer!: TestRenderer.ReactTestRenderer
  await act(async () => {
    renderer = TestRenderer.create(<NewSessionPage systemUser="zyh" {...props} {...callbacks} />, {
      createNodeMock: () => ({
        focus: () => {},
        setSelectionRange: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        style: {},
        scrollHeight: 24,
        value: '',
      }),
    })
  })
  mounted.push(renderer)
  return { root: renderer.root, ...callbacks }
}

/** Host elements only, so a wrapper component forwarding data-testid is not counted twice. */
const hosts = (root: ReactTestInstance, match: (testId: string) => boolean) =>
  root.findAll((node) => typeof node.type === 'string' && match(String(node.props['data-testid'] ?? '')))

function host(root: ReactTestInstance, testId: string): ReactTestInstance {
  const found = hosts(root, (id) => id === testId)
  expect(found).toHaveLength(1)
  return found[0]!
}

async function click(root: ReactTestInstance, testId: string) {
  await act(async () => {
    host(root, testId).props.onClick({ preventDefault: () => {}, stopPropagation: () => {} })
  })
}

async function type(root: ReactTestInstance, value: string) {
  await act(async () => {
    host(root, 'chat-composer-input').props.onChange({ target: { value } })
  })
}

const composerText = (root: ReactTestInstance): string => host(root, 'chat-composer-input').props.value

describe('NewSessionPage', () => {
  test('A1: creates no chat on mount, then creates with the chosen agent and folder, sends and reports', async () => {
    const page = await mountPage()
    expect(createChat).toHaveBeenCalledTimes(0)

    await click(page.root, 'composer-picker-agent')
    await click(page.root, 'composer-option-agent-codex')
    await type(page.root, '修一下登录')
    expect(createChat).toHaveBeenCalledTimes(0)
    await click(page.root, 'chat-send-button')

    expect(createChat).toHaveBeenCalledTimes(1)
    expect(createChat.mock.calls[0]?.[0]).toMatchObject({
      systemUser: 'zyh',
      agentId: 'codex',
      cwd: '/shared/agentboard',
    })
    expect(sendMessage.mock.calls[0]?.[0]).toBe('chat-new')
    expect(sendMessage.mock.calls[0]?.[1]).toMatchObject({ text: '修一下登录' })
    expect(page.onCreated).toHaveBeenCalledWith('chat-new')
  })

  test('A3: when creation fails the text stays and an error is shown', async () => {
    createChat.mockImplementation(async () => {
      throw new Error('create failed')
    })
    const page = await mountPage()

    await type(page.root, '保留这段文字')
    await click(page.root, 'chat-send-button')

    expect(composerText(page.root)).toBe('保留这段文字')
    host(page.root, 'new-session-error')
    expect(sendMessage).toHaveBeenCalledTimes(0)
    expect(page.onCreated).toHaveBeenCalledTimes(0)
  })

  test('A3: when the first message fails the text stays and a retry reuses the chat', async () => {
    sendMessage.mockImplementationOnce(async () => {
      throw new Error('send failed')
    })
    const page = await mountPage()

    await type(page.root, '再试一次')
    await click(page.root, 'chat-send-button')

    expect(composerText(page.root)).toBe('再试一次')
    host(page.root, 'new-session-error')
    expect(page.onCreated).toHaveBeenCalledTimes(0)

    await click(page.root, 'chat-send-button')

    expect(createChat).toHaveBeenCalledTimes(1)
    expect(sendMessage).toHaveBeenCalledTimes(2)
    expect(page.onCreated).toHaveBeenCalledWith('chat-new')
  })

  test('A5: an uninstalled agent cannot be chosen, not even as the default', async () => {
    useChatStore.setState({
      agents: [agent('agy', 'Antigravity', false), agent('claude', 'Claude Code')],
    })
    const page = await mountPage()

    await click(page.root, 'composer-picker-agent')
    for (const option of hosts(page.root, (id) => id === 'composer-option-agent-agy')) {
      expect(option.props.disabled).toBe(true)
    }
    await type(page.root, 'hi')
    await click(page.root, 'chat-send-button')

    expect(createChat.mock.calls[0]?.[0]).toMatchObject({ agentId: 'claude' })
  })

  test('A6: the terminal chip opens a terminal in the chosen folder without creating a chat', async () => {
    const page = await mountPage()

    await click(page.root, 'new-session-terminal')

    expect(page.onCreateTerminal).toHaveBeenCalledTimes(1)
    expect(page.onCreateTerminal.mock.calls[0]?.[0]).toBe('/shared/agentboard')
    expect(createChat).toHaveBeenCalledTimes(0)
  })

  test('A6: without a chosen folder the terminal opens in the default project dir', async () => {
    useSettingsStore.setState({
      systemUserPaths: {
        zyh: { defaultProjectDir: '/srv/default', lastProjectPath: null, recentPaths: [] },
      },
    })
    const page = await mountPage({})

    await click(page.root, 'new-session-terminal')

    expect(page.onCreateTerminal.mock.calls[0]?.[0]).toBe('/srv/default')
  })

  test('A7: lists the three newest non-archived chats and opens the clicked one', async () => {
    const at = (day: number) => `2026-12-${day}T10:00:00.000Z`
    useChatStore.setState({
      chats: [
        makeChat('older', { updatedAt: at(11) }),
        makeChat('third', { updatedAt: at(12) }),
        makeChat('newest', { updatedAt: at(14) }),
        makeChat('second', { updatedAt: at(13) }),
        makeChat('archived', { updatedAt: at(15), archived: true }),
      ],
    })
    const page = await mountPage()

    expect(
      hosts(page.root, (id) => id.startsWith('new-session-recent-')).map((n) => n.props['data-testid'])
    ).toEqual([
      'new-session-recent-newest',
      'new-session-recent-second',
      'new-session-recent-third',
    ])
    await click(page.root, 'new-session-recent-second')
    expect(page.onOpenChat).toHaveBeenCalledWith('second')
  })

  test('A8: a starter chip fills the composer and sends nothing', async () => {
    const page = await mountPage()

    await click(page.root, 'new-session-starter-write')

    expect(composerText(page.root).length).toBeGreaterThan(0)
    expect(createChat).toHaveBeenCalledTimes(0)
    expect(sendMessage).toHaveBeenCalledTimes(0)
  })
})
