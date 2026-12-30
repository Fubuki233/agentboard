/**
 * PinnedPrompt.tsx - Keeps the prompt being answered in view: once a user message
 * scrolls out above, its text is pinned over the top of the message list. Also
 * hosts the floating whole-session turn outline toggle (backed by server projections)
 * for cross-page turn jumping and single-turn Diff Review.
 */
import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react'
import { ChevronUpIcon, ListIcon, MessageTextSquare02Icon } from '@untitledui-icons/react/line'
import type { ChatMessage, ChatTurnOutlineEntry } from '@shared/acp'
import { dispatchOpenDiffReview, jumpToChatMessage } from '../../lib/chatNavigation'
import { pinnedPromptId, promptText, type PromptPlace } from '../../lib/pinnedPrompt'
import { useChatStore } from '../../stores/chatStore'
import { usePinnedPromptStore } from '../../stores/pinnedPromptStore'
import TurnOutlinePopover from './TurnOutlinePopover'

// Under a prompt's last line come the bubble's edge and the time: with only those left at
// the top, the text is gone. Reaching far below the list leaves "above" as the only way to
// stop intersecting, so a prompt that jumps past the list in one frame is still reported.
const ABOVE_MARGIN = '-40px 0px 1000000px 0px'
const VISIBLE_MARGIN = '-40px 0px 0px 0px'

function usePinnedPromptId(
  scrollRef: RefObject<HTMLElement | null>,
  order: string[],
  mountedStart: number
): string | null {
  const [pinnedId, setPinnedId] = useState<string | null>(null)
  const orderKey = order.join('\n')

  useEffect(() => {
    const root = scrollRef.current
    if (!root || !orderKey || typeof IntersectionObserver === 'undefined') {
      setPinnedId(null)
      return
    }
    const ids = orderKey.split('\n')
    const elements = new Map<string, Element>()
    for (const element of root.querySelectorAll('[data-chat-message-id]')) {
      elements.set(element.getAttribute('data-chat-message-id') ?? '', element)
    }
    const prompts = ids.flatMap((id) => elements.get(id) ?? [])
    // A prompt without an element is an earlier one that is not mounted yet.
    const places = new Map<string, PromptPlace>(
      ids.filter((id) => !elements.has(id)).map((id) => [id, { above: true, visible: false }])
    )
    if (prompts.length === 0) {
      setPinnedId(pinnedPromptId(ids, places))
      return
    }
    const watch = (rootMargin: string, place: (inside: boolean) => Partial<PromptPlace>) => {
      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const id = entry.target.getAttribute('data-chat-message-id')
            if (!id) continue
            places.set(id, { above: false, visible: false, ...places.get(id), ...place(entry.isIntersecting) })
          }
          setPinnedId(pinnedPromptId(ids, places))
        },
        { root, rootMargin }
      )
      for (const element of prompts) observer.observe(element)
      return observer
    }
    const observers = [
      watch(ABOVE_MARGIN, (inside) => ({ above: !inside })),
      watch(VISIBLE_MARGIN, (inside) => ({ visible: inside })),
    ]
    return () => observers.forEach((observer) => observer.disconnect())
  }, [orderKey, mountedStart, scrollRef])

  return pinnedId
}

