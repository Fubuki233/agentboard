/**
 * BoardView.tsx - Desktop kanban; columns come from live session status.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { SendClientMessage, ServerMessage, Session } from '@shared/types'
import type { QuickReplyAction } from '@shared/quickReply'
import { BOARD_COLUMNS, groupSessionsByColumn, type BoardColumn } from '../lib/sessionBoard'
import { useSessionStore } from '../stores/sessionStore'
import { useAppTranslation } from '../i18n/useAppTranslation'
import BoardCard from './BoardCard'
import TerminalPeek from './TerminalPeek'

const PEEK_OPEN_DELAY_MS = 300
const PEEK_CLOSE_DELAY_MS = 150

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
  sendMessage?: SendClientMessage
  subscribe?: (listener: (message: ServerMessage) => void) => () => void
}

export default function BoardView({ sessions, onOpen, onQuickReply, sendMessage, subscribe }: BoardViewProps) {
  const { t } = useAppTranslation()
  const unreadIds = useSessionStore((state) => state.unreadSessionIds)
  const groups = groupSessionsByColumn(sessions, unreadIds)
  const [peek, setPeek] = useState<{ sessionId: string; anchor: DOMRect } | null>(null)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(timer.current), [])

  const schedule = useCallback((action: () => void, delay: number) => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(action, delay)
  }, [])

  const handleCardHover = useCallback(
    (session: Session, anchor: DOMRect | null) => {
      if (anchor) schedule(() => setPeek({ sessionId: session.id, anchor }), PEEK_OPEN_DELAY_MS)
      else schedule(() => setPeek(null), PEEK_CLOSE_DELAY_MS)
    },
    [schedule]
  )

  const peekSession = peek ? sessions.find((session) => session.id === peek.sessionId) : undefined

  return (
    <div className="flex min-h-0 min-w-0 flex-1 gap-3 overflow-x-auto bg-base p-4" data-testid="board-view">
      {BOARD_COLUMNS.map((column) => (
        <section
          key={column}
          data-testid={`board-column-${column}`}
          className="flex min-w-[240px] flex-1 flex-col overflow-hidden rounded-xl border border-border bg-sidebar/80"
        >
          <div className={`h-0.5 shrink-0 ${COLUMN_RULE[column]}`} />
          <header className="flex shrink-0 items-center justify-between gap-2 px-3.5 py-2.5">
            <h2 className="text-xs font-semibold text-primary">{t(`workspace.column.${column}`)}</h2>
            <span className="rounded-full bg-surface px-2 py-0.5 font-mono text-[11px] tabular-nums text-secondary">
              {groups[column].length}
            </span>
          </header>
          <div className="mobile-scroll-y flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-2.5 pb-3">
            {groups[column].map((session) => (
              <BoardCard key={session.id} session={session} column={column} onOpen={onOpen} onQuickReply={onQuickReply} onHoverChange={sendMessage ? handleCardHover : undefined} />
            ))}
          </div>
        </section>
      ))}
      {peek && peekSession && sendMessage && subscribe && (
        <TerminalPeek
          session={peekSession}
          anchor={peek.anchor}
          sendMessage={sendMessage}
          subscribe={subscribe}
          onOpen={onOpen}
          onHoverChange={(hovering) => {
            if (hovering) window.clearTimeout(timer.current)
            else schedule(() => setPeek(null), PEEK_CLOSE_DELAY_MS)
          }}
        />
      )}
    </div>
  )
}
