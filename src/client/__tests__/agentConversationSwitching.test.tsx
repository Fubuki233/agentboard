import { describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type {
  AgentConversationSnapshot,
  ClientMessage,
  ServerMessage,
} from '../../shared/types'
import { useAgentConversation } from '../hooks/useAgentConversation'

function snapshot(
  sessionId: string,
  content: string
): AgentConversationSnapshot {
  return {
    sessionId,
    threadId: `thread-${sessionId}`,
    revision: 1,
    status: 'ready',
    models: [],
    items: [{ id: `user-${sessionId}`, kind: 'user', content }],
    pendingRequests: [],
  }
}

describe('useAgentConversation session switching', () => {
  test('restores a previously viewed session from the local snapshot cache', async () => {
    const sent: ClientMessage[] = []
    let listener: ((message: ServerMessage) => void) | undefined
    let current: ReturnType<typeof useAgentConversation> | undefined
    const sendMessage = (message: ClientMessage) => sent.push(message)
    const subscribe = (next: (message: ServerMessage) => void) => {
      listener = next
      return () => {
        if (listener === next) listener = undefined
      }
    }

    function Harness({ sessionId }: { sessionId: string }) {
      current = useAgentConversation({
        enabled: true,
        sessionId,
        connectionStatus: 'connected',
        connectionEpoch: 1,
        sendMessage,
        subscribe,
      })
      return null
    }

    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(<Harness sessionId="one" />)
    })
    act(() => listener?.({ type: 'agent-snapshot', snapshot: snapshot('one', 'First') }))

    await act(async () => {
      renderer.update(<Harness sessionId="two" />)
    })
    act(() => listener?.({ type: 'agent-snapshot', snapshot: snapshot('two', 'Second') }))

    await act(async () => {
      renderer.update(<Harness sessionId="one" />)
    })
    expect(current?.snapshot?.sessionId).toBe('one')
    expect(current?.snapshot?.items[0]?.content).toBe('First')
    expect(sent.at(-1)).toEqual({ type: 'agent-attach', sessionId: 'one' })

    act(() => renderer.unmount())
  })
})
