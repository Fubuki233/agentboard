import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentAttachment,
  AgentConversationItem,
  AgentConversationSnapshot,
  SendClientMessage,
  SubscribeServerMessage,
} from '@shared/types'
import type { ConnectionStatus } from '../stores/sessionStore'

function createClientUserMessageId(): string {
  return globalThis.crypto?.randomUUID?.() ??
    `agentboard-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function optimisticMessageContent(
  text: string,
  attachments: AgentAttachment[]
): string {
  const parts = [text.trim()]
  for (const attachment of attachments) {
    parts.push(
      attachment.mediaType?.startsWith('image/')
        ? `[Image: ${attachment.path}]`
        : `[Attachment: ${attachment.path}]`
    )
  }
  return parts.filter(Boolean).join('\n')
}

function reconcileOptimisticItems(
  optimisticItems: AgentConversationItem[],
  serverItems: AgentConversationItem[]
): AgentConversationItem[] {
  const serverItemIds = new Set(serverItems.map((item) => item.id))
  const unmatchedServerUsers = new Set(
    serverItems.filter((item) => item.kind === 'user').map((item) => item.id)
  )
  return optimisticItems.filter((optimistic) => {
    if (serverItemIds.has(optimistic.id)) return false
    if (optimistic.kind !== 'user') return true
    const contentMatch = serverItems.find((serverItem) =>
      serverItem.kind === 'user' &&
      unmatchedServerUsers.has(serverItem.id) &&
      serverItem.content === optimistic.content
    )
    if (!contentMatch) return true
    unmatchedServerUsers.delete(contentMatch.id)
    return false
  })
}

interface UseAgentConversationOptions {
  enabled: boolean
  sessionId: string | null
  connectionStatus: ConnectionStatus
  connectionEpoch: number
  sendMessage: SendClientMessage
  subscribe: SubscribeServerMessage
}

const AGENT_SYNC_INTERVAL_MS = 5_000

export function useAgentConversation({
  enabled,
  sessionId,
  connectionStatus,
  connectionEpoch,
  sendMessage,
  subscribe,
}: UseAgentConversationOptions) {
  const [snapshot, setSnapshot] = useState<AgentConversationSnapshot | null>(null)
  const [optimisticItems, setOptimisticItems] = useState<AgentConversationItem[]>([])
  const snapshotRevisionRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    if (!enabled || !sessionId) {
      setSnapshot(null)
      setOptimisticItems([])
      snapshotRevisionRef.current = undefined
      return
    }
    setOptimisticItems([])
    snapshotRevisionRef.current = undefined
    return subscribe((message) => {
      if (
        message.type === 'agent-snapshot' &&
        message.snapshot.sessionId === sessionId
      ) {
        const incomingRevision = message.snapshot.revision
        if (
          incomingRevision !== undefined &&
          snapshotRevisionRef.current !== undefined &&
          incomingRevision < snapshotRevisionRef.current
        ) {
          return
        }
        if (incomingRevision !== undefined) {
          snapshotRevisionRef.current = incomingRevision
        }
        setOptimisticItems((current) =>
          reconcileOptimisticItems(current, message.snapshot.items)
        )
        setSnapshot(message.snapshot)
        return
      }
      if (
        message.type === 'agent-delta' &&
        message.delta.sessionId === sessionId
      ) {
        const incomingRevision = message.delta.revision
        if (
          incomingRevision !== undefined &&
          snapshotRevisionRef.current !== undefined &&
          incomingRevision > snapshotRevisionRef.current + 1
        ) {
          // A WebSocket can look OPEN after Android network changes while one
          // or more application messages were lost. Keep the last consistent
          // view and request a full repair snapshot immediately.
          sendMessage({
            type: 'agent-sync',
            sessionId,
            revision: snapshotRevisionRef.current,
          })
          return
        }
        if (
          incomingRevision !== undefined &&
          snapshotRevisionRef.current !== undefined &&
          incomingRevision <= snapshotRevisionRef.current
        ) {
          return
        }
        if (incomingRevision !== undefined) {
          snapshotRevisionRef.current = incomingRevision
        }
        setSnapshot((current) => {
          if (!current || current.sessionId !== sessionId) return current
          const itemIndex = current.items.findIndex(
            (item) => item.id === message.delta.itemId
          )
          if (itemIndex < 0) {
            return {
              ...current,
              revision: incomingRevision ?? current.revision,
              items: [...current.items, {
                id: message.delta.itemId,
                kind: message.delta.kind,
                content: message.delta.delta,
                status: 'inProgress',
              }],
            }
          }
          const items = [...current.items]
          const item = items[itemIndex]
          if (!item) return current
          items[itemIndex] = {
            ...item,
            content: `${item.content}${message.delta.delta}`,
          }
          return {
            ...current,
            revision: incomingRevision ?? current.revision,
            items,
          }
        })
      }
    })
  }, [enabled, sendMessage, sessionId, subscribe])

  useEffect(() => {
    if (!enabled || !sessionId || connectionStatus !== 'connected') return
    sendMessage({ type: 'agent-attach', sessionId })
    const syncTimer = globalThis.setInterval(() => {
      sendMessage({
        type: 'agent-sync',
        sessionId,
        revision: snapshotRevisionRef.current,
      })
    }, AGENT_SYNC_INTERVAL_MS)
    return () => {
      globalThis.clearInterval(syncTimer)
      sendMessage({ type: 'agent-detach', sessionId })
    }
  }, [
    connectionEpoch,
    connectionStatus,
    enabled,
    sendMessage,
    sessionId,
  ])

  const submit = useCallback((
    text: string,
    attachments: AgentAttachment[] = []
  ) => {
    if (!enabled || !sessionId || connectionStatus !== 'connected') return
    const clientUserMessageId = createClientUserMessageId()
    setOptimisticItems((current) => [...current, {
      id: clientUserMessageId,
      kind: 'user',
      content: optimisticMessageContent(text, attachments),
      status: snapshot?.activeTurnId || snapshot?.status === 'working'
        ? 'queued'
        : 'sending',
    }])
    sendMessage({
      type: 'agent-turn-start',
      sessionId,
      text,
      attachments,
      clientUserMessageId,
    })
  }, [connectionStatus, enabled, sendMessage, sessionId, snapshot?.activeTurnId, snapshot?.status])

  const interrupt = useCallback(() => {
    if (!enabled || !sessionId || !snapshot?.activeTurnId) return
    sendMessage({ type: 'agent-turn-interrupt', sessionId })
  }, [enabled, sendMessage, sessionId, snapshot?.activeTurnId])

  const respond = useCallback((
    requestId: string,
    response: {
      decision?: 'accept' | 'acceptForSession' | 'decline' | 'cancel'
      answers?: Record<string, string[]>
    }
  ) => {
    if (!enabled || !sessionId) return
    sendMessage({
      type: 'agent-request-response',
      sessionId,
      requestId,
      ...response,
    })
  }, [enabled, sendMessage, sessionId])

  const visibleSnapshot = useMemo(() => {
    if (!snapshot || optimisticItems.length === 0) return snapshot
    const serverItemIds = new Set(snapshot.items.map((item) => item.id))
    const pending = optimisticItems.filter((item) => !serverItemIds.has(item.id))
    return pending.length > 0
      ? { ...snapshot, items: [...snapshot.items, ...pending] }
      : snapshot
  }, [optimisticItems, snapshot])

  return {
    snapshot: visibleSnapshot,
    isReady:
      enabled &&
      connectionStatus === 'connected' &&
      snapshot != null &&
      snapshot.status !== 'connecting' &&
      snapshot.status !== 'error',
    submit,
    interrupt,
    respond,
  }
}
