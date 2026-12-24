// A message stays visible with a spinner until the server has it, is never sent twice, and can be resent.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { AcpChatDetail, AcpChatSummary, ChatMessage } from '@shared/acp'
import ChatPane from '../components/chat/ChatPane'
import { useChatStore } from '../stores/chatStore'
import { outgoingTiming, useOutgoingStore } from '../stores/outgoingStore'

const chatSnapshot = useChatStore.getState()
const timingSnapshot = { ...outgoingTiming }
const CHAT = 'chat-out'
const now = new Date().toISOString()
const chat: AcpChatSummary = {
  id: CHAT, systemUser: 'zyh', slot: null, agentId: 'claude', acpSessionId: 's', cwd: '/work', title: 't',
  pinned: false, archived: false, modeId: null, configOptions: [], modes: null, commands: [],
  liveStatus: 'idle', lastMessagePreview: null, createdAt: now, updatedAt: now,
}
const userMessage = (id: string, content: string): ChatMessage => ({
  id, chatId: CHAT, role: 'user', content, parts: [], createdAt: now,
})

let server: ChatMessage[]
let reachable: boolean
let calls: string[]
let onSend: (text: string) => Promise<void>
let renderer: TestRenderer.ReactTestRenderer | undefined

const detail = (): AcpChatDetail => ({ ...chat, messages: [...server], activeTurn: null })
const sync = () => useChatStore.setState({ detailsById: { [CHAT]: detail() } })
const accept = (text: string) => {
  server.push(userMessage(`m${server.length}`, text))
  sync()
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 25)) })

beforeEach(() => {
  server = [userMessage('old', '好')]
  reachable = true
  calls = []
  Object.assign(outgoingTiming, { retryDelaysMs: [1], giveUpAfterMs: 5 })
  useOutgoingStore.setState({ byChatId: {} })
  useChatStore.setState({
    agents: [{ id: 'claude', name: 'Claude', available: true, running: true }] as never,
    chats: [chat],
    detailsById: { [CHAT]: detail() },
    loadChatDetail: async () => {
      if (!reachable) return null
      sync()
      return detail()
    },
    sendMessage: async (_chatId, input) => {
      calls.push(input.text)
      await onSend(input.text)
    },
  })
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  Object.assign(outgoingTiming, timingSnapshot)
  useOutgoingStore.setState({ byChatId: {} })
  useChatStore.setState(chatSnapshot, true)
})

async function mount() {
  await act(async () => {
    renderer = TestRenderer.create(<ChatPane chatId={CHAT} systemUser="zyh" />)
  })
  return renderer!.root
}
const labelled = (root: TestRenderer.ReactTestInstance, label: string) =>
  root.findAll((n) => typeof n.type === 'string' && n.props['aria-label'] === label)
const bubbles = (root: TestRenderer.ReactTestInstance, text: string) =>
  root.findAll((n) => typeof n.type === 'string' && n.children.length === 1 && n.children[0] === text).length

describe('messages the server has not confirmed', () => {
  test('show at once with a spinner, then become the server message', async () => {
    let arrive!: () => void
    onSend = (text) => new Promise((resolve) => { arrive = () => { accept(text); resolve() } })
    const root = await mount()
    act(() => void useOutgoingStore.getState().send(CHAT, { systemUser: 'zyh', text: '好' }))
    // The older "好" is not mistaken for this one.
    expect(bubbles(root, '好')).toBe(2)
    expect(labelled(root, '发送中')).toHaveLength(1)

    arrive()
    await settle()
    expect(bubbles(root, '好')).toBe(2)
    expect(labelled(root, '发送中')).toHaveLength(0)
  })

  test('are not sent again when only the answer was lost', async () => {
    onSend = async (text) => {
      accept(text)
      throw new TypeError('Failed to fetch')
    }
    const root = await mount()
    await act(() => useOutgoingStore.getState().send(CHAT, { systemUser: 'zyh', text: 'hello' }))
    expect(calls).toEqual(['hello'])
    expect(bubbles(root, 'hello')).toBe(1)
    expect(labelled(root, '发送中')).toHaveLength(0)
  })

  test('stay visible after giving up and can be resent', async () => {
    onSend = async () => {
      reachable = false
      throw new TypeError('Failed to fetch')
    }
    const root = await mount()
    await act(() => useOutgoingStore.getState().send(CHAT, { systemUser: 'zyh', text: 'hello' }))
    expect(bubbles(root, 'hello')).toBe(1)
    // The server could not be asked, so nothing was sent blindly a second time.
    expect(calls).toEqual(['hello'])

    reachable = true
    onSend = async (text) => accept(text)
    await act(async () => labelled(root, '发送失败，重新发送')[0].props.onClick())
    await settle()
    expect(calls).toEqual(['hello', 'hello'])
    expect(bubbles(root, 'hello')).toBe(1)
    expect(labelled(root, '发送失败，重新发送')).toHaveLength(0)
  })
})
