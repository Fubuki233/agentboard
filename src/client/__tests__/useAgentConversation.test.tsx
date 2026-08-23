import { describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type {
  AgentConversationSnapshot,
  ClientMessage,
  ServerMessage,
} from '../../shared/types'
import { useAgentConversation } from '../hooks/useAgentConversation'

describe('useAgentConversation', () => {
  test('periodically checks the server revision and clears the timer on detach', async () => {
    const originalSetInterval = globalThis.setInterval
    const originalClearInterval = globalThis.clearInterval
    let intervalCallback: (() => void) | undefined
    let cleared = false
    globalThis.setInterval = ((handler: TimerHandler, timeout?: number) => {
      expect(timeout).toBe(5_000)
      if (typeof handler === 'function') intervalCallback = handler as () => void
      return 123 as unknown as ReturnType<typeof setInterval>
    }) as unknown as typeof setInterval
    globalThis.clearInterval = ((timer: ReturnType<typeof setInterval>) => {
      if (timer === (123 as unknown as ReturnType<typeof setInterval>)) cleared = true
    }) as typeof clearInterval

    const sent: ClientMessage[] = []
    const sendMessage = (message: ClientMessage) => sent.push(message)
    let listener: ((message: ServerMessage) => void) | undefined
    const subscribe = (next: (message: ServerMessage) => void) => {
      listener = next
      return () => {
        listener = undefined
      }
    }
    function Harness() {
      useAgentConversation({
        enabled: true,
        sessionId: 'session-1',
        connectionStatus: 'connected',
        connectionEpoch: 1,
        sendMessage,
        subscribe,
      })
      return null
    }

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => {
        renderer = TestRenderer.create(<Harness />)
      })
      act(() => listener?.({
        type: 'agent-snapshot',
        snapshot: {
          sessionId: 'session-1',
          threadId: 'thread-1',
          revision: 9,
          status: 'working',
          models: [],
          items: [],
          pendingRequests: [],
        },
      }))
      act(() => intervalCallback?.())
      expect(sent.at(-1)).toEqual({
        type: 'agent-sync',
        sessionId: 'session-1',
        revision: 9,
      })
      act(() => renderer.unmount())
      expect(cleared).toBe(true)
    } finally {
      globalThis.setInterval = originalSetInterval
      globalThis.clearInterval = originalClearInterval
    }
  })

  test('applies every raw App Server delta immediately and in order', async () => {
    const sent: ClientMessage[] = []
    let listener: ((message: ServerMessage) => void) | undefined
    let conversation: ReturnType<typeof useAgentConversation> | undefined
    const sendMessage = (message: ClientMessage) => sent.push(message)
    const subscribe = (next: (message: ServerMessage) => void) => {
      listener = next
      return () => {
        listener = undefined
      }
    }

    function Harness() {
      conversation = useAgentConversation({
        enabled: true,
        sessionId: 'session-1',
        connectionStatus: 'connected',
        connectionEpoch: 1,
        sendMessage,
        subscribe,
      })
      return null
    }

    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(<Harness />)
    })
    act(() => listener?.({
      type: 'agent-snapshot',
      snapshot: {
        sessionId: 'session-1',
        threadId: 'thread-1',
        revision: 1,
        status: 'working',
        models: [],
        items: [],
        pendingRequests: [],
      },
    }))

    act(() => listener?.({
      type: 'agent-delta',
      delta: {
        sessionId: 'session-1',
        itemId: 'assistant-1',
        kind: 'assistant',
        delta: 'First',
        revision: 2,
      },
    }))
    expect(conversation?.snapshot?.items[0]?.content).toBe('First')

    act(() => listener?.({
      type: 'agent-delta',
      delta: {
        sessionId: 'session-1',
        itemId: 'assistant-1',
        kind: 'assistant',
        delta: ' second',
        revision: 3,
      },
    }))
    expect(conversation?.snapshot?.items[0]?.content).toBe('First second')

    act(() => listener?.({
      type: 'agent-delta',
      delta: {
        sessionId: 'session-1',
        itemId: 'assistant-1',
        kind: 'assistant',
        delta: ' after gap',
        revision: 5,
      },
    }))
    expect(conversation?.snapshot?.items[0]?.content).toBe('First second')
    expect(sent.at(-1)).toEqual({
      type: 'agent-sync',
      sessionId: 'session-1',
      revision: 3,
    })

    act(() => listener?.({
      type: 'agent-delta',
      delta: {
        sessionId: 'session-1',
        itemId: 'assistant-1',
        kind: 'assistant',
        delta: ' duplicate',
        revision: 3,
      },
    }))
    expect(conversation?.snapshot?.items[0]?.content).toBe('First second')

    act(() => renderer.unmount())
  })

  test('shows an active-turn submission as queued before the server snapshot arrives', async () => {
    const sent: ClientMessage[] = []
    let listener: ((message: ServerMessage) => void) | undefined
    let conversation: ReturnType<typeof useAgentConversation> | undefined
    const sendMessage = (message: ClientMessage) => sent.push(message)
    const subscribe = (next: (message: ServerMessage) => void) => {
      listener = next
      return () => {
        listener = undefined
      }
    }

    function Harness() {
      conversation = useAgentConversation({
        enabled: true,
        sessionId: 'session-1',
        connectionStatus: 'connected',
        connectionEpoch: 1,
        sendMessage,
        subscribe,
      })
      return null
    }

    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(<Harness />)
    })
    const snapshot: AgentConversationSnapshot = {
      sessionId: 'session-1',
      threadId: 'thread-1',
      status: 'working',
      activeTurnId: 'turn-active',
      models: [],
      items: [],
      pendingRequests: [],
    }
    act(() => listener?.({ type: 'agent-snapshot', snapshot }))
    act(() => conversation?.submit('Queued follow-up'))

    const start = sent.find((message) => message.type === 'agent-turn-start')
    expect(start).toMatchObject({
      type: 'agent-turn-start',
      sessionId: 'session-1',
      text: 'Queued follow-up',
    })
    expect(start?.type === 'agent-turn-start' && start.clientUserMessageId)
      .toBeTruthy()
    expect(conversation?.snapshot?.items.at(-1)).toMatchObject({
      id: start?.type === 'agent-turn-start' ? start.clientUserMessageId : '',
      content: 'Queued follow-up',
      status: 'queued',
    })

    act(() => listener?.({
      type: 'agent-snapshot',
      snapshot: {
        ...snapshot,
        items: [
          {
            id: 'server-user-id',
            kind: 'user',
            content: 'Queued follow-up',
          },
          {
            id: 'assistant-reply',
            kind: 'assistant',
            content: 'Queued message answered',
          },
        ],
      },
    }))
    expect(conversation?.snapshot?.items).toHaveLength(2)
    expect(conversation?.snapshot?.items.some((item) => item.status === 'queued'))
      .toBe(false)
    expect(conversation?.snapshot?.items.at(-1)?.content)
      .toBe('Queued message answered')

    act(() => renderer.unmount())
  })
})
