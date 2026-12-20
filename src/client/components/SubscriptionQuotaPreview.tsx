/**
 * SubscriptionQuotaPreview - Single-row compact preview of Claude, Codex, and Agy
 * subscription quotas inside the New Session modal.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  QuotaProviderId,
  SubscriptionQuotaProvider,
  SubscriptionQuotasResponse,
  SubscriptionQuotaWindow,
} from '@shared/types'
import AgentIcon from './AgentIcon'
import { useAppTranslation } from '../i18n/useAppTranslation'

interface SubscriptionQuotaPreviewProps {
  isOpen: boolean
  systemUser?: string | null
  activeProvider?: QuotaProviderId | null
  onSelectProvider?: (provider: QuotaProviderId) => void
  /** Optional preloaded data for tests or SSR. */
  initialData?: SubscriptionQuotasResponse | null
}

const PROVIDERS: Array<{ id: QuotaProviderId; label: string }> = [
  { id: 'claude', label: 'Claude' },
  { id: 'codex', label: 'Codex' },
  { id: 'agy', label: 'Agy' },
]

export const CLIENT_QUOTA_CACHE_TTL_MS = 10 * 60_000

interface ClientQuotaCacheEntry {
  data: SubscriptionQuotasResponse
  fetchedAtMs: number
}

const clientQuotaCache = new Map<string, ClientQuotaCacheEntry>()

export function clearClientQuotaCache(): void {
  clientQuotaCache.clear()
}

function getCacheKey(systemUser?: string | null): string {
  return systemUser?.trim() || '__default__'
}

export function formatResetCountdown(resetsAt: string | null | undefined, nowMs = Date.now()): string | null {
  if (!resetsAt) return null
  const targetMs = Date.parse(resetsAt)
  if (Number.isNaN(targetMs)) return null
  const diffSec = Math.max(0, Math.round((targetMs - nowMs) / 1000))
  if (diffSec < 60) return '<1m'
  const totalMin = Math.round(diffSec / 60)
  if (totalMin < 60) return `${totalMin}m`
  const hours = Math.floor(totalMin / 60)
  const mins = totalMin % 60
  if (hours < 24) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`
  const days = Math.floor(hours / 24)
  const remHours = hours % 24
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`
}

function getBarColorClass(remainingPercent: number | null): string {
  if (remainingPercent === null) return 'bg-muted/40'
  if (remainingPercent <= 10) return 'bg-danger'
  if (remainingPercent <= 25) return 'bg-warning'
  return 'bg-approval'
}

function getPercentTextClass(remainingPercent: number | null): string {
  if (remainingPercent === null) return 'text-muted'
  if (remainingPercent <= 10) return 'text-danger'
  if (remainingPercent <= 25) return 'text-warning'
  return 'text-primary'
}

function pickSummaryWindow(windows: SubscriptionQuotaWindow[]): SubscriptionQuotaWindow | null {
  let best: SubscriptionQuotaWindow | null = null
  for (const win of windows) {
    if (win.remainingPercent === null) continue
    if (!best || (best.remainingPercent !== null && win.remainingPercent < best.remainingPercent)) {
      best = win
    }
  }
  return best ?? windows[0] ?? null
}

function buildTooltip(
  label: string,
  info: SubscriptionQuotaProvider | undefined,
  statusFallback: string
): string {
  if (!info) return `${label}: ${statusFallback}`
  const header = info.plan ? `${label} (${info.plan})` : label
  if (info.windows.length === 0) {
    return `${header}: ${statusFallback}`
  }
  const details = info.windows.map((win) => {
    const pct = win.remainingPercent !== null ? `${Math.round(win.remainingPercent)}%` : '—'
    const reset = formatResetCountdown(win.resetsAt)
    return reset ? `${win.label} ${pct} (↻ ${reset})` : `${win.label} ${pct}`
  })
  if (info.note) details.push(info.note)
  return `${header} — ${details.join(' · ')}`
}

