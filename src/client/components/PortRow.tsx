/**
 * PortRow.tsx - One port in the desktop sidebar: what listens on it, its address, and
 * what can be done with it. With a mouse the actions take the tags' place while hovered.
 */
import { useState } from 'react'
import {
  CheckIcon,
  Copy01Icon,
  Edit01Icon,
  LinkExternal01Icon,
  Monitor01Icon,
  PlusIcon,
  Trash01Icon,
} from '@untitledui-icons/react/line'
import type { PortEntry } from '@shared/portForward'
import { usePortActions } from '../hooks/usePortActions'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { usePortForwardStore } from '../stores/portForwardStore'
import PortEditForm from './PortEditForm'

const tagClass = 'rounded bg-surface px-1.5 py-0.5 text-[10px] font-medium leading-3'
/** Touch screens cannot hover, so there the actions stay in the row beside the tags. */
const ACTIONS_ON_HOVER =
  '[@media(hover:hover)]:absolute [@media(hover:hover)]:right-[12px] [@media(hover:hover)]:top-[8px] [@media(hover:hover)]:bg-hover [@media(hover:hover)]:pl-[8px] [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100'
const TAGS_YIELD = '[@media(hover:hover)]:group-hover:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-0'

interface PortRowProps {
  entry: PortEntry
  canEmbedPreview: boolean
  onSelectSession?: (sessionId: string) => void
}

export default function PortRow({ entry, canEmbedPreview, onSelectSession }: PortRowProps) {
  const { t } = useAppTranslation()
  const showVisibilityControl = usePortForwardStore((state) => state.config.authRequired === true)
  const [editing, setEditing] = useState(false)
  const { url, busy, copied, open, preview, copy, forward, remove } = usePortActions(entry)

  return (
    <div
      className="group relative border-b border-border-subtle px-[16px] py-[8px] transition-colors hover:bg-hover"
      data-testid={`port-row-${entry.port}`}
    >
      <div className="flex items-center gap-[8px]">
        <span
          className={`mt-[9px] h-[6px] w-[6px] shrink-0 self-start rounded-full ${entry.listening ? 'bg-waiting' : 'bg-muted/40'}`}
          title={entry.listening ? t('ports.listening') : t('ports.notListening')}
        />
        <div className="min-w-0 flex-1">
          <div className="flex h-[24px] items-center gap-[8px]">
            <span className="font-mono text-[13px] font-medium tabular-nums text-primary">
              {entry.port}
            </span>
            {(entry.label || entry.processName) && (
              <span className="min-w-0 truncate text-[13px] text-primary">{entry.label || entry.processName}</span>
            )}
            <span className={`ml-auto flex shrink-0 items-center gap-1.5 ${TAGS_YIELD}`}>
              {entry.protocol === 'https' && <span className={`${tagClass} text-secondary`}>HTTPS</span>}
              {entry.autoForwarded && <span className={`${tagClass} text-accent`}>{t('ports.autoBadge')}</span>}
              {showVisibilityControl && entry.visibility === 'public' && (
                <span className={`${tagClass} text-waiting`}>{t('ports.publicBadge')}</span>
              )}
            </span>
          </div>
          <div className="mt-0.5 flex h-[20px] items-center gap-[8px] text-[11px] text-muted">
            <span className="truncate font-mono" title={url}>
              {url.replace(/^https?:\/\//, '')}
            </span>
            {entry.sessionName && (
              <button
                type="button"
                disabled={!entry.sessionId || !onSelectSession}
                onClick={() => {
                  if (entry.sessionId && onSelectSession) onSelectSession(entry.sessionId)
                }}
                className="max-w-[120px] truncate rounded bg-surface px-1.5 py-0.5 text-[10px] text-secondary enabled:hover:text-primary disabled:cursor-default"
                title={entry.sessionName}
              >
                {entry.sessionName}
              </button>
            )}
          </div>
        </div>

        <div className={`flex shrink-0 items-center ${ACTIONS_ON_HOVER}`}>
          {canEmbedPreview && (
            <button
              type="button"
              disabled={busy}
              onClick={preview}
              title={t('ports.previewInTab')}
              aria-label={t('ports.previewInTab')}
              data-testid={`port-preview-${entry.port}`}
              className="flex size-[24px] items-center justify-center rounded-[4px] text-secondary hover:bg-hover hover:text-primary disabled:opacity-40"
            >
              <Monitor01Icon className="h-[14px] w-[14px]" />
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void open()}
            title={t('ports.openInBrowser')}
            aria-label={t('ports.openInBrowser')}
            data-testid={`port-open-${entry.port}`}
            className="flex size-[24px] items-center justify-center rounded-[4px] text-secondary hover:bg-hover hover:text-primary disabled:opacity-40"
          >
            <LinkExternal01Icon className="h-[14px] w-[14px]" />
          </button>
          <button
            type="button"
            onClick={() => void copy()}
            title={copied ? t('header.copied') : t('ports.copyUrl')}
            aria-label={t('ports.copyUrl')}
            data-testid={`port-copy-${entry.port}`}
            className="flex size-[24px] items-center justify-center rounded-[4px] text-secondary hover:bg-hover hover:text-primary"
          >
            {copied ? <CheckIcon className="h-[14px] w-[14px] text-waiting" /> : <Copy01Icon className="h-[14px] w-[14px]" />}
          </button>
          {entry.forwarded ? (
            <>
              <button
                type="button"
                onClick={() => setEditing((value) => !value)}
                title={t('ports.edit')}
                aria-label={t('ports.edit')}
                className="flex size-[24px] items-center justify-center rounded-[4px] text-secondary hover:bg-hover hover:text-primary"
              >
                <Edit01Icon className="h-[14px] w-[14px]" />
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void remove()}
                title={t('ports.remove')}
                aria-label={t('ports.remove')}
                data-testid={`port-remove-${entry.port}`}
                className="flex size-[24px] items-center justify-center rounded-[4px] text-muted hover:bg-hover hover:text-danger disabled:opacity-40"
              >
                <Trash01Icon className="h-[14px] w-[14px]" />
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void forward()}
              title={t('ports.forward')}
              aria-label={t('ports.forward')}
              data-testid={`port-pin-${entry.port}`}
              className="flex size-[24px] items-center justify-center rounded-[4px] text-secondary hover:bg-hover hover:text-accent disabled:opacity-40"
            >
              <PlusIcon className="h-[14px] w-[14px]" />
            </button>
          )}
        </div>
      </div>

      {editing && (
        <div className="mt-2">
          <PortEditForm entry={entry} onClose={() => setEditing(false)} />
        </div>
      )}
    </div>
  )
}
