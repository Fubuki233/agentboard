import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { AcpChatSummary } from '@shared/acp'
import ChatPane from '../components/chat/ChatPane'
import { useChatStore } from '../stores/chatStore'

const globalAny = globalThis as typeof globalThis & {
  window?: Window & typeof globalThis
  document?: Document
}
const originalWindow = globalAny.window
const originalDocument = globalAny.document
const originalSetTimeout = globalThis.setTimeout
const flushUpdates = () => new Promise((resolve) => originalSetTimeout(resolve, 60))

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

afterAll(async () => {
  await new Promise((resolve) => originalSetTimeout(resolve, 64))
  globalAny.window = originalWindow
  globalAny.document = originalDocument
})

let storeSnapshot: ReturnType<typeof useChatStore.getState>
let sent: Array<{ chatId: string; text: string }> = []
let renderer: TestRenderer.ReactTestRenderer | undefined

beforeEach(() => {
  sent = []
  storeSnapshot = useChatStore.getState()
})

afterEach(() => {
  act(() => {
    renderer?.unmount()
  })
  renderer = undefined
  // Restore the whole store so replaced actions/state don't leak into later test files.
  useChatStore.setState(storeSnapshot, true)
})

function makeChat(overrides: Partial<AcpChatSummary>): AcpChatSummary {
  return {
    id: 'chat-lc',
    systemUser: 'zyh',
    slot: null,
    agentId: 'claude',
    acpSessionId: 'acp-sess-42',
    cwd: '/work/demo',
    title: 't',
    pinned: false,
    archived: false,
    modeId: null,
    configOptions: [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'opus-x',
        options: [{ value: 'opus-x', name: 'Opus Test Model' }],
      },
    ],
    modes: null,
    commands: [{ name: 'compact', description: 'compact' }],
    liveStatus: 'idle',
    lastMessagePreview: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  }
}

async function mount(chat: AcpChatSummary) {
  useChatStore.setState({
    agents: [
      { id: 'claude', name: 'Claude Test Agent', available: true, running: true },
    ] as never,
    chats: [chat],
    detailsById: { [chat.id]: { ...chat, messages: [], activeTurn: null } },
    loadChatDetail: async () => ({ ...chat, messages: [], activeTurn: null }),
    sendMessage: (async (chatId: string, input: { text: string }) => {
      sent.push({ chatId, text: input.text })
    }) as never,
  })
  await act(async () => {
    renderer = TestRenderer.create(<ChatPane chatId={chat.id} systemUser="zyh" />)
    await Promise.resolve()
  })
  return renderer!
}

async function type(r: TestRenderer.ReactTestRenderer, value: string) {
  const textarea = r.root.findByProps({ 'data-testid': 'chat-composer-input' })
  await act(async () => {
    textarea.props.onChange({ target: { value } })
  })
  await act(async () => {
    r.root.findByProps({ 'data-testid': 'chat-composer-input' }).props.onKeyDown({
      key: 'Enter',
      shiftKey: false,
      nativeEvent: { isComposing: false },
      preventDefault: () => {},
    })
    await flushUpdates()
  })
}

const notice = (r: TestRenderer.ReactTestRenderer) =>
  r.root.findAllByProps({ 'data-testid': 'chat-cli-notice' })
const draft = (r: TestRenderer.ReactTestRenderer) =>
  r.root.findByProps({ 'data-testid': 'chat-composer-input' }).props.value

describe('ChatPane local slash commands', () => {
  test('/status is handled locally and shows agent, model, cwd and session id', async () => {
    const r = await mount(makeChat({}))
    await type(r, '/status')
    expect(sent).toHaveLength(0)
    const banners = notice(r)
    expect(banners.length).toBeGreaterThan(0)
    const text = instanceText(banners[0])
    expect(text).toContain('Claude Test Agent')
    expect(text).toContain('Opus Test Model')
    expect(text).toContain('/work/demo')
    expect(text).toContain('acp-sess-42')
  })

  test('regression: "/status" followed by pasted text is not sent to the agent', async () => {
    const r = await mount(makeChat({}))
    await type(r, '/status\n\nsome pasted question')
    expect(sent).toHaveLength(0)
  })

  test('claude chat: command missing from chat.commands is blocked and the draft is kept', async () => {
    const r = await mount(makeChat({}))
    await type(r, '/config')
    expect(sent).toHaveLength(0)
    const banners = notice(r)
    expect(banners.length).toBeGreaterThan(0)
    const text = instanceText(banners[0])
    expect(text).toContain('/config')
    expect(text).toContain('不可用')
    expect(draft(r)).toBe('/config')
  })

  test('claude chat: command listed in chat.commands is still sent', async () => {
    const r = await mount(makeChat({}))
    await type(r, '/compact')
    expect(sent).toEqual([{ chatId: 'chat-lc', text: '/compact' }])
  })

  test('empty chat.commands: unknown command is sent as before', async () => {
    const r = await mount(makeChat({ commands: [] }))
    await type(r, '/doctor')
    expect(sent).toEqual([{ chatId: 'chat-lc', text: '/doctor' }])
  })
})
