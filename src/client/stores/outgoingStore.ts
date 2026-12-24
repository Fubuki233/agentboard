/**
 * Messages that left the composer but that the server has not confirmed yet.
 * They stay in the chat with a spinner until the server has them, or with a
 * resend button once delivery is given up.
 */
import { create } from 'zustand'
import type { AcpChatDetail, ChatAttachment } from '@shared/acp'
import { newClientMessageId } from '../lib/chatApi'
import { useChatStore } from './chatStore'

export interface OutgoingMessage {
  id: string
  text: string
  attachments: ChatAttachment[]
  systemUser?: string
  createdAt: string
  status: 'sending' | 'failed'
  /** Server messages that existed before this one, so an older equal text is not taken for it. */
  knownIds: string[]
}

interface OutgoingState {
  byChatId: Record<string, OutgoingMessage[]>
  /** Resolves when the message is delivered or marked failed; never rejects. */
  send: (
    chatId: string,
    input: { systemUser?: string; text: string; attachments?: ChatAttachment[] }
  ) => Promise<void>
  retry: (chatId: string, id: string) => Promise<void>
}

type DetailMessages = Pick<AcpChatDetail, 'messages' | 'queuedMessages'> | undefined

export const outgoingTiming = {
  /** Longer than the 30 s the server may spend inserting a message into a running turn. */
  requestTimeoutMs: 45_000,
  retryDelaysMs: [1_000, 3_000, 8_000],
  giveUpAfterMs: 60_000,
}

const chains = new Map<string, Promise<void>>()

function serverUserMessages(detail: DetailMessages) {
  return [
    ...(detail?.messages ?? [])
      .filter((m) => m.role === 'user')
      .map((m) => ({ id: m.id, text: m.content, attachments: m.attachments })),
    ...(detail?.queuedMessages ?? []),
  ]
}

function paths(attachments: ChatAttachment[] | undefined): string {
  return (attachments ?? []).map((a) => a.path).join('\n')
}

/** Outgoing id -> id of the server message that is the same message. Each is used once, in order. */
export function matchDelivered(
  outgoing: OutgoingMessage[],
  detail: DetailMessages
): Map<string, string> {
  const matches = new Map<string, string>()
  if (outgoing.length === 0) return matches
  const candidates = serverUserMessages(detail)
  const used = new Set<string>()
  for (const item of outgoing) {
    const found = candidates.find(
      (m) =>
        !used.has(m.id) &&
        !item.knownIds.includes(m.id) &&
        m.text === item.text &&
        paths(m.attachments) === paths(item.attachments)
    )
    if (!found) continue
    used.add(found.id)
    matches.set(item.id, found.id)
  }
  return matches
}

/** The server never answered, as opposed to refusing the message. */
function isConnectionError(err: unknown): boolean {
  return (
    err instanceof TypeError ||
    (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError'))
  )
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export const useOutgoingStore = create<OutgoingState>((set, get) => {
  const update = (chatId: string, fn: (items: OutgoingMessage[]) => OutgoingMessage[]) =>
    set((s) => ({ byChatId: { ...s.byChatId, [chatId]: fn(s.byChatId[chatId] ?? []) } }))

  const find = (chatId: string, id: string) =>
    (get().byChatId[chatId] ?? []).find((m) => m.id === id)

  const match = (chatId: string) =>
    matchDelivered(get().byChatId[chatId] ?? [], useChatStore.getState().detailsById[chatId])

  const settle = (chatId: string, id: string) => {
    const serverId = match(chatId).get(id)
    update(chatId, (items) =>
      items
        .filter((m) => m.id !== id)
        .map((m) => (serverId ? { ...m, knownIds: [...m.knownIds, serverId] } : m))
    )
  }

  const deliver = async (chatId: string, id: string, checkFirst: boolean): Promise<void> => {
    const startedAt = Date.now()
    let mustCheck = checkFirst
    for (let attempt = 0; ; attempt += 1) {
      const item = find(chatId, id)
      if (!item) return
      let clearToSend = true
      if (mustCheck) {
        // An earlier attempt may have arrived with only its answer lost: resend
        // only when the server is reachable and does not have the message.
        const detail = await useChatStore
          .getState()
          .loadChatDetail(chatId, item.systemUser, { force: true, silent: true })
        clearToSend = detail !== null
        if (match(chatId).has(id)) {
          settle(chatId, id)
          return
        }
      }
      if (clearToSend) {
        try {
          await useChatStore.getState().sendMessage(
            chatId,
            {
              systemUser: item.systemUser,
              text: item.text,
              attachments: item.attachments,
              clientMessageId: item.id,
            },
            { timeoutMs: outgoingTiming.requestTimeoutMs }
          )
          settle(chatId, id)
          return
        } catch (err) {
          if (!isConnectionError(err)) break
          // The mark on the message says it; a raw "Failed to fetch" adds nothing.
          useChatStore.getState().clearError(chatId)
          mustCheck = true
        }
      }
      const delays = outgoingTiming.retryDelaysMs
      const delay = delays[Math.min(attempt, delays.length - 1)] ?? 0
      if (Date.now() - startedAt + delay > outgoingTiming.giveUpAfterMs) break
      await wait(delay)
    }
    update(chatId, (items) => items.map((m) => (m.id === id ? { ...m, status: 'failed' } : m)))
  }

  /** One message at a time per chat, so they arrive in the order they were written. */
  const enqueue = (chatId: string, id: string, checkFirst: boolean): Promise<void> => {
    const previous = chains.get(chatId)
    const run = previous
      ? previous.then(() => deliver(chatId, id, checkFirst))
      : deliver(chatId, id, checkFirst)
    chains.set(chatId, run)
    void run.finally(() => {
      if (chains.get(chatId) === run) chains.delete(chatId)
    })
    return run
  }

  return {
    byChatId: {},
    send: (chatId, input) => {
      const id = newClientMessageId()
      const item: OutgoingMessage = {
        id,
        text: input.text.trim(),
        attachments: input.attachments ?? [],
        systemUser: input.systemUser,
        createdAt: new Date().toISOString(),
        status: 'sending',
        knownIds: serverUserMessages(useChatStore.getState().detailsById[chatId]).map((m) => m.id),
      }
      update(chatId, (items) => [...items, item])
      return enqueue(chatId, id, false)
    },
    retry: (chatId, id) => {
      if (find(chatId, id)?.status !== 'failed') return Promise.resolve()
      update(chatId, (items) => items.map((m) => (m.id === id ? { ...m, status: 'sending' } : m)))
      return enqueue(chatId, id, true)
    },
  }
})
