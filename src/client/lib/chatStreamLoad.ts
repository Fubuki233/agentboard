/**
 * chatStreamLoad.ts - Viewport-aware NDJSON streaming loader for ACP chat
 * histories. Delivers the first visible messages in <100ms by streaming from
 * the user's current reading position:
 * - At bottom (`pinned === true` or no bookmark): reverse order (newest first).
 * - Browsing history (`pinned === false` with `anchorMessageId`): forward order
 *   from the head of new messages (`afterId` if cached, or `anchorId` if uncached).
 */
import type {
  AcpChatDetail,
  ChatLoadOrder,
  ChatMessage,
  ChatStreamLoadFrame,
} from '@shared/acp'
import { appPath } from './basePath'
import type { ChatScrollBookmark } from './chatScrollStore'

export interface ViewportLoadPlan {
  order: ChatLoadOrder
  anchorId?: string
  afterId?: string
}

/**
 * Picks the optimal streaming direction and cursor based on where the user was
 * reading in this chat (`bookmark`) and what is already in memory (`existingDetail`).
 */
export function resolveViewportLoadPlan(
  bookmark: ChatScrollBookmark | null,
  existingDetail?: Pick<AcpChatDetail, 'messages' | 'hasMoreNewerMessages'> | null
): ViewportLoadPlan {
  if (!bookmark || bookmark.pinned) {
    return { order: 'reverse' }
  }
  const anchorId = bookmark.anchorMessageId || undefined
  const existingMsgs = existingDetail?.messages ?? []
  if (anchorId && existingMsgs.some((msg) => msg.id === anchorId)) {
    const tailId = existingMsgs[existingMsgs.length - 1]!.id
    return {
      order: 'forward',
      anchorId,
      afterId: tailId,
    }
  }
  if (anchorId) {
    return {
      order: 'forward',
      anchorId,
    }
  }
  return { order: 'reverse' }
}

/**
 * Merges a streamed message chunk into the existing message list without
 * duplicates while keeping chronological order intact.
 * - `direction === 'reverse'`: chunk holds older messages -> placed before older boundary.
 * - `direction === 'forward'`: chunk holds newer messages -> placed at/after newer boundary.
 */
export function mergeStreamChunkMessages(
  existing: readonly ChatMessage[],
  chunkMessages: readonly ChatMessage[],
  direction: ChatLoadOrder
): ChatMessage[] {
  if (chunkMessages.length === 0) return existing.length === 0 ? [] : [...existing]
  if (existing.length === 0) return [...chunkMessages]

  const existingById = new Map<string, number>()
  const merged = [...existing]
  for (let i = 0; i < merged.length; i += 1) {
    existingById.set(merged[i]!.id, i)
  }

  const fresh: ChatMessage[] = []
  for (const msg of chunkMessages) {
    const idx = existingById.get(msg.id)
    if (idx !== undefined) {
      merged[idx] = msg
    } else {
      fresh.push(msg)
    }
  }
  if (fresh.length === 0) return merged

  if (direction === 'reverse') {
    const firstExistingTime = merged[0]?.createdAt ?? ''
    const lastFreshTime = fresh[fresh.length - 1]?.createdAt ?? ''
    if (!firstExistingTime || lastFreshTime <= firstExistingTime) {
      return [...fresh, ...merged]
    }
  } else {
    const lastExistingTime = merged[merged.length - 1]?.createdAt ?? ''
    const firstFreshTime = fresh[0]?.createdAt ?? ''
    if (!lastExistingTime || firstFreshTime >= lastExistingTime) {
      return [...merged, ...fresh]
    }
  }

  // Fallback for interleaved timestamps: stable chronological merge by createdAt.
  const combined = [...merged, ...fresh]
  combined.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  return combined
}

/**
 * Signals that the upstream endpoint does not support NDJSON streaming (e.g.
 * pre-upgrade daemon or unit-test fetch mock that only stubs `/api/chats/:id`),
 * so the caller can fall back cleanly to `fetchChatDetail`.
 */
