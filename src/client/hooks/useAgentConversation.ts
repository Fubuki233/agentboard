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
  const snapshotCacheRef = useRef(new Map<string, AgentConversationSnapshot>())
  const optimisticSessionIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (!enabled || !sessionId) {
      setSnapshot(null)
      setOptimisticItems([])
      optimisticSessionIdRef.current = null
      snapshotRevisionRef.current = undefined
      return
    }
    const cachedSnapshot = snapshotCacheRef.current.get(sessionId) ?? null
    setSnapshot(cachedSnapshot)
    setOptimisticItems([])
    optimisticSessionIdRef.current = sessionId
    snapshotRevisionRef.current = cachedSnapshot?.revision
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
        snapshotCacheRef.current.set(sessionId, message.snapshot)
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
          const active = current?.sessionId === sessionId
            ? current
            : snapshotCacheRef.current.get(sessionId)
          if (!active) return current
          const itemIndex = active.items.findIndex(
            (item) => item.id === message.delta.itemId
          )
          if (itemIndex < 0) {
            const next: AgentConversationSnapshot = {
              ...active,
              revision: incomingRevision ?? active.revision,
              items: [...active.items, {
                id: message.delta.itemId,
                kind: message.delta.kind,
                content: message.delta.delta,
                status: 'inProgress',
              }],
            }
            snapshotCacheRef.current.set(sessionId, next)
            return next
          }
          const items = [...active.items]
          const item = items[itemIndex]
          if (!item) return active
          items[itemIndex] = {
            ...item,
            content: `${item.content}${message.delta.delta}`,
          }
          const next: AgentConversationSnapshot = {
            ...active,
            revision: incomingRevision ?? active.revision,
            items,
          }
          snapshotCacheRef.current.set(sessionId, next)
          return next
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

  const activeSnapshot = snapshot?.sessionId === sessionId
    ? snapshot
    : sessionId
      ? snapshotCacheRef.current.get(sessionId) ?? null
      : null

  const submit = useCallback((
    text: string,
    attachments: AgentAttachment[] = []
  ) => {
    if (!enabled || !sessionId || connectionStatus !== 'connected') return
    const clientUserMessageId = createClientUserMessageId()
    optimisticSessionIdRef.current = sessionId
    setOptimisticItems((current) => [...current, {
      id: clientUserMessageId,
      kind: 'user',
      content: optimisticMessageContent(text, attachments),
      status: activeSnapshot?.activeTurnId || activeSnapshot?.status === 'working'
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
  }, [activeSnapshot?.activeTurnId, activeSnapshot?.status, connectionStatus, enabled, sendMessage, sessionId])

  const interrupt = useCallback(() => {
    if (!enabled || !sessionId || !activeSnapshot?.activeTurnId) return
    sendMessage({ type: 'agent-turn-interrupt', sessionId })
  }, [activeSnapshot?.activeTurnId, enabled, sendMessage, sessionId])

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
    if (
      !activeSnapshot ||
      optimisticItems.length === 0 ||
      optimisticSessionIdRef.current !== sessionId
    ) return activeSnapshot
    const serverItemIds = new Set(activeSnapshot.items.map((item) => item.id))
    const pending = optimisticItems.filter((item) => !serverItemIds.has(item.id))
    return pending.length > 0
      ? { ...activeSnapshot, items: [...activeSnapshot.items, ...pending] }
      : activeSnapshot
  }, [activeSnapshot, optimisticItems, sessionId])

  return {
    snapshot: visibleSnapshot,
    isReady:
      enabled &&
      connectionStatus === 'connected' &&
      visibleSnapshot != null &&
      visibleSnapshot.status !== 'connecting' &&
      visibleSnapshot.status !== 'error',
    submit,
    interrupt,
    respond,
  }
}
