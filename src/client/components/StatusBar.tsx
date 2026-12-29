/**
 * StatusBar.tsx - The thin bar along the bottom of the desktop layout: machine
 * load on the left, the next session waiting for the user on the right.
 */
import { ChevronRightIcon } from '@untitledui-icons/react/line'
import type { Session } from '@shared/types'
import { useBoardSummary } from '../hooks/useBoardSummary'
import { useStatusHosts } from '../hooks/useStatusHosts'
import { useAppTranslation } from '../i18n/useAppTranslation'
import StatusGlyph from './StatusGlyph'
import HostLoadButton from './monitor/HostLoadButton'

const itemClass = 'flex h-full items-center px-[8px] text-[12px] text-secondary transition-colors hover:bg-hover hover:text-primary'

interface StatusBarProps {
  sessions: Session[]
  selectedSessionId: string | null
  onOpenSession: (sessionId: string) => void
  onOpenChat: (chatId: string) => void
}

export default function StatusBar({ sessions, selectedSessionId, onOpenSession, onOpenChat }: StatusBarProps) {
  const { t } = useAppTranslation()
  const { nextTarget } = useBoardSummary(sessions, selectedSessionId)
  const hostIds = useStatusHosts(sessions.find((session) => session.id === selectedSessionId) ?? null)

  return (
    <footer data-testid="status-bar" className="flex h-[24px] shrink-0 items-center border-t border-border bg-sidebar px-[4px]">
      <div className="flex h-full min-w-0 shrink overflow-hidden">
        {hostIds.map((id) => <HostLoadButton key={id} hostId={id} className={`${itemClass} shrink-0 gap-[10px]`} testId={`status-host-${id}`} />)}
      </div>
      <span className="flex-1" />
      {nextTarget && (
        <button
          type="button"
          data-testid="status-next-attention"
          onClick={() => (nextTarget.kind === 'session' ? onOpenSession : onOpenChat)(nextTarget.id)}
          className={`${itemClass} min-w-0 max-w-[50%] gap-[6px]`}
        >
          <StatusGlyph column="attention" className="!h-[14px] !w-[14px]" />
          <span className="truncate">{t('workspace.nextAttention', { name: nextTarget.name })}</span>
          <ChevronRightIcon width={12} height={12} className="shrink-0" />
        </button>
      )}
    </footer>
  )
}
