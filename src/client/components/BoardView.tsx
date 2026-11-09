/**
 * BoardView.tsx - Desktop kanban; columns come from live session status.
 */
import type { Session } from '@shared/types'
import type { QuickReplyAction } from '@shared/quickReply'
import { BOARD_COLUMNS, groupSessionsByColumn, type BoardColumn } from '../lib/sessionBoard'
import { useSessionStore } from '../stores/sessionStore'
import { useAppTranslation } from '../i18n/useAppTranslation'
import BoardCard from './BoardCard'

export const COLUMN_RULE: Record<BoardColumn, string> = {
  attention: 'bg-approval',
  running: 'bg-working',
  review: 'bg-waiting',
  idle: 'bg-muted',
}

interface BoardViewProps {
  sessions: Session[]
  onOpen: (sessionId: string) => void
  onQuickReply: (sessionId: string, action: QuickReplyAction) => void
}

export default function BoardView({ sessions, onOpen, onQuickReply }: BoardViewProps) {
  const { t } = useAppTranslation()
  const unreadIds = useSessionStore((state) => state.unreadSessionIds)
  const groups = groupSessionsByColumn(sessions, unreadIds)

  return (
    <div className="flex min-h-0 min-w-0 flex-1 gap-3 overflow-x-auto bg-base p-4" data-testid="board-view">
      {BOARD_COLUMNS.map((column) => (
        <section
          key={column}
          data-testid={`board-column-${column}`}
          className="flex min-w-[240px] flex-1 flex-col overflow-hidden rounded-[10px] border border-border bg-elevated"
        >
          <div className={`h-0.5 shrink-0 ${COLUMN_RULE[column]}`} />
          <header className="flex shrink-0 items-center gap-2 px-3.5 py-2.5">
            <h2 className="text-sm font-medium text-primary">{t(`workspace.column.${column}`)}</h2>
            <span className="rounded-full bg-surface px-1.5 text-[11px] tabular-nums text-secondary">
              {groups[column].length}
            </span>
          </header>
          <div className="mobile-scroll-y flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2.5 pb-2.5">
            {groups[column].map((session) => (
              <BoardCard key={session.id} session={session} column={column} onOpen={onOpen} onQuickReply={onQuickReply} />
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
