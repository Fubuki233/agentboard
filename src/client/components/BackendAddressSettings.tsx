import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  clearManualBackendSelection,
  fastestBackend,
  getBackendAddresses,
  isBackendManuallySelected,
  isCurrentBackend,
  navigateToBackend,
  probeBackendAddresses,
  type BackendProbeResult,
} from '../lib/backendAddresses'
import { useAppTranslation } from '../i18n/useAppTranslation'

interface BackendAddressSettingsProps {
  enabled?: boolean
}

export default function BackendAddressSettings({
  enabled = true,
}: BackendAddressSettingsProps) {
  const { t } = useAppTranslation()
  const requestIdRef = useRef(0)
  const [addresses, setAddresses] = useState<string[]>([])
  const [results, setResults] = useState<BackendProbeResult[]>([])
  const [testing, setTesting] = useState(false)
  const [manual, setManual] = useState(isBackendManuallySelected)

  const refresh = useCallback(async () => {
    const requestId = ++requestIdRef.current
    setTesting(true)
    const nextAddresses = await getBackendAddresses()
    if (requestId !== requestIdRef.current) return
    setAddresses(nextAddresses)
    setResults([])
    const nextResults = await probeBackendAddresses(nextAddresses)
    if (requestId !== requestIdRef.current) return
    setResults(nextResults)
    setTesting(false)
  }, [])

  useEffect(() => {
    if (!enabled) return
    void refresh()
    return () => {
      requestIdRef.current += 1
    }
  }, [enabled, refresh])

  const fastest = useMemo(
    () => testing ? null : fastestBackend(results),
    [results, testing]
  )
  const rows = Array.from({ length: 2 }, (_, index) => {
    const address = addresses[index]
    const result = address
      ? results.find((candidate) => candidate.address === address)
      : undefined
    return { address, result, index }
  })

  return (
    <section aria-labelledby="backend-addresses-title">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 id="backend-addresses-title" className="text-xs text-secondary">
            {t('backend.title')}
          </h3>
        </div>
        <button
          type="button"
          className="btn shrink-0 px-2.5 py-1 text-[10px]"
          onClick={() => void refresh()}
          disabled={testing}
        >
          {testing ? t('backend.testing') : t('backend.retest')}
        </button>
      </div>

      {manual && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-muted">
          <span>{t('backend.manual')}</span>
          <button
            type="button"
            className="btn px-2.5 py-1 text-[10px]"
            onClick={() => {
              clearManualBackendSelection()
              setManual(false)
            }}
          >
            {t('backend.useAutomatic')}
          </button>
        </div>
      )}

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {rows.map(({ address, result, index }) => {
          const current = Boolean(address && isCurrentBackend(address))
          const isFastest = Boolean(address && fastest?.address === address)
          const reachable = result?.reachable === true
          const disabled = !address || current || !reachable
          return (
            <button
              key={index}
              type="button"
              className={`min-h-[66px] border px-3 py-2.5 text-left transition-colors ${
                current
                  ? 'border-accent/60 bg-accent/10'
                  : reachable
                    ? 'border-border bg-base hover:border-accent/50'
                    : 'cursor-default border-border-subtle bg-base/50'
              }`}
              onClick={() => address && navigateToBackend(address)}
              disabled={disabled}
              aria-label={t('backend.switchTo', { number: index + 1 })}
            >
              <span className="flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-primary">
                  {t('backend.address', { number: index + 1 })}
                </span>
                <span className={`font-mono text-xs ${reachable ? 'text-primary' : 'text-muted'}`}>
                  {!address
                    ? t('backend.notConfigured')
                    : testing
                      ? t('backend.testing')
                      : result?.latencyMs !== null && result?.latencyMs !== undefined
                        ? t('backend.latency', { latency: result.latencyMs })
                        : t('backend.unavailable')}
                </span>
              </span>
              <span className="mt-2 flex min-h-4 items-center gap-2 text-[10px] uppercase tracking-[0.08em]">
                {current && <span className="text-accent">{t('backend.current')}</span>}
                {isFastest && <span className="text-working">{t('backend.fastest')}</span>}
                {!current && reachable && <span className="text-muted">{t('backend.select')}</span>}
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}
