/**
 * MobileBoard.tsx - Phone kanban: one status column at a time, swipe to change.
 */
import { useRef, useState } from 'react'
import { XCloseIcon } from '@untitledui-icons/react/line'
import type { Session } from '@shared/types'
import type { QuickReplyAction } from '@shared/quickReply'
import { BOARD_COLUMNS, groupSessionsByColumn, type BoardColumn } from '../lib/sessionBoard'
import { useSessionStore } from '../stores/sessionStore'
import { useAppTranslation } from '../i18n/useAppTranslation'
import BoardCard from './BoardCard'

const SWIPE_DISTANCE = 50

const ACTIVE_TAB: Record<BoardColumn, string> = {
  attention: 'text-approval border-approval',
  running: 'text-working border-working',
  review: 'text-waiting border-waiting',
  idle: 'text-primary border-muted',
}

interface MobileBoardProps {
  sessions: Session[]
  onClose: () => void
  onOpen: (sessionId: string) => void
  onQuickReply: (sessionId: string, action: QuickReplyAction) => void
}

export default function MobileBoard({ sessions, onClose, onOpen, onQuickReply }: MobileBoardProps) {
  const { t } = useAppTranslation()
  const unreadIds = useSessionStore((state) => state.unreadSessionIds)
  const groups = groupSessionsByColumn(sessions, unreadIds)
  const [active, setActive] = useState<BoardColumn>(() => (groups.attention.length > 0 ? 'attention' : 'running'))
  const touchStart = useRef<{ x: number; y: number } | null>(null)

  const handleTouchEnd = (event: React.TouchEvent) => {
    const start = touchStart.current
    touchStart.current = null
    if (!start) return
    const touch = event.changedTouches[0]
    const deltaX = touch.clientX - start.x
    if (Math.abs(deltaX) < SWIPE_DISTANCE || Math.abs(deltaX) < Math.abs(touch.clientY - start.y) * 1.5) return
    const next = BOARD_COLUMNS.indexOf(active) + (deltaX < 0 ? 1 : -1)
    if (next >= 0 && next < BOARD_COLUMNS.length) setActive(BOARD_COLUMNS[next])
  }

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-base" data-testid="mobile-board">
      <header className="flex min-h-[52px] shrink-0 items-center gap-2 border-b border-border bg-elevated px-[6px]">
        <button
          type="button"
          onClick={onClose}
          aria-label={t('workspace.closeBoard')}
          className="flex size-[44px] items-center justify-center rounded border border-border bg-surface text-secondary"
        >
          <XCloseIcon width={16} height={16} />
        </button>
        <h1 className="text-sm font-medium text-primary">{t('workspace.board')}</h1>
      </header>
      <div className="flex shrink-0 border-b border-border" role="tablist">
        {BOARD_COLUMNS.map((column) => (
          <button
            key={column}
            type="button"
            role="tab"
            aria-selected={column === active}
            onClick={() => setActive(column)}
            className={`min-h-[44px] flex-1 border-b-2 text-xs ${
              column === active ? `font-medium ${ACTIVE_TAB[column]}` : 'border-transparent text-muted'
            }`}
          >
            {t(`workspace.column.${column}`)} {groups[column].length}
          </button>
        ))}
      </div>
      <div
        className="mobile-scroll-y flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-4"
        onTouchStart={(event) => {
          touchStart.current = { x: event.touches[0].clientX, y: event.touches[0].clientY }
        }}
        onTouchEnd={handleTouchEnd}
      >
        {groups[active].map((session) => (
          <BoardCard key={session.id} session={session} column={active} touch onOpen={onOpen} onQuickReply={onQuickReply} />
        ))}
        {groups[active].length === 0 && (
          <p className="py-8 text-center text-sm text-muted">{t('workspace.emptyColumn')}</p>
        )}
        <p className="text-[11px] text-muted">{t('workspace.mobileHint')}</p>
      </div>
    </div>
  )
}