export default function SubscriptionQuotaPreview({
  isOpen,
  systemUser,
  activeProvider,
  onSelectProvider,
  initialData = null,
}: SubscriptionQuotaPreviewProps) {
  const { t } = useAppTranslation()
  const cacheKey = getCacheKey(systemUser)
  const cachedEntry = clientQuotaCache.get(cacheKey)
  const [data, setData] = useState<SubscriptionQuotasResponse | null>(
    initialData ?? cachedEntry?.data ?? null
  )
  const [loading, setLoading] = useState(false)
  const [fetchError, setFetchError] = useState(false)
  const abortRef = useRef<AbortController | null>(null)

  const loadQuotas = useCallback(
    async (forceRefresh: boolean) => {
      if (typeof fetch !== 'function') return
      const key = getCacheKey(systemUser)
      if (!forceRefresh) {
        const existing = clientQuotaCache.get(key)
        if (existing && Date.now() - existing.fetchedAtMs < CLIENT_QUOTA_CACHE_TTL_MS) {
          setData(existing.data)
          setFetchError(false)
          return
        }
      }

      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller

      setLoading(true)
      setFetchError(false)

      const params = new URLSearchParams()
      if (systemUser) params.set('systemUser', systemUser)
      if (forceRefresh) params.set('refresh', '1')
      const query = params.toString()
      const url = query ? `/api/subscription-quotas?${query}` : '/api/subscription-quotas'

      try {
        const res = await fetch(url, { signal: controller.signal })
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`)
        }
        const json = (await res.json()) as SubscriptionQuotasResponse
        if (abortRef.current !== controller) return
        clientQuotaCache.set(key, { data: json, fetchedAtMs: Date.now() })
        setData(json)
      } catch (err) {
        if (abortRef.current !== controller) return
        const e = err as { name?: string }
        if (e?.name === 'AbortError') return
        setFetchError(true)
      } finally {
        if (abortRef.current === controller) {
          setLoading(false)
        }
      }
    },
    [systemUser]
  )

  useEffect(() => {
    if (!isOpen) {
      abortRef.current?.abort()
      return
    }
    if (initialData) {
      setData(initialData)
      return
    }
    void loadQuotas(false)
    return () => {
      abortRef.current?.abort()
    }
  }, [isOpen, initialData, loadQuotas])

  const getStatusText = (provider: SubscriptionQuotaProvider | undefined) => {
    if (!provider) {
      return loading
        ? '…'
        : fetchError
          ? '—'
          : '—'
    }
    if (provider.status === 'not_logged_in') {
      return t('newSession.quotaNotLoggedIn')
    }
    if (provider.status === 'rate_limited') {
      return t('newSession.quotaRateLimited')
    }
    if (provider.status === 'unavailable') {
      return provider.note || t('newSession.quotaUnavailable')
    }
    if (provider.status === 'error') {
      return provider.error || t('newSession.quotaUnavailable')
    }
    return t('newSession.quotaUnavailable')
  }

  return (
    <div
      className="flex items-center gap-1.5"
      data-testid="subscription-quota-preview"
      aria-label={t('newSession.subscriptionQuota')}
    >
      <div className="grid min-w-0 flex-1 grid-cols-3 gap-1.5">
        {PROVIDERS.map(({ id, label }) => {
          const info = data?.providers?.[id]
          const isSelected = activeProvider === id
          const summary = info && info.windows.length > 0 ? pickSummaryWindow(info.windows) : null
          const remaining = summary?.remainingPercent ?? null
          const statusFallback = getStatusText(info)
          const tooltip = buildTooltip(label, info, statusFallback)

          return (
            <div
              key={id}
              data-testid={`quota-card-${id}`}
              title={tooltip}
              onClick={() => onSelectProvider?.(id)}
              className={`relative overflow-hidden border px-2 py-1 transition-colors ${
                onSelectProvider ? 'cursor-pointer' : ''
              } ${
                isSelected
                  ? 'border-accent/70 bg-surface'
                  : 'border-border/70 bg-base/50 hover:border-border'
              }`}
            >
              <div className="flex items-center justify-between gap-1 text-[11px] leading-tight">
                <div className="flex min-w-0 items-center gap-1">
                  <AgentIcon agentType={id} className="h-3 w-3 shrink-0 text-secondary" />
                  <span className="truncate font-medium text-primary">{label}</span>
                </div>
                <span
                  className={`shrink-0 font-mono text-[10px] ${
                    remaining !== null ? getPercentTextClass(remaining) : 'text-muted'
                  }`}
                >
                  {remaining !== null ? `${Math.round(remaining)}%` : statusFallback}
                </span>
              </div>
              <div className="absolute inset-x-0 bottom-0 h-0.5 bg-surface">
                <div
                  className={`h-full transition-all ${getBarColorClass(remaining)}`}
                  style={{ width: `${remaining !== null ? Math.max(0, Math.min(100, remaining)) : 0}%` }}
                />
              </div>
            </div>
          )
        })}
      </div>

      <button
        type="button"
        tabIndex={-1}
        disabled={loading}
        onClick={() => void loadQuotas(true)}
        title={t('newSession.quotaRefresh')}
        aria-label={t('newSession.quotaRefresh')}
        className="shrink-0 border border-border/70 bg-base/50 px-1.5 py-1 text-[11px] leading-tight text-secondary transition-colors hover:border-border hover:text-primary disabled:opacity-50"
        data-testid="quota-refresh-button"
      >
        {loading ? '…' : '↻'}
      </button>
    </div>
  )
}
