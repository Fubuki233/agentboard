/**
 * PhoneNextButton.tsx - How many sessions and chats wait for the user out of sight. A tap
 * opens the first of them.
 */
import { ChevronRightIcon } from '@untitledui-icons/react/line'
import type { Session } from '@shared/types'
import { useBoardSummary } from '../../hooks/useBoardSummary'
import { useAppTranslation } from '../../i18n/useAppTranslation'
import StatusGlyph from '../StatusGlyph'

interface PhoneNextButtonProps {
  sessions: Session[]
  /** The terminal on screen, if it is one. */
  selectedSessionId: string | null
  onOpenSession: (sessionId: string) => void
  onOpenChat: (chatId: string) => void
}

export default function PhoneNextButton({ sessions, selectedSessionId, onOpenSession, onOpenChat }: PhoneNextButtonProps) {
  const { t } = useAppTranslation()
  const { nextTarget, waitingElsewhere } = useBoardSummary(sessions, selectedSessionId)
  if (!nextTarget) return null
  return (
    <button
      type="button"
      data-testid="phone-next-attention"
      aria-label={t('workspace.nextAttention', { name: nextTarget.name })}
      onClick={() => (nextTarget.kind === 'session' ? onOpenSession : onOpenChat)(nextTarget.id)}
      className="flex h-[44px] shrink-0 items-center px-[2px]"
    >
      <span className="flex h-[30px] items-center gap-[4px] rounded-full bg-surface pl-[8px] pr-[7px] text-[13px] font-medium tabular-nums text-approval">
        <StatusGlyph column="attention" className="!h-[16px] !w-[16px]" />
        {waitingElsewhere}
        <ChevronRightIcon width={12} height={12} className="text-muted" />
      </span>
    </button>
  )
}
