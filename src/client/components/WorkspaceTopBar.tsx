/**
 * WorkspaceTopBar.tsx - Status counts and the board / multi / single switch.
 */
import type { Session } from '@shared/types'
import { BOARD_COLUMNS, groupSessionsByColumn } from '../lib/sessionBoard'
import { hasSessionDrag, readSessionDrag } from '../lib/sessionDrag'
import { useSessionStore } from '../stores/sessionStore'
import { GRID_LAYOUTS, gridCapacity, useWorkspaceStore, type GridLayout, type WorkspaceView } from '../stores/workspaceStore'
import { getSessionDisplayName } from '../utils/sessionLabel'
import { useAppTranslation } from '../i18n/useAppTranslation'
import StatusGlyph from './StatusGlyph'

const VIEWS: Array<{ view: WorkspaceView; key: string }> = [
  { view: 'board', key: 'B' },
  { view: 'multi', key: 'M' },
  { view: 'single', key: 'S' },
]

interface WorkspaceTopBarProps {
  sessions: Session[]
  selectedSessionId: string | null
  shortcutPrefix: string
  onOpen: (sessionId: string) => void
}

export default function WorkspaceTopBar({ sessions, selectedSessionId, shortcutPrefix, onOpen }: WorkspaceTopBarProps) {
  const { t } = useAppTranslation()
  const unreadIds = useSessionStore((state) => state.unreadSessionIds)
  const view = useWorkspaceStore((state) => state.view)
  const layout = useWorkspaceStore((state) => state.layout)
  const slots = useWorkspaceStore((state) => state.slots)
  const setView = useWorkspaceStore((state) => state.setView)
  const setLayout = useWorkspaceStore((state) => state.setLayout)
  const placeSession = useWorkspaceStore((state) => state.placeSession)
  const groups = groupSessionsByColumn(sessions, unreadIds)
  const placedCount = slots.filter(Boolean).length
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
        {view === 'multi' && t('workspace.gridHint', { count: placedCount, total: gridCapacity(layout) })}
        {view === 'single' && next && (
          <button type="button" className="truncate text-secondary hover:text-primary" onClick={() => onOpen(next.id)}>
            {t('workspace.nextAttention', { name: getSessionDisplayName(next) })}
          </button>
        )}
      </div>
      {view === 'multi' && (
        <div className="flex gap-0.5 rounded-lg bg-surface p-[3px]" role="group" aria-label={t('workspace.layout')}>
          {(Object.keys(GRID_LAYOUTS) as GridLayout[]).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={option === layout}
              onClick={() => setLayout(option)}
              className={`rounded-md px-2.5 py-0.5 font-mono text-[11px] ${option === layout ? 'bg-hover text-accent' : 'text-muted hover:text-primary'}`}
            >
              {option.replace('x', '×')}
            </button>
          ))}
        </div>
      )}
      <div className="flex gap-0.5 rounded-lg bg-surface p-[3px]" role="tablist" aria-label={t('workspace.viewSwitch')}>
        {VIEWS.map(({ view: option, key }) => (
          <button
            key={option}
            type="button"
            role="tab"
            aria-selected={option === view}
            data-testid={`view-tab-${option}`}
            title={`${shortcutPrefix}${key}`}
            onClick={() => setView(option)}
            onDragOver={(event) => {
              if (option === 'multi' && hasSessionDrag(event)) event.preventDefault()
            }}
            onDrop={(event) => {
              if (option !== 'multi') return
              event.preventDefault()
              const sessionId = readSessionDrag(event)
              if (sessionId) placeSession(sessionId)
            }}
            className={`rounded-md px-3 py-1 text-xs ${option === view ? 'bg-hover font-medium text-accent' : 'text-muted hover:text-primary'}`}
          >
            {t(`workspace.${option}`)}
            {option === 'multi' && placedCount > 0 ? ` ${placedCount}` : ''}
          </button>
        ))}
      </div>
    </div>
  )
}
