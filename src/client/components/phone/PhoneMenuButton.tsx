/**
 * PhoneMenuButton.tsx - Opens the phone drawer from a title bar. Its dot says that a
 * monitored machine needs a look.
 */
import { Menu05Icon } from '@untitledui-icons/react/line'
import { useMonitorAlert } from '../../hooks/useMonitorAlert'
import { useAppTranslation } from '../../i18n/useAppTranslation'
import { ALERT_DOT } from '../monitor/monitorStyles'

export default function PhoneMenuButton({ onClick }: { onClick: () => void }) {
  const { t } = useAppTranslation()
  const alert = useMonitorAlert()
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={t('terminal.openMenu')}
      data-testid="phone-menu"
      className="relative flex size-[44px] shrink-0 items-center justify-center rounded-full text-secondary active:bg-hover active:text-primary"
    >
      <Menu05Icon width={24} height={24} />
      {alert && (
        <span
          data-testid="phone-menu-dot"
          className={`absolute left-[30px] top-[6px] size-[8px] rounded-full ring-2 ring-base ${ALERT_DOT[alert]}`}
        />
      )}
    </button>
  )
}
