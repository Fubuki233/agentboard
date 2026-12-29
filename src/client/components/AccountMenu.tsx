/**
 * AccountMenu.tsx - The avatar in the activity bar and its menu: who is signed in,
 * the connection, the workspace slot, the Tailscale address and signing out.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckIcon, Copy01Icon, LogOut01Icon, SwitchHorizontal01Icon } from '@untitledui-icons/react/line'
import type { ConnectionStatus } from '../stores/sessionStore'
import { useEscapeToClose } from '../hooks/useEscapeToClose'
import { useAppTranslation } from '../i18n/useAppTranslation'

const COPIED_MS = 1500

const STATUS_DOT: Record<ConnectionStatus, string> = {
  connected: 'bg-working',
  connecting: 'bg-approval',
  reconnecting: 'bg-approval',
  disconnected: 'bg-danger',
}

export interface AccountMenuProps {
  connectionStatus: ConnectionStatus
  userName: string
  slotName?: string
  onSwitchSlot?: () => void
  tailscaleIp: string | null
  onSignOut?: () => void
}

const rowClass = 'flex h-[48px] w-full items-center gap-[10px] pl-[16px] pr-[14px] text-left text-[14px] transition-colors enabled:hover:bg-hover md:h-[34px] md:gap-[8px] md:px-[12px] md:text-[13px]'

export default function AccountMenu({
  connectionStatus,
  userName,
  slotName,
  onSwitchSlot,
  tailscaleIp,
  onSignOut,
}: AccountMenuProps) {
  const { t } = useAppTranslation()
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)

  const close = useCallback(() => {
    setOpen(false)
    buttonRef.current?.focus()
  }, [])
  useEscapeToClose(open, close)

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', closeOutside)
    return () => document.removeEventListener('mousedown', closeOutside)
  }, [open])

  const copyAddress = () => {
    void navigator.clipboard.writeText(`http://${tailscaleIp}:${window.location.port || '4040'}`)
    setCopied(true)
    setTimeout(() => setCopied(false), COPIED_MS)
  }

  const statusLabel = t(`workspace.account.${connectionStatus}`)

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label={`${userName}, ${statusLabel}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={userName}
        data-testid="account-menu-button"
        className="relative flex h-[48px] w-full items-center justify-center md:h-[44px]"
      >
        <span className="flex size-[28px] items-center justify-center rounded-full bg-hover text-[13px] font-medium uppercase text-primary md:size-[26px] md:text-[12px]">
          {Array.from(userName)[0]}
        </span>
        <span className={`absolute left-[34px] top-[30px] size-[8px] rounded-full ring-2 ring-sidebar md:left-[30px] md:top-[28px] md:size-[7px] ${STATUS_DOT[connectionStatus]}`} />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={userName}
          data-testid="account-menu"
          className="absolute bottom-[-46px] left-[64px] z-50 w-[min(272px,calc(100vw-118px))] divide-y divide-border overflow-hidden rounded-[8px] border border-border bg-elevated shadow-xl md:bottom-0 md:left-[56px] md:w-[248px]"
        >
          <div className="flex h-[52px] items-center gap-[8px] px-[16px] md:h-[50px] md:px-[12px]">
            <span className="min-w-0 flex-1 truncate text-[16px] font-medium text-primary md:text-[14px]">{userName}</span>
            <span className={`size-[7px] shrink-0 rounded-full ${STATUS_DOT[connectionStatus]}`} />
            <span className="shrink-0 text-[13px] text-secondary md:text-[12px]">{statusLabel}</span>
          </div>
          {(slotName || tailscaleIp) && (
            <div className="md:py-[4px]">
              {slotName && (
                <button
                  type="button"
                  className={rowClass}
                  disabled={!onSwitchSlot}
                  onClick={() => {
                    setOpen(false)
                    onSwitchSlot?.()
                  }}
                  data-testid="account-switch-slot"
                >
                  <span className="shrink-0 text-secondary">{t('workspace.account.slot')}</span>
                  <span className="min-w-0 flex-1 truncate text-right text-primary">{slotName}</span>
                  {onSwitchSlot && <SwitchHorizontal01Icon className="size-[17px] shrink-0 text-muted md:size-[14px]" />}
                </button>
              )}
              {tailscaleIp && (
                <button
                  type="button"
                  className={rowClass}
                  onClick={copyAddress}
                  title={copied ? t('header.copied') : t('header.tailscaleCopy')}
                  data-testid="account-copy-tailscale"
                >
                  <span className="shrink-0 text-secondary">Tailscale</span>
                  <span className="min-w-0 flex-1 truncate text-right font-mono text-[13px] text-primary md:text-[12px]">{tailscaleIp}</span>
                  {copied ? (
                    <CheckIcon className="size-[17px] shrink-0 text-waiting md:size-[14px]" />
                  ) : (
                    <Copy01Icon className="size-[17px] shrink-0 text-muted md:size-[14px]" />
                  )}
                </button>
              )}
            </div>
          )}
          {onSignOut && (
            <div className="md:py-[4px]">
              <button type="button" className={rowClass} onClick={onSignOut} data-testid="account-sign-out">
                <span className="flex-1 text-primary">{t('header.signOut')}</span>
                <LogOut01Icon className="size-[17px] shrink-0 text-muted md:size-[14px]" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
