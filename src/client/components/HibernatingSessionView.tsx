/**
 * HibernatingSessionView.tsx - A sleeping session's transcript with its wake action.
 */
import AlertTriangleIcon from '@untitledui-icons/react/line/esm/AlertTriangleIcon'
import type { AgentSession } from '@shared/types'
import { getPathLeaf } from '../utils/sessionLabel'
import { formatRelativeTime } from '../utils/time'
import { useAppTranslation } from '../i18n/useAppTranslation'
import SessionPreviewContent from './SessionPreviewContent'

interface HibernatingSessionViewProps {
  session: AgentSession
  onResume: (sessionId: string) => void
  onMoveToHistory?: (sessionId: string) => void
}

export default function HibernatingSessionView({ session, onResume, onMoveToHistory }: HibernatingSessionViewProps) {
  const { t } = useAppTranslation()
  const displayName = session.displayName || getPathLeaf(session.projectPath) || session.sessionId.slice(0, 8)
  const projectName = getPathLeaf(session.projectPath)
  const lastActivity = formatRelativeTime(session.lastActivityAt)

  return (
<div className="absolute inset-0 z-10 overflow-y-auto bg-base">
      <div className="mx-auto flex min-h-full w-full max-w-5xl flex-col gap-4 p-4 md:p-6">
        <div className="border-b border-border pb-4">
          <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                <h2 className="min-w-0 truncate text-lg font-semibold text-primary">
                  {displayName}
                </h2>
                <span className="rounded-full bg-blue-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-blue-400">
                  {t('session.hibernating')}
                </span>
                {projectName && (
                  <span className="text-muted">
                    {projectName}
                  </span>
                )}
                <span className="text-muted">
                  {t('terminal.lastActive', { time: lastActivity })}
                </span>
              </div>
              {session.lastResumeError && (
                <div
                  className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-2 py-1 text-xs text-amber-400"
                  title={t('preview.lastWakeFailed', { error: session.lastResumeError })}
                >
                  <AlertTriangleIcon width={12} height={12} />
                  {t('terminal.lastWakeFailed')}
                </div>
              )}
              {session.lastUserMessage && (
                <p className="max-h-28 max-w-3xl overflow-y-auto whitespace-pre-wrap break-words pr-2 text-sm leading-6 text-secondary">
                  {session.lastUserMessage}
                </p>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => onResume(session.sessionId)}
                className="btn btn-primary hidden md:inline-flex"
              >
                {t('common.wake')}
              </button>
              {onMoveToHistory && (
                <button
                  type="button"
                  onClick={() => onMoveToHistory(session.sessionId)}
                  className="btn btn-secondary"
                >
                  {t('session.moveHistory')}
                </button>
              )}
            </div>
          </div>
        </div>

        <SessionPreviewContent session={session} />
      </div>
    </div>
  )
}
