/**
 * PortsPanel.tsx - Forwarded and auto-detected local ports, as the sidebar's
 * ports panel on desktop and as a dialog on phones.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Globe01Icon, PlusIcon, RefreshCw01Icon, XCloseIcon } from '@untitledui-icons/react/line'
import { PORT_LABEL_MAX_LENGTH, isValidPort, type PortEntry } from '@shared/portForward'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { fetchPorts, savePortRule } from '../lib/portForwardApi'
import { usePortForwardStore } from '../stores/portForwardStore'
import { PanelHeader, PanelIconButton } from './PanelHeader'
import PortRow from './PortRow'

interface PortsContentProps {
  canEmbedPreview: boolean
  /** Starts with the sidebar's title row, which then holds the refresh button. */
  withHeader?: boolean
  onSelectSession?: (sessionId: string) => void
  onAfterOpen?: () => void
}

export function PortsPanelContent({ canEmbedPreview, withHeader = false, onSelectSession, onAfterOpen }: PortsContentProps) {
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
  const section = (title: string, entries: PortEntry[]) =>
    entries.length > 0 && (
      <section>
        <div className="flex h-7 items-center justify-between border-b border-border bg-surface px-3 text-xs font-medium text-secondary md:h-[28px] md:text-[12px] md:px-[16px]">
          <span>{title}</span>
          <span className="font-mono text-[11px] tabular-nums text-muted">{entries.length}</span>
        </div>
        {entries.map((entry) => (
          <PortRow
            key={entry.port}
            entry={entry}
            canEmbedPreview={canEmbedPreview}
            onSelectSession={onSelectSession}
            onAfterOpen={onAfterOpen}
          />
        ))}
      </section>
    )

  return (
    <div className="flex h-full flex-col bg-sidebar text-primary" data-testid="ports-panel">
      {withHeader && (
        <PanelHeader title={t('ports.title')}>
          <PanelIconButton
            icon={RefreshCw01Icon}
            label={t('ports.refresh')}
            onClick={() => void loadPorts(true)}
            disabled={refreshing}
            spinning={refreshing}
            testId="ports-refresh"
          />
        </PanelHeader>
      )}
      <form
        onSubmit={(e) => void handleAdd(e)}
        className="shrink-0 space-y-1.5 border-b border-border p-2.5 md:px-[12px]"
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
            className="h-10 w-24 shrink-0 rounded-md border border-border bg-base px-2.5 py-1 font-mono text-sm text-primary placeholder:text-muted focus:border-secondary focus:outline-none md:h-[28px] md:w-[72px] md:rounded-[4px] md:px-[8px] md:text-[12px]"
          />
          <input
            type="text"
            value={labelInput}
            maxLength={PORT_LABEL_MAX_LENGTH}
            onChange={(e) => setLabelInput(e.target.value)}
            placeholder={t('ports.labelPlaceholder')}
            aria-label={t('ports.labelPlaceholder')}
            className="h-10 min-w-0 flex-1 rounded-md border border-border bg-base px-2.5 py-1 text-sm text-primary placeholder:text-muted focus:border-secondary focus:outline-none md:h-[28px] md:rounded-[4px] md:px-[8px] md:text-[12px]"
          />
          <button
            type="submit"
            disabled={submitting || !portInput.trim()}
            data-testid="ports-add-submit"
            className="flex h-10 min-w-[40px] shrink-0 items-center justify-center rounded-md bg-accent px-3 text-sm font-medium text-accent-foreground hover:bg-accent/90 disabled:opacity-40 md:size-[28px] md:min-w-0 md:rounded-[4px] md:px-0"
            title={t('ports.forward')}
            aria-label={t('ports.forward')}
          >
            <PlusIcon className="h-4 w-4 md:h-[14px] md:w-[14px]" />
          </button>
          {!withHeader && (
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void loadPorts(true)}
              data-testid="ports-refresh"
              title={t('ports.refresh')}
              aria-label={t('ports.refresh')}
              className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border text-secondary hover:bg-hover hover:text-primary disabled:opacity-40"
            >
              <RefreshCw01Icon className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
          )}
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

        {section(t('ports.forwardedSection'), forwarded)}
        {section(t('ports.detectedSection'), detected)}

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

/** Centered modal dialog for phones. */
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
