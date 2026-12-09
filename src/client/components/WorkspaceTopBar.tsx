/**
 * WorkspaceTopBar.tsx - Status counts, the jump to the next waiting session and the host monitor.
 */
import type { Session } from '@shared/types'
import { BOARD_COLUMNS, groupSessionsByColumn } from '../lib/sessionBoard'
import { useSessionStore } from '../stores/sessionStore'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { getSessionDisplayName } from '../utils/sessionLabel'
import { useAppTranslation } from '../i18n/useAppTranslation'
import StatusGlyph from './StatusGlyph'
import HostMeters from './monitor/HostMeters'
import { useMonitorPrefsStore } from '../stores/monitorPrefsStore'
import { FolderIcon } from './LocalIcons'

interface WorkspaceTopBarProps {
  sessions: Session[]
  selectedSessionId: string | null
  onOpen: (sessionId: string) => void
}

export default function WorkspaceTopBar({ sessions, selectedSessionId, onOpen }: WorkspaceTopBarProps) {
  const { t } = useAppTranslation()
  const unreadIds = useSessionStore((state) => state.unreadSessionIds)
  const view = useWorkspaceStore((state) => state.view)
  const filePanelOpen = useWorkspaceStore((state) => state.filePanelOpen)
  const toggleFilePanel = useWorkspaceStore((state) => state.toggleFilePanel)
  const groups = groupSessionsByColumn(sessions, unreadIds)
  const next = groups.attention.find((session) => session.id !== selectedSessionId)
  const placement = useMonitorPrefsStore((state) => state.placement)

  return (
    <>
    <div className="hidden shrink-0 items-center gap-3.5 border-b border-border bg-base px-4 py-2 md:flex" data-testid="workspace-topbar">
      {BOARD_COLUMNS.map((column) => (
        <span key={column} className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs tabular-nums ${column === 'attention' ? 'font-medium text-approval' : 'text-secondary'}`}>
          <StatusGlyph column={column} />
          {t(`workspace.column.${column}`)} {groups[column].length}
        </span>
      ))}
      <div className="min-w-0 flex-1 truncate text-xs text-muted">
        {view === 'terminal' && next && (
          <button type="button" className="truncate text-secondary hover:text-primary" onClick={() => onOpen(next.id)}>
            {t('workspace.nextAttention', { name: getSessionDisplayName(next) })}
          </button>
        )}
      </div>
      {placement === 'topbar' && <HostMeters sessions={sessions} selectedSessionId={selectedSessionId} />}
      {view === 'terminal' && (
        <button
          type="button"
          onClick={toggleFilePanel}
          aria-pressed={filePanelOpen}
          data-testid="toggle-file-panel"
          className={`flex shrink-0 items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs ${filePanelOpen ? 'bg-hover text-accent' : 'text-secondary hover:bg-hover hover:text-primary'}`}
        >
          <FolderIcon width={13} height={13} />
          {t('files.title')}
        </button>
      )}
    </div>
    {placement === 'strip' && (
      <div className="hidden shrink-0 items-center border-b border-border bg-surface/40 px-3 py-1 md:flex" data-testid="monitor-strip">
        <HostMeters sessions={sessions} selectedSessionId={selectedSessionId} />
      </div>
    )}
    </>
  )
}
