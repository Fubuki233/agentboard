/**
 * WorkspaceTopBar.tsx - Status counts and the jump to the next waiting session.
 */
import type { Session } from '@shared/types'
import { BOARD_COLUMNS, groupSessionsByColumn } from '../lib/sessionBoard'
import { useSessionStore } from '../stores/sessionStore'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { getSessionDisplayName } from '../utils/sessionLabel'
import { useAppTranslation } from '../i18n/useAppTranslation'
import StatusGlyph from './StatusGlyph'

interface WorkspaceTopBarProps {
  sessions: Session[]
  selectedSessionId: string | null
  onOpen: (sessionId: string) => void
}

export default function WorkspaceTopBar({ sessions, selectedSessionId, onOpen }: WorkspaceTopBarProps) {
  const { t } = useAppTranslation()
  const unreadIds = useSessionStore((state) => state.unreadSessionIds)
  const view = useWorkspaceStore((state) => state.view)
  const paneCount = useWorkspaceStore((state) => state.panes.length)
  const groups = groupSessionsByColumn(sessions, unreadIds)
  const next = groups.attention.find((session) => session.id !== selectedSessionId)

  return (
    <div className="hidden shrink-0 items-center gap-3.5 border-b border-border bg-base px-4 py-2 md:flex" data-testid="workspace-topbar">
      {BOARD_COLUMNS.map((column) => (
        <span key={column} className={`flex items-center gap-1.5 text-xs ${column === 'attention' ? 'font-medium text-approval' : 'text-secondary'}`}>
          <StatusGlyph column={column} />
          {t(`workspace.column.${column}`)} {groups[column].length}
        </span>
      ))}
      <div className="min-w-0 flex-1 truncate text-xs text-muted">
        {view === 'multi' && t('workspace.gridHint', { count: paneCount })}
        {view === 'single' && next && (
          <button type="button" className="truncate text-secondary hover:text-primary" onClick={() => onOpen(next.id)}>
            {t('workspace.nextAttention', { name: getSessionDisplayName(next) })}
          </button>
        )}
      </div>
    </div>
  )
}
