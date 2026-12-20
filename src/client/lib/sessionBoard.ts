/**
 * sessionBoard.ts - Pure rules that place sessions into kanban columns.
 * Columns follow live session status, so cards are never dragged between them.
 */
import type { AcpChatSummary } from '@shared/acp'
import type { Session } from '@shared/types'
import { isApprovalPromptText, quickReplyKey } from '@shared/quickReply'

export type BoardColumn = 'attention' | 'running' | 'review' | 'idle'

export const BOARD_COLUMNS: BoardColumn[] = ['attention', 'running', 'review', 'idle']

export function getBoardColumn(
  status: Session['status'],
  isUnread: boolean,
  backgroundOnly = false
): BoardColumn {
  if (status === 'permission') return 'attention'
  // A finished turn waits for review; once read, background work shows as running.
  if (status === 'working') return isUnread && backgroundOnly ? 'review' : 'running'
  return isUnread ? 'review' : 'idle'
}

export interface ChatStatusLike {
  liveStatus: AcpChatSummary['liveStatus']
  activeBackgroundTaskCount?: number
}

export interface LiveTurnStatusLike {
  waitingPermission: boolean
}

export function getChatBoardColumn(
  chat: ChatStatusLike | undefined,
  liveTurn: LiveTurnStatusLike | undefined,
  isUnread: boolean
): BoardColumn {
  if (liveTurn?.waitingPermission || chat?.liveStatus === 'waiting') return 'attention'
  if (liveTurn || chat?.liveStatus === 'running') return 'running'
  if ((chat?.activeBackgroundTaskCount ?? 0) > 0) {
    return isUnread ? 'review' : 'running'
  }
  return isUnread ? 'review' : 'idle'
}

export function getChatStatusMeta(
  chat: ChatStatusLike | undefined,
  liveTurn: LiveTurnStatusLike | undefined,
  isUnread: boolean
): {
  column: BoardColumn
  label: string
  isBackgroundOnly: boolean
  activeBackgroundTaskCount: number
} {
  const activeBackgroundTaskCount = chat?.activeBackgroundTaskCount ?? 0
  const mainActive = Boolean(liveTurn) || chat?.liveStatus === 'running' || chat?.liveStatus === 'waiting'
  const isBackgroundOnly = !mainActive && activeBackgroundTaskCount > 0
  const column = getChatBoardColumn(chat, liveTurn, isUnread)
  const label =
    column === 'attention'
      ? '等待审批'
      : column === 'running'
        ? isBackgroundOnly
          ? `后台运行中 (${activeBackgroundTaskCount})`
          : '运行中'
        : column === 'review'
          ? '已完成，待查看'
          : '空闲'
  return { column, label, isBackgroundOnly, activeBackgroundTaskCount }
}

export function statusDotClassForColumn(column: BoardColumn): string {
  switch (column) {
    case 'attention':
      return 'bg-approval'
    case 'running':
      return 'bg-working animate-pulse'
    case 'review':
      return 'bg-waiting'
    default:
      return 'bg-muted/50'
  }
}

export function groupSessionsByColumn(
  sessions: Session[],
  unreadIds: readonly string[]
): Record<BoardColumn, Session[]> {
  const unread = new Set(unreadIds)
  const groups: Record<BoardColumn, Session[]> = { attention: [], running: [], review: [], idle: [] }
  for (const session of sessions) {
    groups[getBoardColumn(session.status, unread.has(session.id), session.backgroundOnly)].push(session)
  }
  for (const column of BOARD_COLUMNS) {
    groups[column].sort((a, b) => Date.parse(b.lastActivity) - Date.parse(a.lastActivity))
  }
  return groups
}

/** True only for unambiguous yes/no approvals the server can answer safely. */
export function canQuickReply(session: Session): boolean {
  return (
    session.status === 'permission' &&
    session.remote !== true &&
    quickReplyKey(session.agentType, 'allow') !== null &&
    isApprovalPromptText(session.activitySummary)
  )
}

/** Sidebar and board grouping: project folder name, keeping first-seen order. */
export function groupSessionsByProject(sessions: Session[]): Array<{ project: string; sessions: Session[] }> {
  const groups = new Map<string, Session[]>()
  for (const session of sessions) {
    const list = groups.get(session.projectPath)
    if (list) list.push(session)
    else groups.set(session.projectPath, [session])
  }
  return Array.from(groups, ([project, items]) => ({ project, sessions: items }))
}
