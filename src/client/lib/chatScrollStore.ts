/**
 * chatScrollStore.ts - Remembers each ACP chat's last reading/scroll position
 * across conversation switches and page reloads. Keeps an in-memory map for
 * synchronous lookup and debounces compact persistence to localStorage.
 */
import { safeStorage } from '../utils/storage'

const STORAGE_KEY = 'agentboard-chat-scroll-positions'
const MAX_SAVED_CHATS = 100
const PERSIST_DEBOUNCE_MS = 200

export interface ChatScrollBookmark {
  /** True when the user was pinned at the newest bottom of the chat. */
  pinned: boolean
  /** ID of the first message intersecting the viewport top (resilient to minor height shifts). */
  anchorMessageId: string | null
  /** Pixel offset from the anchor message's top edge to the viewport top. */
  anchorOffset: number
  /** Fallback raw scrollTop when anchor element isn't present in DOM. */
  scrollTop: number
  updatedAt: number
}

const bookmarks = new Map<string, ChatScrollBookmark>()
let hydrated = false
let persistTimer: ReturnType<typeof setTimeout> | null = null

function ensureHydrated(): void {
  if (hydrated) return
  hydrated = true
  try {
    const raw = safeStorage.getItem(STORAGE_KEY)
    if (typeof raw !== 'string' || !raw) return
    const parsed = JSON.parse(raw) as Record<string, ChatScrollBookmark>
    if (!parsed || typeof parsed !== 'object') return
    for (const [chatId, entry] of Object.entries(parsed)) {
      if (
        entry &&
        typeof entry === 'object' &&
        typeof entry.pinned === 'boolean' &&
        typeof entry.scrollTop === 'number'
      ) {
        bookmarks.set(chatId, {
          pinned: entry.pinned,
          anchorMessageId: typeof entry.anchorMessageId === 'string' ? entry.anchorMessageId : null,
          anchorOffset: typeof entry.anchorOffset === 'number' ? entry.anchorOffset : 0,
          scrollTop: entry.scrollTop,
          updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0,
        })
      }
    }
  } catch {
    // Ignore malformed persisted data.
  }
}

function flushPersist(): void {
  persistTimer = null
  const entries = [...bookmarks.entries()]
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, MAX_SAVED_CHATS)
  if (entries.length < bookmarks.size) {
    bookmarks.clear()
    for (const [k, v] of entries) bookmarks.set(k, v)
  }
  const obj: Record<string, ChatScrollBookmark> = {}
  for (const [k, v] of entries) obj[k] = v
  try {
    safeStorage.setItem(STORAGE_KEY, JSON.stringify(obj))
  } catch {
    // Ignore storage quota errors.
  }
}

function schedulePersist(): void {
  if (persistTimer !== null) return
  persistTimer = setTimeout(flushPersist, PERSIST_DEBOUNCE_MS)
}

export function getChatScrollPosition(chatId: string): ChatScrollBookmark | null {
  ensureHydrated()
  return bookmarks.get(chatId) ?? null
}

export function saveChatScrollPosition(chatId: string, bookmark: ChatScrollBookmark): void {
  ensureHydrated()
  bookmarks.set(chatId, bookmark)
  schedulePersist()
}

export function deleteChatScrollPosition(chatId: string): void {
  ensureHydrated()
  if (bookmarks.delete(chatId)) {
    schedulePersist()
  }
}

export function clearChatScrollPositions(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  bookmarks.clear()
  hydrated = true
  try {
    safeStorage.removeItem(STORAGE_KEY)
  } catch {
    // Ignore storage errors.
  }
}

/** Captures the current reading anchor inside a chat scroll container. */
export function captureScrollBookmark(
  el: HTMLElement | Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>,
  pinned: boolean
): ChatScrollBookmark {
  const scrollTop = Math.max(0, el.scrollTop)
  let anchorMessageId: string | null = null
  let anchorOffset = 0

  if (
    !pinned &&
    'querySelectorAll' in el &&
    typeof el.querySelectorAll === 'function' &&
    'getBoundingClientRect' in el &&
    typeof el.getBoundingClientRect === 'function'
  ) {
    const containerRect = el.getBoundingClientRect()
    const nodes = el.querySelectorAll<HTMLElement>('[data-chat-message-id]')
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i]!
      const rect = node.getBoundingClientRect()
      if (rect.bottom > containerRect.top + 4) {
        anchorMessageId = node.getAttribute('data-chat-message-id')
        anchorOffset = containerRect.top - rect.top
        break
      }
    }
  }

  return {
    pinned,
    anchorMessageId,
    anchorOffset,
    scrollTop,
    updatedAt: Date.now(),
  }
}

/** Resolves the target scrollTop to restore a previously saved bookmark. */
export function resolveBookmarkScrollTop(
  el: HTMLElement | Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>,
  bookmark: ChatScrollBookmark
): number {
  const maxTop = Math.max(0, el.scrollHeight - el.clientHeight)
  if (bookmark.pinned) return maxTop

  if (
    bookmark.anchorMessageId &&
    'querySelector' in el &&
    typeof el.querySelector === 'function' &&
    'getBoundingClientRect' in el &&
    typeof el.getBoundingClientRect === 'function'
  ) {
    const safeId = bookmark.anchorMessageId.replace(/["\\]/g, '\\$&')
    const anchor = el.querySelector<HTMLElement>(`[data-chat-message-id="${safeId}"]`)
    if (anchor) {
      const containerRect = el.getBoundingClientRect()
      const anchorRect = anchor.getBoundingClientRect()
      const anchorTopInContent = el.scrollTop + (anchorRect.top - containerRect.top)
      return Math.max(0, Math.min(maxTop, anchorTopInContent + bookmark.anchorOffset))
    }
  }

  return Math.max(0, Math.min(maxTop, bookmark.scrollTop))
}
