/**
 * useMessageWindow.ts - Which run of a chat's messages is mounted. A long chat mounted
 * whole blocks the page for seconds, so only the messages around the reader are, and the
 * run extends one step at a time as an edge comes near.
 */
import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react'
import type { ChatMessage } from '@shared/acp'
import { firstPaintStart, screenfulEnd } from '../lib/chatFirstPaint'
import { JUMP_CHAT_MESSAGE_EVENT, type JumpChatMessagePayload } from '../lib/chatNavigation'

/** Extend once less than this many screens are left before an edge... */
const EDGE_SCREENS = 1.5
/** ...and without waiting for other updates once less than this many are. */
const URGENT_SCREENS = 0.5
/** Following the newest messages may leave this many mounted, unless they are short. */
const MAX_FOLLOWED = 40
const MAX_FOLLOWED_SCREENS = 4

interface MessageRange {
  chatId: string
  firstId: string
  /** null: through the newest message, including the ones still to come. */
  lastId: string | null
}

const lastIdBefore = (messages: ChatMessage[], end: number): string | null =>
  end >= messages.length ? null : messages[end - 1]!.id

function openRange(chatId: string, messages: ChatMessage[], openAtId: string | null): MessageRange {
  const at = openAtId ? messages.findIndex((message) => message.id === openAtId) : -1
  return at < 0
    ? { chatId, firstId: messages[firstPaintStart(messages)]!.id, lastId: null }
    : { chatId, firstId: messages[at]!.id, lastId: lastIdBefore(messages, screenfulEnd(messages, at)) }
}

export interface MessageWindow {
  mounted: ChatMessage[]
  /** Index of the first mounted message. */
  start: number
  /** Index after the last mounted message. */
  end: number
  /** The newest message is mounted. */
  atEnd: boolean
  /** Mounts the next messages if an edge is near; call it when the list scrolls. */
  extend: () => void
  /** Goes back to the newest messages only. */
  showNewest: () => void
  /** Drops the older messages that following a chat has piled up. */
  trim: () => void
}

export function useMessageWindow({
  chatId,
  messages,
  scrollRef,
  openAtId = null,
}: {
  chatId: string
  messages: ChatMessage[]
  scrollRef: RefObject<HTMLElement | null>
  /** Message to open the chat at instead of the newest; read only when the chat opens. */
  openAtId?: string | null
}): MessageWindow {
  const [saved, setRange] = useState<MessageRange | null>(null)
  let range = saved?.chatId === chatId ? saved : null
  let start = range ? messages.findIndex((message) => message.id === range!.firstId) : -1
  if (start < 0 && messages.length > 0) {
    // Just opened, or its first message is gone (rewind, reset): then on to the newest.
    range = openRange(chatId, messages, range ? null : openAtId)
    start = messages.findIndex((message) => message.id === range!.firstId)
    setRange(range)
  }
  start = Math.max(0, start)
  const lastId = range?.lastId ?? null
  const last = lastId === null ? -1 : messages.findIndex((message) => message.id === lastId)
  const end = last < 0 ? messages.length : last + 1
  const atEnd = end === messages.length
  const mounted = useMemo(() => messages.slice(start, end), [messages, start, end])
  const firstId = mounted[0]?.id ?? null

  // What mounts above (or the row that loads more) moves the messages on screen: scroll by as
  // much, before the paint.
  const placeRef = useRef<{ chatId: string; id: string; top: number } | null>(null)
  useLayoutEffect(() => {
    const el = scrollRef.current
    const topOf = (id: string) =>
      el?.querySelector?.<HTMLElement>(`[data-chat-message-id=${JSON.stringify(id)}]`)?.offsetTop
    const place = placeRef.current
    if (el && place && place.chatId === chatId) {
      const top = topOf(place.id)
      if (top !== undefined && top !== place.top) el.scrollTop += top - place.top
    }
    const top = firstId === null ? undefined : topOf(firstId)
    placeRef.current = top === undefined ? null : { chatId, id: firstId!, top }
  }, [chatId, firstId, messages, scrollRef])

  const extendingRef = useRef<{ from: MessageRange; urgent: boolean } | null>(null)
  const extend = () => {
    const el = scrollRef.current
    if (!el || !range) return
    const screen = el.clientHeight
    const above = el.scrollTop
    const below = el.scrollHeight - above - screen
    let next: MessageRange
    let left: number
    if (start > 0 && above < EDGE_SCREENS * screen) {
      next = { ...range, firstId: messages[firstPaintStart(messages.slice(0, start))]!.id }
      left = above
    } else if (!atEnd && below < EDGE_SCREENS * screen) {
      next = { ...range, lastId: lastIdBefore(messages, screenfulEnd(messages, end)) }
      left = below
    } else return
    // A running reply re-renders the chat all the time, which keeps putting a transition off.
    const urgent = left < URGENT_SCREENS * screen
    const extending = extendingRef.current
    if (extending?.from === range && (extending.urgent || !urgent)) return
    extendingRef.current = { from: range, urgent }
    if (urgent) setRange(next)
    else startTransition(() => setRange(next))
  }
  const extendRef = useRef(extend)
  extendRef.current = extend

  useEffect(() => extendRef.current(), [chatId, messages, start, end])

  // A hidden tab has no height, so its list is looked at again once it is shown.
  const observedRef = useRef<{ el: HTMLElement; observer: ResizeObserver } | null>(null)
  useEffect(() => {
    const el = scrollRef.current
    if (observedRef.current?.el === el || typeof ResizeObserver === 'undefined') return
    observedRef.current?.observer.disconnect()
    observedRef.current = null
    if (!el) return
    const observer = new ResizeObserver(() => extendRef.current())
    observer.observe(el)
    observedRef.current = { el, observer }
  })
  useEffect(() => () => observedRef.current?.observer.disconnect(), [])

  const showNewest = () => {
    if (messages.length > 0) setRange(openRange(chatId, messages, null))
  }
  const trim = () => {
    const el = scrollRef.current
    if (!el || !atEnd || mounted.length <= MAX_FOLLOWED) return
    if (el.scrollTop > MAX_FOLLOWED_SCREENS * el.clientHeight) showNewest()
  }
  const actionsRef = useRef({ showNewest, trim })
  actionsRef.current = { showNewest, trim }

  const messagesRef = useRef(messages)
  messagesRef.current = messages
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    const onJump = (event: Event) => {
      const detail = (event as CustomEvent<JumpChatMessagePayload>).detail
      if (!detail || detail.chatId !== chatId || !detail.messageId) return
      const list = messagesRef.current
      if (list.length === 0) return
      if (!list.some((message) => message.id === detail.messageId)) return
      setRange(openRange(chatId, list, detail.messageId))
    }
    window.addEventListener(JUMP_CHAT_MESSAGE_EVENT, onJump)
    return () => window.removeEventListener(JUMP_CHAT_MESSAGE_EVENT, onJump)
  }, [chatId])

  return {
    mounted,
    start,
    end,
    atEnd,
    extend: useCallback(() => extendRef.current(), []),
    showNewest: useCallback(() => actionsRef.current.showNewest(), []),
    trim: useCallback(() => actionsRef.current.trim(), []),
  }
}