export default function PinnedPrompt({
  scrollRef,
  messages,
  mountedStart = 0,
  mountedEnd = messages.length,
}: {
  scrollRef: RefObject<HTMLElement | null>
  messages: ChatMessage[]
  /** The messages from `mountedStart` up to `mountedEnd` are in the list. */
  mountedStart?: number
  mountedEnd?: number
}) {
  const collapsed = usePinnedPromptStore((state) => state.collapsed)
  const setCollapsed = usePinnedPromptStore((state) => state.setCollapsed)
  const [outlineOpen, setOutlineOpen] = useState(false)

  const chatId = messages[0]?.chatId ?? null
  const chatSummary = useChatStore((state) =>
    chatId ? state.chats.find((item) => item.id === chatId) ?? state.detailsById[chatId] : undefined
  )
  const systemUser = chatSummary?.systemUser
  const cwd = chatSummary?.cwd ?? ''

  const prompts = useMemo(
    () => messages.slice(0, mountedEnd).filter((message) => message.role === 'user'),
    [messages, mountedEnd]
  )
  const order = useMemo(() => prompts.map((message) => message.id), [prompts])
  const pinnedId = usePinnedPromptId(scrollRef, order, mountedStart)
  const pinned = prompts.find((message) => message.id === pinnedId)
  const text = pinned ? promptText(pinned) : ''

  const handleJumpToTurn = useCallback(
    (turn: ChatTurnOutlineEntry) => {
      if (!chatId) return
      setOutlineOpen(false)
      void jumpToChatMessage({
        chatId,
        messageId: turn.userMessageId,
        systemUser,
        scrollRef,
      })
    },
    [chatId, scrollRef, systemUser]
  )

  const handleOpenDiffReview = useCallback(
    (turn: ChatTurnOutlineEntry) => {
      if (!chatId) return
      setOutlineOpen(false)
      dispatchOpenDiffReview({
        chatId,
        systemUser: systemUser ?? '',
        cwd,
        messageId: turn.assistantMessageId ?? turn.userMessageId,
        turnIndex: turn.turnIndex,
        title: `第 ${turn.turnIndex} 轮变更`,
        outputPaths: turn.outputPaths,
      })
    },
    [chatId, cwd, systemUser]
  )

  if (!text && !chatId) return null

  return (
    // Takes no height of its own: everything in it hangs over the list below.
    <div className="relative z-10 h-0 shrink-0 px-4 md:px-10">
      <div className="mx-auto flex max-w-[880px] flex-col items-end pt-2">
        <div className="flex w-full items-start justify-end gap-2">
          {text &&
            (collapsed ? (
              <button
                type="button"
                onClick={() => setCollapsed(false)}
                aria-label="展开提示词"
                title="展开提示词"
                data-testid="chat-pinned-prompt-expand"
                className="flex size-[44px] items-center justify-center rounded-full border border-border bg-elevated text-secondary shadow-md transition-colors hover:bg-hover hover:text-primary md:size-8"
              >
                <MessageTextSquare02Icon className="h-5 w-5 md:h-4 md:w-4" aria-hidden="true" />
              </button>
            ) : (
              <div
                data-testid="chat-pinned-prompt"
                className="flex min-w-0 flex-1 items-start gap-1 rounded-xl border border-border bg-elevated py-1 pl-4 pr-1 shadow-md"
              >
                <div
                  key={pinnedId}
                  className="max-h-[84px] min-w-0 flex-1 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words py-1.5 text-[15px] leading-6 text-primary md:text-[14px]"
                >
                  {text}
                </div>
                <button
                  type="button"
                  onClick={() => setCollapsed(true)}
                  aria-label="收起提示词"
                  title="收起提示词"
                  data-testid="chat-pinned-prompt-collapse"
                  className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-primary"
                >
                  <ChevronUpIcon className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            ))}
          {chatId && (
            <button
              type="button"
              onClick={() => setOutlineOpen((open) => !open)}
              aria-label="轮次大纲"
              aria-expanded={outlineOpen}
              title="轮次大纲"
              data-testid="turn-outline-toggle"
              className={`flex h-[44px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] shadow-md transition-colors md:h-8 ${
                outlineOpen
                  ? 'border-accent/60 bg-elevated text-accent'
                  : 'border-border bg-elevated text-secondary hover:bg-hover hover:text-primary'
              }`}
            >
              <ListIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">大纲</span>
            </button>
          )}
        </div>
        {outlineOpen && chatId && (
          <TurnOutlinePopover
            chatId={chatId}
            systemUser={systemUser}
            activeMessageId={pinnedId}
            refreshKey={messages.length}
            onJumpToTurn={handleJumpToTurn}
            onOpenDiffReview={handleOpenDiffReview}
            onClose={() => setOutlineOpen(false)}
          />
        )}
      </div>
    </div>
  )
}
