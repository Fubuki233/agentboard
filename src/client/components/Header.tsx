import { useState } from 'react'
import type { ConnectionStatus } from '../stores/sessionStore'
import { useSettingsStore } from '../stores/settingsStore'
import { PlusIcon } from '@untitledui-icons/react/line'
import Copy01Icon from '@untitledui-icons/react/line/esm/Copy01Icon'
import Settings02Icon from '@untitledui-icons/react/line/esm/Settings02Icon'
import SwitchHorizontal01Icon from '@untitledui-icons/react/line/esm/SwitchHorizontal01Icon'
import { getEffectiveModifier, getModifierDisplay } from '../utils/device'
import { useAppTranslation } from '../i18n/useAppTranslation'

interface HeaderProps {
  connectionStatus: ConnectionStatus
  onNewSession: () => void
  onOpenSettings: () => void
  tailscaleIp: string | null
  authUsername?: string
  systemUser?: string
  slotName?: string
  onSwitchSlot?: () => void
  onSignOut?: () => void
  /** The sidebar has its own new-session button on desktop. */
  hideNewSession?: boolean
  /** The sidebar footer has its own settings button on desktop. */
  hideSettings?: boolean
}

const statusDot: Record<ConnectionStatus, string> = {
  connected: 'bg-working',
  connecting: 'bg-approval',
  reconnecting: 'bg-approval',
  disconnected: 'bg-danger',
}

export default function Header({
  connectionStatus,
  onNewSession,
  onOpenSettings,
  tailscaleIp,
  authUsername,
  systemUser,
  slotName,
  onSwitchSlot,
  onSignOut,
  hideNewSession = false,
  hideSettings = false,
}: HeaderProps) {
  const { t } = useAppTranslation()
  const [copied, setCopied] = useState(false)
  const shortcutModifier = useSettingsStore((state) => state.shortcutModifier)
  const modDisplay = getModifierDisplay(getEffectiveModifier(shortcutModifier))

  const handleCopyTailscaleUrl = () => {
    if (!tailscaleIp) return
    const url = `http://${tailscaleIp}:${window.location.port || '4040'}`
    navigator.clipboard.writeText(url)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <header className="flex h-10 shrink-0 items-center justify-between border-b border-border bg-sidebar px-3">
      <div className="flex items-center gap-2">
        <h1 className="text-sm font-semibold tracking-tight text-accent text-balance">
          AGENTBOARD
        </h1>
        <div className="flex items-center gap-1.5 text-xs text-muted">
          <span className={`h-2 w-2 rounded-full ${statusDot[connectionStatus]}`} />
          {systemUser && (
            <span className="font-mono text-[10px] text-secondary" title={t('header.serverUser')}>
              {systemUser}
            </span>
          )}
          {slotName && (
            <button
              type="button"
              onClick={onSwitchSlot}
              disabled={!onSwitchSlot}
              className="flex max-w-[8rem] items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] text-secondary transition-colors hover:bg-hover hover:text-primary disabled:cursor-default"
              title={t('header.switchSlot', { name: slotName })}
              aria-label={t('header.switchSlot', { name: slotName })}
            >
              <span className="truncate">{slotName}</span>
              {onSwitchSlot && <SwitchHorizontal01Icon width={10} height={10} className="shrink-0" />}
            </button>
          )}
          {tailscaleIp && (
            <button
              onClick={handleCopyTailscaleUrl}
              className="ml-3 inline-flex items-center gap-1 text-muted/70 hover:text-muted transition-colors cursor-pointer"
              title={t('header.tailscaleCopy')}
            >
              <span className="leading-none translate-y-[1px]">{copied ? t('header.copied') : tailscaleIp}</span>
              {!copied && <Copy01Icon width={12} height={12} className="shrink-0" />}
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        {onSignOut && (
          <button
            onClick={onSignOut}
            className="mr-0.5 h-7 rounded border border-border px-2 text-[10px] uppercase tracking-wider text-muted transition-colors hover:bg-hover hover:text-primary"
            title={authUsername ? t('header.signedInAs', { username: authUsername }) : t('header.signOut')}
          >
            {t('header.signOut')}
          </button>
        )}
        {!hideNewSession && <button
          onClick={onNewSession}
          className="flex h-7 w-7 items-center justify-center rounded bg-accent text-accent-foreground hover:bg-accent/90 active:scale-95 transition-all"
          title={t('header.newSessionShortcut', { shortcut: `${modDisplay}N` })}
          aria-label={t('header.newSession')}
        >
          <PlusIcon width={16} height={16} />
        </button>}
        {!hideSettings && <button
          onClick={onOpenSettings}
          className="flex h-7 w-7 items-center justify-center rounded border border-border text-secondary hover:bg-hover hover:text-primary active:scale-95 transition-all"
          title={t('header.settings')}
          aria-label={t('header.settings')}
        >
          <Settings02Icon width={14} height={14} />
        </button>}
      </div>
    </header>
  )
}