export class StreamLoadUnsupportedError extends Error {
  constructor(message = 'Stream load endpoint is not available') {
    super(message)
    this.name = 'StreamLoadUnsupportedError'
  }
}

function buildQuery(params: Record<string, string | undefined>): string {
  const sp = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') sp.set(key, value)
  }
  const str = sp.toString()
  return str ? `?${str}` : ''
}

export interface StreamChatLoadOptions {
  systemUser?: string
  order?: ChatLoadOrder
  anchorId?: string
  afterId?: string
  limit?: number
  firstChunkSize?: number
  chunkSize?: number
  timeoutMs?: number
}

export interface StreamChatLoadCallbacks {
  onMeta?: (frame: Extract<ChatStreamLoadFrame, { type: 'meta' }>) => void
  onChunk?: (frame: Extract<ChatStreamLoadFrame, { type: 'chunk' }>, chunkIndex: number) => void
  onDone?: (frame: Extract<ChatStreamLoadFrame, { type: 'done' }>) => void
}

function dispatchLine(
  line: string,
  callbacks: StreamChatLoadCallbacks,
  state: { chunkIndex: number }
): void {
  const trimmed = line.trim()
  if (!trimmed) return
  let frame: ChatStreamLoadFrame
  try {
    frame = JSON.parse(trimmed) as ChatStreamLoadFrame
  } catch {
    return
  }
  if (frame.type === 'meta') {
    callbacks.onMeta?.(frame)
  } else if (frame.type === 'chunk') {
    const idx = state.chunkIndex
    state.chunkIndex += 1
    callbacks.onChunk?.(frame, idx)
  } else if (frame.type === 'done') {
    callbacks.onDone?.(frame)
  }
}

/**
 * Consumes `GET /api/chats/:id/stream-load` incrementally line-by-line via
 * `ReadableStream` so chunk 0 renders immediately without waiting for later chunks.
 */
export async function streamChatLoadApi(
  chatId: string,
  options: StreamChatLoadOptions,
  callbacks: StreamChatLoadCallbacks
): Promise<void> {
  const url = appPath(
    `/api/chats/${encodeURIComponent(chatId)}/stream-load${buildQuery({
      systemUser: options.systemUser,
      order: options.order,
      anchor: options.anchorId,
      after: options.afterId,
      limit: options.limit ? String(options.limit) : undefined,
      firstChunk: options.firstChunkSize ? String(options.firstChunkSize) : undefined,
      chunkSize: options.chunkSize ? String(options.chunkSize) : undefined,
    })}`
  )

  const res = await fetch(
    url,
    options.timeoutMs ? { signal: AbortSignal.timeout(options.timeoutMs) } : undefined
  )

  const contentType = res.headers?.get?.('content-type') ?? ''
  if (res.status === 404 || res.status === 405 || res.status === 501) {
    throw new StreamLoadUnsupportedError(`HTTP ${res.status}`)
  }
  if (!res.ok) {
    let message = '无法流式加载聊天详情'
    try {
      const data = (await res.json()) as { error?: string; message?: string }
      message = data.error || data.message || message
    } catch {
      // ignore parse failures
    }
    throw new Error(message)
  }
  if (!contentType.includes('application/x-ndjson')) {
    throw new StreamLoadUnsupportedError(`Unexpected content-type: ${contentType}`)
  }

  const state = { chunkIndex: 0 }
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let newlineIdx = buffer.indexOf('\n')
        while (newlineIdx >= 0) {
          const line = buffer.slice(0, newlineIdx)
          buffer = buffer.slice(newlineIdx + 1)
          dispatchLine(line, callbacks, state)
          newlineIdx = buffer.indexOf('\n')
        }
      }
      buffer += decoder.decode()
      if (buffer.trim()) {
        dispatchLine(buffer, callbacks, state)
      }
    } finally {
      try {
        reader.releaseLock()
      } catch {
        // ignore
      }
    }
    return
  }

  // Fallback for synthetic fetch responses without ReadableStream body.
  const fullText = await res.text()
  for (const line of fullText.split('\n')) {
    dispatchLine(line, callbacks, state)
  }
}
