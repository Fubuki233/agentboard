/**
 * PortsPanel.tsx - The sidebar's ports panel: forwarded and auto-detected local ports.
 */
import { useEffect, useState, type FormEvent } from 'react'
import { Globe01Icon, PlusIcon, RefreshCw01Icon } from '@untitledui-icons/react/line'
import { PORT_LABEL_MAX_LENGTH, isValidPort, type PortEntry } from '@shared/portForward'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { useIsMobileLayout } from '../hooks/useMobileLayout'
import { fetchPorts, savePortRule } from '../lib/portForwardApi'
import { usePortForwardStore } from '../stores/portForwardStore'
import { PanelHeader, PanelIconButton } from './PanelHeader'
import PhonePortRow from './phone/PhonePortRow'
import PortRow from './PortRow'

interface PortsContentProps {
  canEmbedPreview: boolean
  onSelectSession?: (sessionId: string) => void
}

export function PortsPanelContent({ canEmbedPreview, onSelectSession }: PortsContentProps) {
  const { t } = useAppTranslation()
  const isPhone = useIsMobileLayout()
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
        <div className="flex h-[32px] items-center justify-between bg-surface px-[16px] text-[13px] font-medium text-secondary md:h-[28px] md:border-b md:border-border md:text-[12px]">
          <span>{title}</span>
          <span className="font-mono text-[12px] tabular-nums text-muted md:text-[11px]">{entries.length}</span>
        </div>
        {entries.map((entry) =>
          isPhone ? (
            <PhonePortRow key={entry.port} entry={entry} onSelectSession={onSelectSession} />
          ) : (
            <PortRow key={entry.port} entry={entry} canEmbedPreview={canEmbedPreview} onSelectSession={onSelectSession} />
          )
        )}
      </section>
    )

  return (
    <div className="flex h-full flex-col bg-sidebar text-primary" data-testid="ports-panel">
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
      <form
        onSubmit={(e) => void handleAdd(e)}
        className="shrink-0 space-y-1.5 px-[12px] py-[10px] md:border-b md:border-border md:py-2.5"
      >
        <div className="flex items-center gap-[8px] md:gap-1.5">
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
            className="h-[44px] w-[72px] shrink-0 rounded-[6px] border border-border bg-base px-[12px] font-mono text-[14px] text-primary placeholder:text-muted focus:border-secondary focus:outline-none md:h-[28px] md:rounded-[4px] md:px-[8px] md:text-[12px]"
          />
          <input
            type="text"
            value={labelInput}
            maxLength={PORT_LABEL_MAX_LENGTH}
            onChange={(e) => setLabelInput(e.target.value)}
            placeholder={t('ports.labelPlaceholder')}
            aria-label={t('ports.labelPlaceholder')}
            className="h-[44px] min-w-0 flex-1 rounded-[6px] border border-border bg-base px-[12px] text-[14px] text-primary placeholder:text-muted focus:border-secondary focus:outline-none md:h-[28px] md:rounded-[4px] md:px-[8px] md:text-[12px]"
          />
          <button
            type="submit"
            disabled={submitting || !portInput.trim()}
            data-testid="ports-add-submit"
            className="flex size-[44px] shrink-0 items-center justify-center rounded-[6px] bg-accent text-accent-foreground hover:bg-accent/90 disabled:opacity-40 md:size-[28px] md:rounded-[4px]"
            title={t('ports.forward')}
            aria-label={t('ports.forward')}
          >
            <PlusIcon className="size-[20px] md:size-[14px]" />
          </button>
        </div>
        {validationError && (
          <p className="text-[13px] text-danger md:text-[11px]" role="alert">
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
