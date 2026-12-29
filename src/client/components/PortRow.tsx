/**
 * PortRow.tsx - One port: what listens on it, its address, and what can be done
 * with it. On a pointer device the actions take the tags' place while hovered.
 */
import { useState, type FormEvent } from 'react'
import {
  CheckIcon,
  Copy01Icon,
  Edit01Icon,
  LinkExternal01Icon,
  Monitor01Icon,
  PlusIcon,
  Trash01Icon,
} from '@untitledui-icons/react/line'
import { PORT_LABEL_MAX_LENGTH, type PortEntry, type PortProtocol, type PortVisibility } from '@shared/portForward'
import { useAppTranslation } from '../i18n/useAppTranslation'
import {
  deletePortRule,
  openPortInNewTab,
  resolvePortDisplayUrl,
  savePortRule,
  updatePortRule,
} from '../lib/portForwardApi'
import { usePortForwardStore } from '../stores/portForwardStore'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { toastManager } from './Toast'

const tagClass = 'rounded bg-surface px-1.5 py-0.5 text-[10px] font-medium leading-3'
/** Touch screens cannot hover, so there the actions stay in the row beside the tags. */
const ACTIONS_ON_HOVER =
  'md:[@media(hover:hover)]:absolute md:[@media(hover:hover)]:right-[12px] md:[@media(hover:hover)]:top-[8px] md:[@media(hover:hover)]:bg-hover md:[@media(hover:hover)]:pl-[8px] md:[@media(hover:hover)]:opacity-0 md:[@media(hover:hover)]:group-hover:opacity-100 md:[@media(hover:hover)]:group-focus-within:opacity-100'
const TAGS_YIELD = 'md:[@media(hover:hover)]:group-hover:opacity-0 md:[@media(hover:hover)]:group-focus-within:opacity-0'

