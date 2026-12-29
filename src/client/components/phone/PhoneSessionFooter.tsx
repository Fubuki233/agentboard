/**
 * PhoneSessionFooter.tsx - Below the phone's session list: how loaded the machines are,
 * the ones that need a look first, and the button for a new chat.
 */
import { PlusIcon } from '@untitledui-icons/react/line'
import type { Session } from '@shared/types'
import { useStatusHosts } from '../../hooks/useStatusHosts'
import { useAppTranslation } from '../../i18n/useAppTranslation'
import { alertHostsFirst } from '../../lib/monitorHosts'
import { useHostMetricsStore } from '../../stores/hostMetricsStore'
import HostLoadButton from '../monitor/HostLoadButton'

const MAX_HOSTS = 2
const MAX_METRICS = 2

interface PhoneSessionFooterProps {
  /** The status bar's setting to follow the terminal's machine applies here too. */
  selectedSession: Session | null
  onNewChat: () => void
}

export default function PhoneSessionFooter({ selectedSession, onNewChat }: PhoneSessionFooterProps) {
  const { t } = useAppTranslation()
  const hosts = useHostMetricsStore((state) => state.hosts)
  const metrics = useHostMetricsStore((state) => state.metrics)
  const usual = useStatusHosts(selectedSession)
  const others = hosts.map((host) => host.id).filter((id) => !usual.includes(id))
  const shown = alertHostsFirst([...usual, ...others], hosts, metrics).slice(0, MAX_HOSTS)

  return (
    <div
      data-testid="phone-session-footer"
      className="flex shrink-0 items-start gap-[8px] border-t border-border pl-[16px] pr-[12px] py-[8px]"
    >
      <div className="flex min-h-[44px] min-w-0 flex-1 flex-col justify-center">
        {shown.map((id) => (
          <HostLoadButton
            key={id}
            hostId={id}
            testId={`phone-host-${id}`}
            maxMetrics={MAX_METRICS}
            className="flex h-[22px] w-full items-center gap-[7px] text-[12px] text-secondary"
          />
        ))}
      </div>
      <button
        type="button"
        onClick={onNewChat}
        aria-label={t('workspace.newChat')}
        data-testid="phone-new-chat"
        className="flex h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-[5px] rounded-[8px] border border-border bg-surface pl-[9px] pr-[11px] text-[13px] font-medium text-primary active:bg-hover"
      >
        <PlusIcon width={16} height={16} />
        <span className="max-[374px]:hidden">{t('workspace.newChat')}</span>
      </button>
    </div>
  )
}
