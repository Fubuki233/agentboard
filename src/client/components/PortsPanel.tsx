/**
 * PortsPanel.tsx - VS Code-style Ports panel for Dockview and mobile modal.
 * Shows manually forwarded ports and auto-detected local listening ports with
 * one-click preview, open in new tab, copy URL, and session jump.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { IDockviewPanelHeaderProps, IDockviewPanelProps } from 'dockview-react'
import {
  CheckIcon,
  Copy01Icon,
  Edit01Icon,
  Globe01Icon,
  LinkExternal01Icon,
  Monitor01Icon,
  PlusIcon,
  RefreshCw01Icon,
  Trash01Icon,
  XCloseIcon,
} from '@untitledui-icons/react/line'
import {
  PORT_LABEL_MAX_LENGTH,
  isValidPort,
  type PortEntry,
  type PortProtocol,
  type PortVisibility,
} from '@shared/portForward'
import { useAppTranslation } from '../i18n/useAppTranslation'
import {
  deletePortRule,
  fetchPorts,
  openPortInNewTab,
  resolvePortDisplayUrl,
  savePortRule,
  updatePortRule,
} from '../lib/portForwardApi'
import { usePortForwardStore } from '../stores/portForwardStore'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { toastManager } from './Toast'
import { useWorkspaceActions } from './workspaceContext'

interface PortsContentProps {
  canEmbedPreview: boolean
  onSelectSession?: (sessionId: string) => void
  onAfterOpen?: () => void
}

function PortRow({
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
      className="group border-b border-border-subtle px-3 py-2.5 transition-colors hover:bg-hover/60"
      data-testid={`port-row-${entry.port}`}
    >
      <div className="flex items-center gap-2.5">
        <span
          className={`h-2 w-2 shrink-0 rounded-full ${entry.listening ? 'bg-waiting' : 'bg-muted/40'}`}
          title={entry.listening ? t('ports.listening') : t('ports.notListening')}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-xs font-semibold tabular-nums text-primary">
              {entry.port}
            </span>
            {entry.label && (
              <span className="truncate text-xs text-primary">{entry.label}</span>
            )}
            {!entry.label && entry.processName && (
              <span className="truncate text-xs text-secondary">{entry.processName}</span>
            )}
            {entry.autoForwarded && (
              <span className="rounded-md border border-accent/35 bg-accent/10 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                {t('ports.autoBadge')}
              </span>
            )}
            {showVisibilityControl && entry.visibility === 'public' && (
              <span className="rounded-md border border-waiting/35 bg-waiting/10 px-1.5 py-0.5 text-[10px] font-medium text-waiting">
                {t('ports.publicBadge')}
              </span>
            )}
            {entry.protocol === 'https' && (
              <span className="rounded border border-border px-1 py-0 text-[10px] uppercase text-muted">
                https
              </span>
            )}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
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
                className="max-w-[120px] truncate rounded bg-surface px-1.5 py-0.5 text-[10px] text-secondary hover:bg-hover hover:text-primary disabled:cursor-default"
                title={entry.sessionName}
              >
                {entry.sessionName}
              </button>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1 md:gap-0.5">
          {canEmbedPreview && (
            <button
              type="button"
              disabled={busy}
              onClick={handleOpenPreview}
              title={t('ports.previewInTab')}
              aria-label={t('ports.previewInTab')}
              data-testid={`port-preview-${entry.port}`}
              className="flex size-10 items-center justify-center rounded-md text-secondary hover:bg-hover hover:text-primary disabled:opacity-40 md:size-6 md:rounded"
            >
              <Monitor01Icon className="h-4 w-4 md:h-3.5 md:w-3.5" />
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleOpenExternal()}
            title={t('ports.openInBrowser')}
            aria-label={t('ports.openInBrowser')}
            data-testid={`port-open-${entry.port}`}
            className="flex size-10 items-center justify-center rounded-md text-secondary hover:bg-hover hover:text-primary disabled:opacity-40 md:size-6 md:rounded"
          >
            <LinkExternal01Icon className="h-4 w-4 md:h-3.5 md:w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            title={copied ? t('header.copied') : t('ports.copyUrl')}
            aria-label={t('ports.copyUrl')}
            data-testid={`port-copy-${entry.port}`}
            className="flex size-10 items-center justify-center rounded-md text-secondary hover:bg-hover hover:text-primary md:size-6 md:rounded"
          >
            {copied ? <CheckIcon className="h-4 w-4 text-waiting md:h-3.5 md:w-3.5" /> : <Copy01Icon className="h-4 w-4 md:h-3.5 md:w-3.5" />}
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
                className="flex size-10 items-center justify-center rounded-md text-secondary hover:bg-hover hover:text-primary md:size-6 md:rounded"
              >
                <Edit01Icon className="h-4 w-4 md:h-3.5 md:w-3.5" />
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDelete()}
                title={t('ports.remove')}
                aria-label={t('ports.remove')}
                data-testid={`port-remove-${entry.port}`}
                className="flex size-10 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-danger disabled:opacity-40 md:size-6 md:rounded"
              >
                <Trash01Icon className="h-4 w-4 md:h-3.5 md:w-3.5" />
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
              className="flex size-10 items-center justify-center rounded-md text-secondary hover:bg-hover hover:text-accent disabled:opacity-40 md:size-6 md:rounded"
            >
              <PlusIcon className="h-4 w-4 md:h-3.5 md:w-3.5" />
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

export function PortsPanelContent({ canEmbedPreview, onSelectSession, onAfterOpen }: PortsContentProps) {
  const { t } = useAppTranslation()
  const ports = usePortForwardStore((state) => state.ports)
  const config = usePortForwardStore((state) => state.config)
  const hasLoaded = usePortForwardStore((state) => state.hasLoaded)
  const loading = usePortForwardStore((state) => state.loading)
  const error = usePortForwardStore((state) => state.error)
  const setSnapshot = usePortForwardStore((state) => state.setSnapshot)
  const setLoading = usePortForwardStore((state) => state.setLoading)
  const setError = usePortForwardStore((state) => state.setError)

  const [portInput, setPortInput] = useState('')
  const [labelInput, setLabelInput] = useState('')
  const [validationError, setValidationError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  const loadPorts = async (refresh = false) => {
    if (refresh) setRefreshing(true)
    else setLoading(true)
    try {
      const data = await fetchPorts(refresh)
      setSnapshot(data.ports, data.config)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ports.loadFailed'))
    } finally {
      setRefreshing(false)
    }
  }

  useEffect(() => {
    if (!hasLoaded && !loading) {
      void loadPorts(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasLoaded])

  const handleAdd = async (event: FormEvent) => {
    event.preventDefault()
    const trimmed = portInput.trim()
    const numeric = Number(trimmed)
    if (!/^\d{1,5}$/.test(trimmed) || !isValidPort(numeric)) {
      setValidationError(t('ports.invalidPort'))
      return
    }
    if (numeric === config.selfPort) {
      setValidationError(t('ports.cannotForwardSelf'))
      return
    }
    setValidationError(null)
    setSubmitting(true)
    try {
      const result = await savePortRule({
        port: numeric,
        label: labelInput.trim(),
        protocol: 'http',
        rewriteHost: true,
      })
      setSnapshot(result.ports)
      setPortInput('')
      setLabelInput('')
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : t('ports.saveFailed'))
    } finally {
      setSubmitting(false)
    }
  }

  const forwarded = ports.filter((entry) => entry.forwarded)
  const detected = ports.filter((entry) => !entry.forwarded && entry.listening)

  return (
    <div className="flex h-full flex-col bg-sidebar text-primary" data-testid="ports-panel">
      <form
        onSubmit={(e) => void handleAdd(e)}
        className="shrink-0 space-y-1.5 border-b border-border p-2.5"
      >
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            inputMode="numeric"
            value={portInput}
            onChange={(e) => {
              setPortInput(e.target.value)
              if (validationError) setValidationError(null)
            }}
            placeholder={t('ports.portPlaceholder')}
            aria-label={t('ports.portPlaceholder')}
            data-testid="ports-add-input"
            className="h-10 w-24 shrink-0 rounded-md border border-border bg-base px-2.5 py-1 font-mono text-sm text-primary placeholder:text-muted focus:border-accent focus:outline-none md:h-auto md:w-20 md:rounded md:px-2 md:text-xs"
          />
          <input
            type="text"
            value={labelInput}
            maxLength={PORT_LABEL_MAX_LENGTH}
            onChange={(e) => setLabelInput(e.target.value)}
            placeholder={t('ports.labelPlaceholder')}
            aria-label={t('ports.labelPlaceholder')}
            className="h-10 min-w-0 flex-1 rounded-md border border-border bg-base px-2.5 py-1 text-sm text-primary placeholder:text-muted focus:border-accent focus:outline-none md:h-auto md:rounded md:px-2 md:text-xs"
          />
          <button
            type="submit"
            disabled={submitting || !portInput.trim()}
            data-testid="ports-add-submit"
            className="flex h-10 min-w-[40px] shrink-0 items-center justify-center rounded-md bg-accent px-3 text-sm font-medium text-accent-foreground hover:bg-accent/90 disabled:opacity-40 md:h-[26px] md:min-w-0 md:rounded md:px-2 md:text-xs"
            title={t('ports.forward')}
            aria-label={t('ports.forward')}
          >
            <PlusIcon className="h-4 w-4 md:h-3.5 md:w-3.5" />
          </button>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadPorts(true)}
            data-testid="ports-refresh"
            title={t('ports.refresh')}
            aria-label={t('ports.refresh')}
            className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border text-secondary hover:bg-hover hover:text-primary disabled:opacity-40 md:size-[26px] md:rounded"
          >
            <RefreshCw01Icon className={`h-4 w-4 md:h-3.5 md:w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
        {validationError && (
          <p className="text-[11px] text-danger" role="alert">
            {validationError}
          </p>
        )}
      </form>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {loading && !hasLoaded && (
          <div className="space-y-2 p-3" data-testid="ports-loading">
            <div className="h-9 animate-pulse rounded bg-surface" />
            <div className="h-9 animate-pulse rounded bg-surface" />
            <div className="h-9 animate-pulse rounded bg-surface" />
          </div>
        )}

        {error && (
          <div className="flex items-center justify-between gap-2 border-b border-border bg-surface/60 px-3 py-2 text-xs text-danger">
            <span className="truncate">{error}</span>
            <button
              type="button"
              onClick={() => void loadPorts(true)}
              className="shrink-0 rounded border border-border px-2 py-0.5 text-[11px] text-primary hover:bg-hover"
            >
              {t('common.retry')}
            </button>
          </div>
        )}

        {forwarded.length > 0 && (
          <section>
            <div className="flex items-center justify-between border-b border-border/60 bg-surface/40 px-2.5 py-1 text-[11px] font-medium text-secondary">
              <span>{t('ports.forwardedSection')}</span>
              <span className="font-mono tabular-nums text-muted">{forwarded.length}</span>
            </div>
            {forwarded.map((entry) => (
              <PortRow
                key={entry.port}
                entry={entry}
                canEmbedPreview={canEmbedPreview}
                onSelectSession={onSelectSession}
                onAfterOpen={onAfterOpen}
              />
            ))}
          </section>
        )}

        {detected.length > 0 && (
          <section>
            <div className="flex items-center justify-between border-b border-border/60 bg-surface/40 px-2.5 py-1 text-[11px] font-medium text-secondary">
              <span>{t('ports.detectedSection')}</span>
              <span className="font-mono tabular-nums text-muted">{detected.length}</span>
            </div>
            {detected.map((entry) => (
              <PortRow
                key={entry.port}
                entry={entry}
                canEmbedPreview={canEmbedPreview}
                onSelectSession={onSelectSession}
                onAfterOpen={onAfterOpen}
              />
            ))}
          </section>
        )}

        {hasLoaded && !error && forwarded.length === 0 && detected.length === 0 && (
          <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center">
            <Globe01Icon className="h-6 w-6 text-muted" />
            <p className="text-xs font-medium text-secondary">{t('ports.emptyTitle')}</p>
            <button
              type="button"
              onClick={() => void loadPorts(true)}
              className="rounded border border-border px-2.5 py-1 text-xs text-secondary hover:bg-hover hover:text-primary"
            >
              {t('ports.scanNow')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

export function PortsPanel(_props: IDockviewPanelProps) {
  const { onSelectSession } = useWorkspaceActions()
  return <PortsPanelContent canEmbedPreview onSelectSession={onSelectSession} />
}

export function PortsTab({ api, containerApi }: IDockviewPanelHeaderProps) {
  const { t } = useAppTranslation()
  const activeCount = usePortForwardStore(
    (state) => state.ports.filter((entry) => entry.forwarded || entry.listening).length
  )
  return (
    <div className="ab-tab flex h-full items-center gap-1.5 pl-2.5 pr-1" data-testid="ports-tab">
      <Globe01Icon className="h-[13px] w-[13px] shrink-0 text-muted" aria-hidden="true" />
      <span className="truncate font-medium">{t('ports.title')}</span>
      {activeCount > 0 && (
        <span className="rounded bg-surface px-1 py-0 font-mono text-[10px] tabular-nums text-secondary">
          {activeCount}
        </span>
      )}
      <button
        type="button"
        data-testid="ports-tab-close"
        aria-label={t('ports.closePanel')}
        title={t('ports.closePanel')}
        onClick={(event) => {
          event.stopPropagation()
          if (containerApi.getPanel(api.id)) api.close()
        }}
        className="ab-tab-close flex h-[22px] w-[22px] items-center justify-center rounded"
      >
        <XCloseIcon width={16} height={16} />
      </button>
    </div>
  )
}

/** Centered modal dialog for mobile/classic layouts without Dockview. */
export function PortsModal({
  isOpen,
  onClose,
}: {
  isOpen: boolean
  onClose: () => void
}) {
  const { t } = useAppTranslation()
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!isOpen) return
    const previousFocus = document.activeElement as HTMLElement | null
    closeButtonRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      previousFocus?.focus()
    }
  }, [isOpen, onClose])

  if (!isOpen) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('ports.title')}
      data-testid="ports-modal"
      onClick={onClose}
    >
      <div
        className="flex h-[75vh] max-h-[600px] w-full max-w-md flex-col overflow-hidden rounded-lg border border-border bg-sidebar shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-border px-3 py-2.5">
          <div className="flex items-center gap-2">
            <Globe01Icon className="h-4 w-4 text-accent" />
            <h2 className="text-sm font-semibold text-primary">{t('ports.title')}</h2>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="flex h-7 w-7 items-center justify-center rounded text-muted hover:bg-hover hover:text-primary"
          >
            <XCloseIcon className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1">
          <PortsPanelContent canEmbedPreview={false} onAfterOpen={onClose} />
        </div>
      </div>
    </div>
  )
}
