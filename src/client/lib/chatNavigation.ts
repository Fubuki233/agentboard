/**
 * chatNavigation.ts - Cross-page chat turn jump and single-turn Diff Review tab
 * opening helpers. Uses window CustomEvents so PinnedPrompt, ChatPartsView,
 * useMessageWindow, and TerminalWorkspace stay loosely coupled.
 */
import type { RefObject } from 'react'
import type { ChatTurnDiffFile } from '@shared/acp'
import { useChatStore } from '../stores/chatStore'

export const JUMP_CHAT_MESSAGE_EVENT = 'agentboard:jump-chat-message'
export const OPEN_DIFF_REVIEW_EVENT = 'agentboard:open-diff-review'

export interface JumpChatMessagePayload {
  chatId: string
  messageId: string
}

export interface DiffReviewRequest {
  chatId: string
  systemUser: string
  cwd: string
  messageId?: string
  turnIndex?: number
  title?: string
  initialFile?: string
  diffs?: ChatTurnDiffFile[]
  outputPaths?: string[]
}

export function dispatchJumpChatMessage(payload: JumpChatMessagePayload): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(
    new CustomEvent<JumpChatMessagePayload>(JUMP_CHAT_MESSAGE_EVENT, { detail: payload })
  )
}

export function dispatchOpenDiffReview(payload: DiffReviewRequest): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(
    new CustomEvent<DiffReviewRequest>(OPEN_DIFF_REVIEW_EVENT, { detail: payload })
  )
}

export interface JumpToChatMessageOptions {
  chatId: string
  messageId: string
  systemUser?: string
  scrollRef?: RefObject<HTMLElement | null>
  /** Safety cap on how many older pages to fetch during cross-page jump. */
  maxPages?: number
  /** Optional store adapter override for isolated unit tests. */
  storeAdapter?: {
    getState: () => {
      detailsById: Record<
        string,
        { messages: Array<{ id: string }>; hasMoreMessages?: boolean } | undefined
      >
      loadOlderMessages: (chatId: string, systemUser?: string) => Promise<void>
    }
  }
}

function scrollMessageIntoView(
  scrollRef: RefObject<HTMLElement | null> | undefined,
  messageId: string
): boolean {
  const root = scrollRef?.current
  if (!root || typeof root.querySelector !== 'function') return false
  const target = root.querySelector<HTMLElement>(
    `[data-chat-message-id=${JSON.stringify(messageId)}]`
  )
  if (!target) return false
  if (typeof target.scrollIntoView === 'function') {
    target.scrollIntoView({ block: 'start', behavior: 'smooth' })
  } else if (typeof target.offsetTop === 'number') {
    root.scrollTop = Math.max(0, target.offsetTop - 16)
  }
  if (typeof target.classList?.add === 'function') {
    target.classList.add('ring-2', 'ring-accent/60', 'rounded-xl')
    window.setTimeout(() => {
      target.classList?.remove('ring-2', 'ring-accent/60', 'rounded-xl')
    }, 1500)
  }
  return true
}

/**
 * Ensures `messageId` is loaded (paging older messages via `loadOlderMessages` if
 * it lives on an earlier unloaded page), forces `useMessageWindow` to mount the
 * target range via `JUMP_CHAT_MESSAGE_EVENT`, and scrolls it into view.
 */
export async function jumpToChatMessage(options: JumpToChatMessageOptions): Promise<boolean> {
  const { chatId, messageId, systemUser, scrollRef, maxPages = 50 } = options
  const store = options.storeAdapter ?? useChatStore

  let pagesLoaded = 0
  while (pagesLoaded < maxPages) {
    const detail = store.getState().detailsById[chatId]
    if (!detail) break
    if (detail.messages.some((msg) => msg.id === messageId)) break
    if (!detail.hasMoreMessages) break
    const prevCount = detail.messages.length
    await store.getState().loadOlderMessages(chatId, systemUser)
    pagesLoaded += 1
    const nextDetail = store.getState().detailsById[chatId]
    if (!nextDetail || nextDetail.messages.length <= prevCount) break
  }

  const finalDetail = store.getState().detailsById[chatId]
  const found = finalDetail ? finalDetail.messages.some((msg) => msg.id === messageId) : true
  if (!found) return false

  dispatchJumpChatMessage({ chatId, messageId })

  // Allow React + useMessageWindow to mount the target row, then scroll to it.
  if (scrollRef && typeof window !== 'undefined') {
    let attempts = 0
    const tryScroll = () => {
      attempts += 1
      if (scrollMessageIntoView(scrollRef, messageId)) return
      if (attempts < 8) {
        window.setTimeout(tryScroll, 32)
      }
    }
    window.setTimeout(tryScroll, 16)
  }

  return true
}
