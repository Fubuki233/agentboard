/**
 * BoardCard.tsx - A session on the kanban board, for desktop and phone.
 */
import type { Session } from '@shared/types'
import type { QuickReplyAction } from '@shared/quickReply'
import { canQuickReply, type BoardColumn } from '../lib/sessionBoard'
import { startSessionDrag } from '../lib/sessionDrag'
import { getPathLeaf, getSessionDisplayName } from '../utils/sessionLabel'
import { formatRelativeTime } from '../utils/time'
import { useAppTranslation } from '../i18n/useAppTranslation'
import StatusGlyph from './StatusGlyph'
import { getProjectColorStyle } from '../utils/projectColor'

interface BoardCardProps {
  session: Session
  column: BoardColumn
  touch?: boolean
  onOpen: (sessionId: string) => void
  onQuickReply: (sessionId: string, action: QuickReplyAction) => void
  onHoverChange?: (session: Session, anchor: DOMRect | null) => void
}

export default function BoardCard({ session, column, touch = false, onOpen, onQuickReply, onHoverChange }: BoardCardProps) {
  const { t } = useAppTranslation()
  const needsYou = column === 'attention'
  const quickReply = canQuickReply(session)
  const preview = session.activitySummary || session.lastUserMessage
  const project = getPathLeaf(session.projectPath)
  const buttonSize = touch ? 'min-h-[44px] flex-1 text-sm' : 'px-3 py-1 text-xs'

  const reply = (event: React.MouseEvent, action: QuickReplyAction) => {
    event.stopPropagation()
    onQuickReply(session.id, action)
  }

  return (
    <div
      role="button"
      tabIndex={0}
      draggable={!touch}
      data-testid="board-card"
      data-session-id={session.id}
      data-column={column}
      onDragStart={(event) => startSessionDrag(event, session.id, getSessionDisplayName(session))}
      onMouseEnter={(event) => onHoverChange?.(session, event.currentTarget.getBoundingClientRect())}
      onMouseLeave={() => onHoverChange?.(session, null)}
      onClick={() => onOpen(session.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onOpen(session.id)
      }}
      style={project ? { ...getProjectColorStyle(project), borderLeftColor: 'hsl(var(--badge-hue) 60% 55%)' } : undefined}
      className={`flex cursor-pointer flex-col gap-2 rounded-[10px] border border-l-[3px] p-3 text-left transition-colors ${
        needsYou
          ? 'border-approval/50 bg-approval/10 hover:bg-approval/15'
          : 'border-border bg-surface hover:bg-hover'
      }`}
    >
      {project && (
        <span
          className="project-badge self-start rounded px-1.5 py-0.5 text-xs font-semibold"
          data-testid="board-card-project"
          title={session.projectPath}
        >
          {project}
        </span>
      )}
      <div className="flex items-center gap-2">
        <StatusGlyph column={column} />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-primary">
          {getSessionDisplayName(session)}
        </span>
        <span className={`shrink-0 text-[11px] tabular-nums ${needsYou ? 'text-approval' : 'text-muted'}`}>
          {formatRelativeTime(session.lastActivity)}
        </span>
      </div>
      {session.agentType && <div className="truncate text-[11px] text-muted">{session.agentType}</div>}
      {preview && (
        <div className="line-clamp-2 break-words rounded-md bg-base px-2 py-1.5 font-mono text-[11px] leading-4 text-secondary">
          {preview}
        </div>
      )}
      {needsYou && (
        <div className="flex items-center justify-end gap-1.5">
          {quickReply ? (
            <>
              <button type="button" className={`rounded-md bg-hover text-primary ${buttonSize}`} onClick={(event) => reply(event, 'deny')}>
                {t('workspace.deny')}
              </button>
              <button type="button" className={`rounded-md bg-accent font-medium text-accent-foreground ${buttonSize}`} onClick={(event) => reply(event, 'allow')}>
                {t('workspace.allow')}
              </button>
            </>
          ) : (
            <button
              type="button"
              className={`rounded-md bg-accent font-medium text-accent-foreground ${buttonSize}`}
              onClick={(event) => {
                event.stopPropagation()
                onOpen(session.id)
              }}
            >
              {t('workspace.openTerminal')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
