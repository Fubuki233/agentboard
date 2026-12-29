/**
 * PinnedPrompt.tsx - Keeps the prompt being answered in view: once a user message
 * scrolls out above, its text is pinned over the top of the message list. It can be
 * collapsed to a button. Drawn over the list, so pinning never moves the messages.
 */
import { useEffect, useMemo, useState, type RefObject } from 'react'
import { ChevronUpIcon, MessageTextSquare02Icon } from '@untitledui-icons/react/line'
import type { ChatMessage } from '@shared/acp'
import { pinnedPromptId, promptText, type PromptPlace } from '../../lib/pinnedPrompt'
import { usePinnedPromptStore } from '../../stores/pinnedPromptStore'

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
  const prompts = useMemo(
    () => messages.slice(0, mountedEnd).filter((message) => message.role === 'user'),
    [messages, mountedEnd]
  )
  const order = useMemo(() => prompts.map((message) => message.id), [prompts])
  const pinnedId = usePinnedPromptId(scrollRef, order, mountedStart)
  const pinned = prompts.find((message) => message.id === pinnedId)
  const text = pinned ? promptText(pinned) : ''
  if (!text) return null

  return (
    // Takes no height of its own: everything in it hangs over the list below.
    <div className="relative z-10 h-0 shrink-0 px-4 md:px-10">
      <div className="mx-auto flex max-w-[880px] justify-end pt-2">
        {collapsed ? (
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
            className="flex w-full items-start gap-1 rounded-xl border border-border bg-elevated py-1 pl-4 pr-1 shadow-md"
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
        )}
      </div>
    </div>
  )
}
