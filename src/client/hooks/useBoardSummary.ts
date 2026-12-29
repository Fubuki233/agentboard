/**
 * useBoardSummary.ts - How many sessions and chats are in each state, and the
 * next one that is waiting for the user.
 */
import type { Session } from '@shared/types'
import { getChatBoardColumn, groupSessionsByColumn, type BoardColumn } from '../lib/sessionBoard'
import { useChatStore } from '../stores/chatStore'
import { useSessionStore } from '../stores/sessionStore'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { getSessionDisplayName } from '../utils/sessionLabel'

export interface AttentionTarget {
  kind: 'session' | 'chat'
  id: string
  name: string
}

export interface BoardSummary {
  counts: Record<BoardColumn, number>
  nextTarget: AttentionTarget | null
}

export function useBoardSummary(sessions: Session[], selectedSessionId: string | null): BoardSummary {
  const unreadIds = useSessionStore((state) => state.unreadSessionIds)
  const chats = useChatStore((state) => state.chats)
  const liveTurns = useChatStore((state) => state.liveTurns)
  const unreadChatIds = useChatStore((state) => state.unreadChatIds)
  const selectedChatId = useChatStore((state) => state.selectedChatId)
  // A terminal in the bottom panel is on screen without being the selected session.
  const shownTerminalId = useWorkspaceStore((state) => (state.bottomTerminalOpen ? state.activeBottomTerminalId : null))

  const groups = groupSessionsByColumn(sessions, unreadIds)
  const counts: Record<BoardColumn, number> = {
    attention: groups.attention.length,
    running: groups.running.length,
    review: groups.review.length,
    idle: groups.idle.length,
  }
  const nextSession = groups.attention.find((session) => session.id !== selectedSessionId && session.id !== shownTerminalId)
  let nextTarget: AttentionTarget | null = nextSession
    ? { kind: 'session', id: nextSession.id, name: getSessionDisplayName(nextSession) }
    : null

  const unreadChats = new Set(unreadChatIds)
  for (const chat of chats) {
    if (chat.archived) continue
    const column = getChatBoardColumn(chat, liveTurns[chat.id], unreadChats.has(chat.id))
    counts[column] += 1
    if (column === 'attention' && !nextTarget && chat.id !== selectedChatId) {
      nextTarget = { kind: 'chat', id: chat.id, name: chat.title }
    }
  }
  return { counts, nextTarget }
}
