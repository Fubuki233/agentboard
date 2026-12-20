import { useState } from 'react'
import type { ConnectionStatus } from '../stores/sessionStore'
import { useSettingsStore } from '../stores/settingsStore'
import { PlusIcon } from '@untitledui-icons/react/line'
import Copy01Icon from '@untitledui-icons/react/line/esm/Copy01Icon'
import LogOut01Icon from '@untitledui-icons/react/line/esm/LogOut01Icon'
import Settings02Icon from '@untitledui-icons/react/line/esm/Settings02Icon'
import SwitchHorizontal01Icon from '@untitledui-icons/react/line/esm/SwitchHorizontal01Icon'
import { getEffectiveModifier, getModifierDisplay } from '../utils/device'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { GeminiSparkleIcon } from './AgentIcon'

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
    <header className="flex min-h-[52px] shrink-0 items-center justify-between border-b border-border-subtle bg-sidebar px-3 md:h-11 md:min-h-0">
      <div className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden="true"
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-surface"
        >
          <GeminiSparkleIcon className="h-4 w-4" />
        </span>
        <h1 className="text-[13px] font-semibold tracking-tight text-primary text-balance">
          AGENTBOARD
        </h1>
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
          <span className={`h-2 w-2 shrink-0 rounded-full ${statusDot[connectionStatus]}`} />
          {systemUser && (
            <span className="truncate font-mono text-[11px] text-secondary" title={t('header.serverUser')}>
              {systemUser}
            </span>
          )}
          {slotName && (
            <button
              type="button"
              onClick={onSwitchSlot}
              disabled={!onSwitchSlot}
              className="flex max-w-[8rem] items-center gap-1 rounded-md border border-border bg-elevated px-2 py-1 text-xs text-secondary transition-colors hover:bg-hover hover:text-primary disabled:cursor-default md:px-1.5 md:py-0.5 md:text-[10px]"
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
              className="ml-2 inline-flex items-center gap-1 text-muted/80 hover:text-primary transition-colors cursor-pointer"
              title={t('header.tailscaleCopy')}
            >
              <span className="font-mono text-[11px] leading-none">{copied ? t('header.copied') : tailscaleIp}</span>
              {!copied && <Copy01Icon width={12} height={12} className="shrink-0" />}
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        {onSignOut && (
          <button
            onClick={onSignOut}
            className="flex size-[42px] items-center justify-center rounded-md text-secondary transition-colors hover:bg-hover hover:text-primary md:size-7"
            title={authUsername ? t('header.signedInAs', { username: authUsername }) : t('header.signOut')}
            aria-label={t('header.signOut')}
          >
            <LogOut01Icon width={16} height={16} />
          </button>
        )}
        {!hideNewSession && <button
          onClick={onNewSession}
          className="flex size-[42px] items-center justify-center rounded-md bg-accent text-accent-foreground hover:bg-accent/90 active:scale-95 transition-all md:size-7"
          title={t('header.newSessionShortcut', { shortcut: `${modDisplay}N` })}
          aria-label={t('header.newSession')}
        >
          <PlusIcon width={18} height={18} className="md:h-4 md:w-4" />
        </button>}
        {!hideSettings && <button
          onClick={onOpenSettings}
          className="flex size-[42px] items-center justify-center rounded-md border border-border text-secondary hover:bg-hover hover:text-primary active:scale-95 transition-all md:size-7"
          title={t('header.settings')}
          aria-label={t('header.settings')}
        >
          <Settings02Icon width={18} height={18} className="md:h-3.5 md:w-3.5" />
        </button>}
      </div>
    </header>
  )
}
