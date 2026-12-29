/**
 * PhonePortRow.tsx - One port in the phone drawer. A tap opens the row to the session it
 * came from and to labelled actions, since there is no hover to show them.
 */
import { useState, type ComponentType, type SVGProps } from 'react'
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  Copy01Icon,
  Edit01Icon,
  LinkExternal01Icon,
  MessageSquare01Icon,
  PlusIcon,
  Trash01Icon,
} from '@untitledui-icons/react/line'
import type { PortEntry } from '@shared/portForward'
import { usePortActions } from '../../hooks/usePortActions'
import { useAppTranslation } from '../../i18n/useAppTranslation'
import { usePortForwardStore } from '../../stores/portForwardStore'
import PortEditForm from '../PortEditForm'

const tagClass = 'shrink-0 rounded-[4px] bg-surface px-[6px] text-[11px] font-medium leading-[20px]'

function Action({ icon: Icon, label, onClick, disabled, testId }: {
  icon: ComponentType<SVGProps<SVGSVGElement>>
  label: string
  onClick: () => void
  disabled?: boolean
  testId: string
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      data-testid={testId}
      className="flex h-full min-w-0 flex-1 items-center justify-center gap-[5px] text-[13px] text-secondary active:text-primary disabled:opacity-40"
    >
      <Icon width={17} height={17} className="shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  )
}

interface PhonePortRowProps {
  entry: PortEntry
  onSelectSession?: (sessionId: string) => void
}

export default function PhonePortRow({ entry, onSelectSession }: PhonePortRowProps) {
  const { t } = useAppTranslation()
  const authRequired = usePortForwardStore((state) => state.config.authRequired === true)
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(false)
  const { url, busy, copied, open, copy, forward, remove } = usePortActions(entry)
  const { port, sessionId, sessionName } = entry
  const Chevron = expanded ? ChevronUpIcon : ChevronDownIcon

  return (
    <div data-testid={`port-row-${port}`} className={`border-b border-border ${expanded ? 'bg-hover' : ''}`}>
      <button
        type="button"
        aria-expanded={expanded}
        data-testid={`port-toggle-${port}`}
        onClick={() => {
          setExpanded((value) => !value)
          setEditing(false)
        }}
        className="flex h-[64px] w-full flex-col justify-center gap-[4px] px-[16px] text-left"
      >
        <span className="flex h-[22px] w-full items-center gap-[8px] text-[14px] text-primary">
          <span
            role="img"
            aria-label={entry.listening ? t('ports.listening') : t('ports.notListening')}
            className={`size-[7px] shrink-0 rounded-full ${entry.listening ? 'bg-waiting' : 'bg-muted'}`}
          />
          <span className="font-mono font-medium tabular-nums">{port}</span>
          <span className="min-w-0 flex-1 truncate">{entry.label || entry.processName}</span>
          {entry.protocol === 'https' && <span className={`${tagClass} text-secondary`}>HTTPS</span>}
          {entry.autoForwarded && <span className={`${tagClass} text-accent`}>{t('ports.autoBadge')}</span>}
          {authRequired && entry.visibility === 'public' && <span className={`${tagClass} text-waiting`}>{t('ports.publicBadge')}</span>}
          <Chevron width={14} height={14} className="shrink-0 text-muted" />
        </span>
        <span className="flex h-[20px] w-full items-center gap-[8px] pl-[15px] text-[12px] text-muted">
          <span className="min-w-0 truncate font-mono">{url.replace(/^https?:\/\//, '')}</span>
          {sessionName && !expanded && (
            <span className="min-w-[56px] shrink truncate rounded-[4px] bg-surface px-[6px] text-[11px] leading-[20px] text-secondary">{sessionName}</span>
          )}
        </span>
      </button>
      {expanded && sessionName && (
        <button
          type="button"
          disabled={!sessionId || !onSelectSession}
          onClick={() => sessionId && onSelectSession?.(sessionId)}
          data-testid={`port-session-${port}`}
          className="flex h-[44px] w-full items-center gap-[8px] border-t border-border pl-[31px] pr-[14px] text-left text-[14px] text-primary"
        >
          <MessageSquare01Icon width={16} height={16} className="shrink-0 text-muted" />
          <span className="min-w-0 flex-1 truncate">{sessionName}</span>
          {sessionId && onSelectSession && <ChevronRightIcon width={14} height={14} className="shrink-0 text-muted" />}
        </button>
      )}
      {expanded && (
        <div className="flex h-[44px] border-t border-border px-[8px]">
          <Action icon={LinkExternal01Icon} label={t('ports.action.open')} disabled={busy} onClick={() => void open()} testId={`port-open-${port}`} />
          <Action
            icon={copied ? CheckIcon : Copy01Icon}
            label={copied ? t('header.copied') : t('ports.action.copy')}
            onClick={() => void copy()}
            testId={`port-copy-${port}`}
          />
          {entry.forwarded ? (
            <>
              <Action icon={Edit01Icon} label={t('ports.action.edit')} onClick={() => setEditing((value) => !value)} testId={`port-edit-${port}`} />
              <Action icon={Trash01Icon} label={t('ports.action.remove')} disabled={busy} onClick={() => void remove()} testId={`port-remove-${port}`} />
            </>
          ) : (
            <Action icon={PlusIcon} label={t('ports.action.forward')} disabled={busy} onClick={() => void forward()} testId={`port-pin-${port}`} />
          )}
        </div>
      )}
      {editing && (
        <div className="px-[16px] pb-[12px]">
          <PortEditForm entry={entry} onClose={() => setEditing(false)} />
        </div>
      )}
    </div>
  )
}
