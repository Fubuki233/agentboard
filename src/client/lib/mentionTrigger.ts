/**
 * mentionTrigger.ts - Pure parser and filtering helpers for the unified
 * `@file` / `@session` mention menu with folder drill-down in ChatComposer.
 */
import type { AcpChatSummary } from '@shared/acp'

export interface MentionTrigger {
  /** Index of the `@` character in `text`. */
  start: number
  /** Cursor index right after the active query token. */
  end: number
  /** Raw query after `@`, e.g. `src/client/Foo` or `src/`. */
  rawQuery: string
  /** Normalized subfolder prefix without leading/trailing slashes, e.g. `src/client`. */
  dirPrefix: string
  /** Filter token within `dirPrefix`, e.g. `Foo` (empty right after `/`). */
  leafQuery: string
}

/**
 * Detects an active `@...` mention immediately preceding `cursorPos`.
 * Requires `@` to sit at the start of the text or after whitespace so email
 * addresses (`user@example.com`) and mid-word `@` never trigger the menu.
 */
export function detectMentionTrigger(
  text: string,
  cursorPos: number = text.length
): MentionTrigger | null {
  const safeCursor = Math.max(0, Math.min(cursorPos, text.length))
  const before = text.slice(0, safeCursor)

  // Walk back to the nearest whitespace boundary.
  let tokenStart = before.length
  while (tokenStart > 0 && !/\s/.test(before[tokenStart - 1]!)) {
    tokenStart -= 1
  }

  const token = before.slice(tokenStart)
  if (!token.startsWith('@')) return null

  const rawQuery = token.slice(1)
  if (rawQuery.includes('@')) return null

  const normalized = rawQuery.replace(/\\/g, '/')
  const lastSlash = normalized.lastIndexOf('/')
  let dirPrefix = ''
  let leafQuery = normalized

  if (lastSlash >= 0) {
    const rawDir = normalized.slice(0, lastSlash)
    leafQuery = normalized.slice(lastSlash + 1)
    const segments: string[] = []
    for (const seg of rawDir.split('/')) {
      if (!seg || seg === '.') continue
      if (seg === '..') {
        segments.pop()
      } else {
        segments.push(seg)
      }
    }
    dirPrefix = segments.join('/')
  }

  return {
    start: tokenStart,
    end: safeCursor,
    rawQuery,
    dirPrefix,
    leafQuery,
  }
}

export function applyMentionReplacement(
  text: string,
  trigger: Pick<MentionTrigger, 'start' | 'end'>,
  replacement: string
): { nextText: string; nextCursor: number } {
  const prefix = text.slice(0, trigger.start)
  const suffix = text.slice(trigger.end)
  const nextText = `${prefix}${replacement}${suffix}`
  return {
    nextText,
    nextCursor: prefix.length + replacement.length,
  }
}

/**
 * Resolves `dirPrefix` inside `cwd`, safely clamping any `..` traversal so the
 * mention browser never escapes above the chat's workspace root.
 */
export function resolveMentionTargetDir(cwd: string, dirPrefix: string): string {
  const cleanRoot = cwd.replace(/\\/g, '/').replace(/\/+$/, '') || '/'
  if (!dirPrefix.trim()) return cleanRoot
  const segments: string[] = []
  for (const seg of dirPrefix.replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      segments.pop()
    } else {
      segments.push(seg)
    }
  }
  if (segments.length === 0) return cleanRoot
  return cleanRoot === '/' ? `/${segments.join('/')}` : `${cleanRoot}/${segments.join('/')}`
}

export function parentDirPrefix(dirPrefix: string): string {
  if (!dirPrefix) return ''
  const parts = dirPrefix.split('/').filter(Boolean)
  parts.pop()
  return parts.join('/')
}

/**
 * Filters and ranks other sessions for `@session` reference suggestions.
 * Excludes the current chat and archived chats.
 */
export function filterSessionMentions(
  chats: readonly AcpChatSummary[],
  currentChatId: string | null | undefined,
  query: string
): AcpChatSummary[] {
  const needle = query.trim().toLowerCase()
  const candidates = chats.filter(
    (chat) => !chat.archived && (!currentChatId || chat.id !== currentChatId)
  )
  if (!needle) return candidates.slice(0, 12)

  const scored: Array<{ chat: AcpChatSummary; rank: number }> = []
  for (const chat of candidates) {
    const title = (chat.title || '').toLowerCase()
    const agent = (chat.agentId || '').toLowerCase()
    const cwd = (chat.cwd || '').toLowerCase()
    const preview = (chat.lastMessagePreview || '').toLowerCase()

    if (title.startsWith(needle)) {
      scored.push({ chat, rank: 0 })
    } else if (title.includes(needle)) {
      scored.push({ chat, rank: 1 })
    } else if (agent.includes(needle) || cwd.includes(needle)) {
      scored.push({ chat, rank: 2 })
    } else if (preview.includes(needle)) {
      scored.push({ chat, rank: 3 })
    }
  }

  scored.sort((a, b) => a.rank - b.rank)
  return scored.slice(0, 12).map((entry) => entry.chat)
}