export default function PortRow({
  entry,
  canEmbedPreview,
  onSelectSession,
  onAfterOpen,
}: {
  entry: PortEntry
  canEmbedPreview: boolean
  onSelectSession?: (sessionId: string) => void
  onAfterOpen?: () => void
}) {
  const { t } = useAppTranslation()
  const config = usePortForwardStore((state) => state.config)
  const setSnapshot = usePortForwardStore((state) => state.setSnapshot)
  const openPortPreview = useWorkspaceStore((state) => state.openPortPreview)

  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [editLabel, setEditLabel] = useState(entry.label)
  const [editPath, setEditPath] = useState(entry.detectedPath || '/')
  const [editProtocol, setEditProtocol] = useState<PortProtocol>(entry.protocol)
  const [editVisibility, setEditVisibility] = useState<PortVisibility>(entry.visibility ?? 'private')
  const [editRewriteHost, setEditRewriteHost] = useState(entry.rewriteHost)

  const showVisibilityControl = config.authRequired === true
  const defaultPath = entry.detectedPath || '/'
  const resolved = resolvePortDisplayUrl(entry.port, entry.protocol, config, window.location, defaultPath)

  const handleOpenExternal = async () => {
    if (!config.authRequired) {
      window.open(resolved.url, '_blank', 'noopener')
      onAfterOpen?.()
      return
    }
    setBusy(true)
    try {
      await openPortInNewTab(entry.port, {
        nextPath: defaultPath,
        protocol: entry.protocol,
        autoForward: !entry.forwarded,
      })
      onAfterOpen?.()
    } catch (error) {
      toastManager.add({
        title: t('ports.openFailed'),
        description: error instanceof Error ? error.message : String(error),
        type: 'error',
      })
    } finally {
      setBusy(false)
    }
  }

  const handleOpenPreview = () => {
    openPortPreview(entry.port, defaultPath)
    onAfterOpen?.()
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(resolved.url)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      toastManager.add({ title: t('ports.copyFailed'), type: 'error' })
    }
  }

  const handlePinForward = async () => {
    setBusy(true)
    try {
      const result = await savePortRule({
        port: entry.port,
        label: entry.label || entry.processName || '',
        protocol: entry.protocol,
        rewriteHost: entry.rewriteHost,
        ...(entry.detectedPath ? { path: entry.detectedPath } : {}),
      })
      setSnapshot(result.ports)
    } catch (error) {
      toastManager.add({
        title: t('ports.saveFailed'),
        description: error instanceof Error ? error.message : String(error),
        type: 'error',
      })
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async () => {
    setBusy(true)
    try {
      const result = await deletePortRule(entry.port)
      setSnapshot(result.ports)
    } catch (error) {
      toastManager.add({
        title: t('ports.removeFailed'),
        description: error instanceof Error ? error.message : String(error),
        type: 'error',
      })
    } finally {
      setBusy(false)
    }
  }

  const handleSaveEdit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    try {
      const result = await updatePortRule(entry.port, {
        label: editLabel.trim(),
        path: editPath.trim() || '/',
        protocol: editProtocol,
        ...(showVisibilityControl ? { visibility: editVisibility } : {}),
        rewriteHost: editRewriteHost,
      })
      setSnapshot(result.ports)
      setEditing(false)
    } catch (error) {
      toastManager.add({
        title: t('ports.saveFailed'),
        description: error instanceof Error ? error.message : String(error),
        type: 'error',
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="group relative border-b border-border-subtle px-3 py-2.5 transition-colors hover:bg-hover md:px-[16px] md:py-[8px]"
      data-testid={`port-row-${entry.port}`}
    >
      <div className="flex items-center gap-2.5 md:gap-[8px]">
        <span
          className={`h-2 w-2 shrink-0 rounded-full md:h-[6px] md:w-[6px] md:self-start md:mt-[9px] ${entry.listening ? 'bg-waiting' : 'bg-muted/40'}`}
          title={entry.listening ? t('ports.listening') : t('ports.notListening')}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 md:h-[24px] md:gap-[8px]">
            <span className="font-mono text-xs font-semibold tabular-nums text-primary md:text-[13px] md:font-medium">
              {entry.port}
            </span>
            {(entry.label || entry.processName) && (
              <span className="min-w-0 truncate text-xs text-primary md:text-[13px]">{entry.label || entry.processName}</span>
            )}
            <span className={`flex shrink-0 items-center gap-1.5 md:ml-auto ${TAGS_YIELD}`}>
              {entry.protocol === 'https' && <span className={`${tagClass} text-secondary`}>HTTPS</span>}
              {entry.autoForwarded && <span className={`${tagClass} text-accent`}>{t('ports.autoBadge')}</span>}
              {showVisibilityControl && entry.visibility === 'public' && (
                <span className={`${tagClass} text-waiting`}>{t('ports.publicBadge')}</span>
              )}
            </span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted md:h-[20px] md:flex-nowrap md:gap-[8px]">
            <span className="truncate font-mono" title={resolved.url}>
              {resolved.url.replace(/^https?:\/\//, '')}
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

        <div className={`flex shrink-0 items-center gap-1 md:gap-0 ${ACTIONS_ON_HOVER}`}>
          {canEmbedPreview && (
            <button
              type="button"
              disabled={busy}
              onClick={handleOpenPreview}
              title={t('ports.previewInTab')}
              aria-label={t('ports.previewInTab')}
              data-testid={`port-preview-${entry.port}`}
              className="flex size-10 items-center justify-center rounded-md text-secondary hover:bg-hover hover:text-primary disabled:opacity-40 md:size-[24px] md:rounded-[4px]"
            >
              <Monitor01Icon className="h-4 w-4 md:h-[14px] md:w-[14px]" />
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleOpenExternal()}
            title={t('ports.openInBrowser')}
            aria-label={t('ports.openInBrowser')}
            data-testid={`port-open-${entry.port}`}
            className="flex size-10 items-center justify-center rounded-md text-secondary hover:bg-hover hover:text-primary disabled:opacity-40 md:size-[24px] md:rounded-[4px]"
          >
            <LinkExternal01Icon className="h-4 w-4 md:h-[14px] md:w-[14px]" />
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            title={copied ? t('header.copied') : t('ports.copyUrl')}
            aria-label={t('ports.copyUrl')}
            data-testid={`port-copy-${entry.port}`}
            className="flex size-10 items-center justify-center rounded-md text-secondary hover:bg-hover hover:text-primary md:size-[24px] md:rounded-[4px]"
          >
            {copied ? <CheckIcon className="h-4 w-4 text-waiting md:h-[14px] md:w-[14px]" /> : <Copy01Icon className="h-4 w-4 md:h-[14px] md:w-[14px]" />}
          </button>
          {entry.forwarded ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setEditLabel(entry.label)
                  setEditPath(entry.detectedPath || '/')
                  setEditProtocol(entry.protocol)
                  setEditVisibility(entry.visibility ?? 'private')
                  setEditRewriteHost(entry.rewriteHost)
                  setEditing((value) => !value)
                }}
                title={t('ports.edit')}
                aria-label={t('ports.edit')}
                className="flex size-10 items-center justify-center rounded-md text-secondary hover:bg-hover hover:text-primary md:size-[24px] md:rounded-[4px]"
              >
                <Edit01Icon className="h-4 w-4 md:h-[14px] md:w-[14px]" />
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDelete()}
                title={t('ports.remove')}
                aria-label={t('ports.remove')}
                data-testid={`port-remove-${entry.port}`}
                className="flex size-10 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-danger disabled:opacity-40 md:size-[24px] md:rounded-[4px]"
              >
                <Trash01Icon className="h-4 w-4 md:h-[14px] md:w-[14px]" />
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handlePinForward()}
              title={t('ports.forward')}
              aria-label={t('ports.forward')}
              data-testid={`port-pin-${entry.port}`}
              className="flex size-10 items-center justify-center rounded-md text-secondary hover:bg-hover hover:text-accent disabled:opacity-40 md:size-[24px] md:rounded-[4px]"
            >
              <PlusIcon className="h-4 w-4 md:h-[14px] md:w-[14px]" />
            </button>
          )}
        </div>
      </div>

      {editing && (
        <form onSubmit={(e) => void handleSaveEdit(e)} className="mt-2 space-y-2 border-t border-border/60 pt-2">
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={editLabel}
              maxLength={PORT_LABEL_MAX_LENGTH}
              onChange={(e) => setEditLabel(e.target.value)}
              placeholder={t('ports.labelPlaceholder')}
              className="min-w-0 flex-1 rounded border border-border bg-base px-2 py-1 text-xs text-primary placeholder:text-muted focus:border-secondary focus:outline-none"
            />
            <select
              value={editProtocol}
              onChange={(e) => setEditProtocol(e.target.value as PortProtocol)}
              aria-label={t('ports.protocol')}
              className="rounded border border-border bg-base px-1.5 py-1 text-xs text-primary focus:border-secondary focus:outline-none"
            >
              <option value="http">HTTP</option>
              <option value="https">HTTPS</option>
            </select>
          </div>
          <input
            type="text"
            value={editPath}
            onChange={(e) => setEditPath(e.target.value)}
            placeholder="/water-sim/showcase"
            aria-label={t('ports.previewPath')}
            className="w-full rounded border border-border bg-base px-2 py-1 font-mono text-xs text-primary placeholder:text-muted focus:border-secondary focus:outline-none"
          />
          {showVisibilityControl && (
            <div className="flex items-center justify-between gap-2 text-[11px] text-secondary">
              <span>{t('ports.visibility')}</span>
              <select
                value={editVisibility}
                onChange={(e) => setEditVisibility(e.target.value as PortVisibility)}
                aria-label={t('ports.visibility')}
                className="rounded border border-border bg-base px-1.5 py-1 text-xs text-primary focus:border-secondary focus:outline-none"
              >
                <option value="private">{t('ports.visibilityPrivate')}</option>
                <option value="public">{t('ports.visibilityPublic')}</option>
              </select>
            </div>
          )}
          <label className="flex items-center gap-2 text-[11px] text-secondary">
            <input
              type="checkbox"
              checked={editRewriteHost}
              onChange={(e) => setEditRewriteHost(e.target.checked)}
              className="rounded border-border"
            />
            <span>{t('ports.rewriteHost')}</span>
          </label>
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="rounded border border-border px-2 py-1 text-[11px] text-secondary hover:bg-hover hover:text-primary"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded bg-accent px-2 py-1 text-[11px] font-medium text-accent-foreground hover:bg-accent/90 disabled:opacity-50"
            >
              {t('common.save')}
            </button>
          </div>
        </form>
      )}
    </div>
  )
}
