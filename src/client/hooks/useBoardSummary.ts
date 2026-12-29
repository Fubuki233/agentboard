/**
 * useBoardSummary.ts - How many sessions and chats are in each state, and which
 * are waiting for the user out of sight.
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
  /** Sessions and chats waiting for the user other than the one on screen. */
  waitingElsewhere: number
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
  const waitingSessions = groups.attention.filter((session) => session.id !== selectedSessionId && session.id !== shownTerminalId)
  const nextSession = waitingSessions[0]
  let waitingElsewhere = waitingSessions.length
  let nextTarget: AttentionTarget | null = nextSession
    ? { kind: 'session', id: nextSession.id, name: getSessionDisplayName(nextSession) }
    : null

  const unreadChats = new Set(unreadChatIds)
  for (const chat of chats) {
    if (chat.archived) continue
    const column = getChatBoardColumn(chat, liveTurns[chat.id], unreadChats.has(chat.id))
    counts[column] += 1
    if (column === 'attention' && chat.id !== selectedChatId) {
      waitingElsewhere += 1
      nextTarget ??= { kind: 'chat', id: chat.id, name: chat.title }
    }
  }
  return { counts, nextTarget, waitingElsewhere }
}
