/**
 * SeatUsagePanel.tsx - Sidebar panel displaying ACP token usage and
 * subscription quota percentage attribution grouped by subscription account
 * and broken down by workspace seat.
 */
import { useCallback, useEffect, useState } from 'react'
import { ChevronDownIcon, ChevronRightIcon, RefreshCw01Icon } from '@untitledui-icons/react/line'
import type {
  AccountUsageGroup,
  AccountWindowUsage,
  SeatAccountUsageRow,
  SeatQuotaAttributionMethod,
  SeatUsageSummaryResponse,
  UsageRangePreset,
} from '@shared/acp'
import type { AgentType } from '@shared/types'
import { fetchSeatUsageSummary, triggerSeatUsageSample } from '../../lib/seatUsageApi'
import AgentIcon from '../AgentIcon'

export interface SeatUsagePanelProps {
  systemUser: string
  /** Incrementing token from parent header refresh button to trigger a manual sample. */
  sampleTrigger?: number
  onSamplingChange?: (sampling: boolean) => void
}

const RANGE_OPTIONS: Array<{ id: UsageRangePreset; label: string }> = [
  { id: 'cycle', label: '当前周期' },
  { id: 'today', label: '今日' },
  { id: '7d', label: '近 7 天' },
  { id: '30d', label: '近 30 天' },
  { id: 'all', label: '全部' },
]

// Distinct high-contrast segment colors derived from semantic theme tokens
// plus complementary categorical shades for multi-seat stacked bars.
const SEAT_SEGMENT_COLORS = [
  'bg-accent',
  'bg-[color:var(--waiting)]',
  'bg-[color:var(--warn)]',
  'bg-sky-500',
  'bg-violet-500',
  'bg-rose-500',
  'bg-teal-500',
]

function isKnownAgentType(provider: string): provider is AgentType {
  return provider === 'claude' || provider === 'codex' || provider === 'agy' || provider === 'dsh'
}

function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`
  if (count >= 10_000) return `${(count / 1_000).toFixed(1)}K`
  if (count >= 1_000) return `${(count / 1_000).toFixed(2)}K`
  return String(count)
}

function formatPercent(value: number): string {
  const rounded = Math.round(value * 10) / 10
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`
}

function formatCost(amount: number | null, currency: string | null): string | null {
  if (amount === null || !Number.isFinite(amount) || amount <= 0) return null
  const prefix = !currency || currency === 'USD' ? '$' : `${currency} `
  return `${prefix}${amount < 0.01 ? amount.toFixed(4) : amount.toFixed(2)}`
}

function formatResetTime(resetsAt: string | null): string | null {
  if (!resetsAt) return null
  const ts = Date.parse(resetsAt)
  if (Number.isNaN(ts)) return null
  const diffMs = ts - Date.now()
  if (diffMs <= 0) return '即将重置'
  const totalMinutes = Math.ceil(diffMs / 60_000)
  if (totalMinutes < 60) return `${totalMinutes} 分钟后重置`
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours < 24) {
    return minutes > 0 ? `${hours} 小时 ${minutes} 分后重置` : `${hours} 小时后重置`
  }
  const days = Math.floor(hours / 24)
  const remHours = hours % 24
  return remHours > 0 ? `${days} 天 ${remHours} 小时后重置` : `${days} 天后重置`
}

function formatShortTimestamp(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hours = String(date.getHours()).padStart(2, '0')
  const mins = String(date.getMinutes()).padStart(2, '0')
  return `${month}-${day} ${hours}:${mins}`
}

function methodLabel(method: SeatQuotaAttributionMethod): string {
  switch (method) {
    case 'direct':
      return '独占'
    case 'proportional':
      return '分摊'
    case 'external':
      return '外部'
  }
}

function buildSeatColorMap(account: AccountUsageGroup): Map<string, string> {
  const map = new Map<string, string>()
  let idx = 0
  for (const seat of account.seats) {
    if (seat.isExternal) {
      map.set(seat.slot, 'bg-muted/45')
    } else {
      map.set(seat.slot, SEAT_SEGMENT_COLORS[idx % SEAT_SEGMENT_COLORS.length]!)
      idx += 1
    }
  }
  for (const win of account.windows) {
    for (const seg of win.segments) {
      if (map.has(seg.slot)) continue
      if (seg.isExternal) {
        map.set(seg.slot, 'bg-muted/45')
      } else {
        map.set(seg.slot, SEAT_SEGMENT_COLORS[idx % SEAT_SEGMENT_COLORS.length]!)
        idx += 1
      }
    }
  }
  return map
}

function WindowStackedBar({
  windowData,
  colorMap,
}: {
  windowData: AccountWindowUsage
  colorMap: Map<string, string>
}) {
  const resetText = formatResetTime(windowData.resetsAt)
  const unattributedBaseline = Math.max(
    0,
    Math.round((windowData.currentUsedPercent - windowData.totalAttributedPercent) * 10) / 10
  )

  return (
    <div className="space-y-[6px]" data-testid={`quota-window-${windowData.windowId}`}>
      <div className="flex items-baseline justify-between gap-[8px] text-[12px] tabular-nums md:text-[11px]">
        <div className="flex items-baseline gap-[6px]">
          <span className="font-medium text-primary">{windowData.windowLabel} 额度</span>
          <span className="text-secondary">已用 {formatPercent(windowData.currentUsedPercent)}</span>
        </div>
        {resetText && <span className="shrink-0 text-muted">{resetText}</span>}
      </div>

      <div
        className="flex h-[8px] w-full overflow-hidden rounded-[4px] bg-hover"
        role="img"
        aria-label={`${windowData.windowLabel} 额度已用 ${formatPercent(windowData.currentUsedPercent)}`}
      >
        {windowData.segments.map((seg) => {
          const width = Math.max(0, Math.min(100, seg.percent))
          if (width <= 0) return null
          return (
            <div
              key={seg.slot}
              className={`h-full transition-all ${colorMap.get(seg.slot) ?? 'bg-accent'}`}
              style={{ width: `${width}%` }}
              title={`${seg.slotLabel} ${formatPercent(seg.percent)}`}
              data-testid={`quota-segment-${seg.slot}`}
            />
          )
        })}
        {unattributedBaseline > 0 && (
          <div
            className="h-full bg-border"
            style={{ width: `${Math.min(100, unattributedBaseline)}%` }}
            title={`既有基线 ${formatPercent(unattributedBaseline)}`}
          />
        )}
      </div>

      {(windowData.segments.length > 0 || unattributedBaseline > 0) && (
        <div className="flex flex-wrap items-center gap-x-[12px] gap-y-[4px] text-[11px] tabular-nums text-secondary">
          {windowData.segments.map((seg) => (
            <span key={seg.slot} className="inline-flex items-center gap-[5px]">
              <span className={`size-[7px] shrink-0 rounded-full ${colorMap.get(seg.slot) ?? 'bg-accent'}`} />
              <span className="truncate">{seg.slotLabel}</span>
              <span className="font-medium text-primary">{formatPercent(seg.percent)}</span>
            </span>
          ))}
          {unattributedBaseline > 0 && (
            <span className="inline-flex items-center gap-[5px] text-muted">
              <span className="size-[7px] shrink-0 rounded-full bg-border" />
              <span>基线已有</span>
              <span>{formatPercent(unattributedBaseline)}</span>
            </span>
          )}
        </div>
      )}
    </div>
  )
}

function SeatBreakdownRow({
  seat,
  activeWindowId,
  colorClass,
  expanded,
  onToggle,
}: {
  seat: SeatAccountUsageRow
  activeWindowId: string | null
  colorClass: string
  expanded: boolean
  onToggle: () => void
}) {
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon
  const activePercent = activeWindowId ? seat.windowPercents[activeWindowId] ?? 0 : null
  const costText = formatCost(seat.costAmount, seat.costCurrency)
  const cacheTokens = seat.cachedReadTokens + seat.cachedWriteTokens

  return (
    <div className="border-t border-border/60 first:border-t-0" data-testid={`seat-usage-row-${seat.slot}`}>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="flex w-full items-start gap-[8px] px-[12px] py-[8px] text-left transition-colors hover:bg-hover focus:outline-none focus-visible:ring-1 focus-visible:ring-border"
      >
        <Chevron width={12} height={12} className="mt-[3px] shrink-0 text-muted" />
        <span className={`mt-[5px] size-[7px] shrink-0 rounded-full ${colorClass}`} />
        <div className="min-w-0 flex-1 tabular-nums">
          <div className="flex items-baseline justify-between gap-[8px]">
            <span className="truncate text-[13px] font-medium text-primary md:text-[12px]">
              {seat.slotLabel}
            </span>
            <div className="flex shrink-0 items-baseline gap-[8px]">
              {activePercent !== null && (
                <span className="text-[13px] font-medium text-primary md:text-[12px]">
                  {formatPercent(activePercent)}
                </span>
              )}
              {costText && (
                <span className="text-[11px] text-secondary">{costText}</span>
              )}
            </div>
          </div>

          {!seat.isExternal ? (
            <div className="mt-[2px] flex flex-wrap items-center gap-x-[10px] gap-y-[2px] text-[11px] text-muted">
              <span>输入 {formatTokens(seat.inputTokens)}</span>
              <span>输出 {formatTokens(seat.outputTokens)}</span>
              {cacheTokens > 0 && <span>缓存 {formatTokens(cacheTokens)}</span>}
              <span>{seat.turns} 轮</span>
            </div>
          ) : (
            <div className="mt-[2px] text-[11px] text-muted">
              非 Agentboard 发起的额度消耗
            </div>
          )}
        </div>
      </button>

      {expanded && (
        <div
          className="bg-surface/60 px-[16px] pb-[10px] pt-[4px] text-[11px] tabular-nums"
          data-testid={`seat-usage-history-${seat.slot}`}
        >
          {seat.recentAttributions.length === 0 ? (
            <p className="py-[4px] text-muted">暂无额度变化归因记录</p>
          ) : (
            <ul className="space-y-[4px]">
              {seat.recentAttributions.map((item) => (
                <li
                  key={item.id}
                  className="flex items-center justify-between gap-[8px] py-[2px] text-secondary"
                >
                  <div className="flex min-w-0 items-center gap-[8px]">
                    <span className="shrink-0 text-muted">{formatShortTimestamp(item.createdAt)}</span>
                    <span className="truncate text-primary">{item.windowLabel}</span>
                    <span className="shrink-0 rounded-[4px] bg-hover px-[5px] py-[1px] text-[10px] text-secondary">
                      {methodLabel(item.method)}
                    </span>
                  </div>
                  <span className="shrink-0 font-medium text-primary">
                    +{formatPercent(item.deltaPercent)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

function AccountUsageSection({ account }: { account: AccountUsageGroup }) {
  const [selectedWindowId, setSelectedWindowId] = useState<string | null>(
    account.windows[0]?.windowId ?? null
  )
  const [expandedSlots, setExpandedSlots] = useState<Record<string, boolean>>({})

  useEffect(() => {
    if (account.windows.length === 0) {
      setSelectedWindowId(null)
    } else if (!account.windows.some((w) => w.windowId === selectedWindowId)) {
      setSelectedWindowId(account.windows[0]!.windowId)
    }
  }, [account.windows, selectedWindowId])

  const activeWindow =
    account.windows.find((w) => w.windowId === selectedWindowId) ?? account.windows[0] ?? null
  const colorMap = buildSeatColorMap(account)
  const costText = formatCost(account.totalCostAmount, account.costCurrency)

  const toggleSlot = (slot: string) => {
    setExpandedSlots((prev) => ({ ...prev, [slot]: !prev[slot] }))
  }

  return (
    <section
      className="border-b border-border"
      data-testid={`usage-account-${account.accountKey}`}
    >
      <div className="px-[14px] pb-[10px] pt-[12px]">
        <div className="flex items-center justify-between gap-[8px]">
          <div className="flex min-w-0 items-center gap-[8px]">
            {isKnownAgentType(account.provider) && (
              <AgentIcon agentType={account.provider} className="h-[15px] w-[15px] shrink-0" />
            )}
            <span className="truncate text-[13px] font-medium text-primary">
              {account.accountLabel}
            </span>
            {account.plan && (
              <span className="shrink-0 text-[11px] text-muted">{account.plan}</span>
            )}
          </div>
          <div className="flex shrink-0 items-baseline gap-[8px] text-[11px] tabular-nums text-muted">
            {account.totalTokens > 0 && <span>{formatTokens(account.totalTokens)}</span>}
            {costText && <span className="text-secondary">{costText}</span>}
          </div>
        </div>

        {account.windows.length > 1 && (
          <div className="mt-[8px] flex flex-wrap gap-[4px]">
            {account.windows.map((win) => {
              const active = win.windowId === activeWindow?.windowId
              return (
                <button
                  key={win.windowId}
                  type="button"
                  onClick={() => setSelectedWindowId(win.windowId)}
                  className={`rounded-[4px] px-[7px] py-[2px] text-[11px] transition-colors ${
                    active
                      ? 'bg-hover font-medium text-primary'
                      : 'text-muted hover:bg-hover/60 hover:text-secondary'
                  }`}
                >
                  {win.windowLabel}
                </button>
              )
            })}
          </div>
        )}

        {activeWindow && (
          <div className="mt-[10px]">
            <WindowStackedBar windowData={activeWindow} colorMap={colorMap} />
          </div>
        )}
      </div>

      {account.seats.length > 0 && (
        <div className="pb-[4px]">
          {account.seats.map((seat) => (
            <SeatBreakdownRow
              key={seat.slot}
              seat={seat}
              activeWindowId={activeWindow?.windowId ?? null}
              colorClass={colorMap.get(seat.slot) ?? 'bg-accent'}
              expanded={Boolean(expandedSlots[seat.slot])}
              onToggle={() => toggleSlot(seat.slot)}
            />
          ))}
        </div>
      )}
    </section>
  )
}

function LoadingSkeleton() {
  return (
    <div className="divide-y divide-border" data-testid="seat-usage-loading">
      {[0, 1].map((idx) => (
        <div key={idx} className="space-y-[10px] px-[14px] py-[12px]">
          <div className="flex items-center justify-between gap-[8px]">
            <div className="h-[14px] w-[140px] animate-pulse rounded-[4px] bg-hover" />
            <div className="h-[12px] w-[48px] animate-pulse rounded-[4px] bg-hover" />
          </div>
          <div className="h-[8px] w-full animate-pulse rounded-[4px] bg-hover" />
          <div className="space-y-[8px] pt-[4px]">
            <div className="h-[34px] w-full animate-pulse rounded-[4px] bg-hover/60" />
            <div className="h-[34px] w-full animate-pulse rounded-[4px] bg-hover/60" />
          </div>
        </div>
      ))}
    </div>
  )
}

export default function SeatUsagePanel({
  systemUser,
  sampleTrigger = 0,
  onSamplingChange,
}: SeatUsagePanelProps) {
  const [range, setRange] = useState<UsageRangePreset>('cycle')
  const [summary, setSummary] = useState<SeatUsageSummaryResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [sampling, setSampling] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const loadSummary = useCallback(
    async (targetRange: UsageRangePreset) => {
      setError(null)
      try {
        const data = await fetchSeatUsageSummary(systemUser, targetRange)
        setSummary(data)
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载席位用量失败')
      } finally {
        setLoading(false)
      }
    },
    [systemUser]
  )

  useEffect(() => {
    setLoading(true)
    void loadSummary(range)
  }, [loadSummary, range])

  const handleSampleNow = useCallback(async () => {
    setSampling(true)
    onSamplingChange?.(true)
    setError(null)
    try {
      const res = await triggerSeatUsageSample(systemUser, { force: true, range })
      setSummary(res.summary)
    } catch (err) {
      setError(err instanceof Error ? err.message : '采样订阅额度失败')
    } finally {
      setSampling(false)
      onSamplingChange?.(false)
      setLoading(false)
    }
  }, [onSamplingChange, range, systemUser])

  useEffect(() => {
    if (sampleTrigger > 0) {
      void handleSampleNow()
    }
  }, [sampleTrigger, handleSampleNow])

  const accounts = summary?.accounts ?? []

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="seat-usage-panel">
      <div
        className="flex shrink-0 items-center gap-[4px] border-b border-border px-[12px] py-[8px]"
        role="group"
        aria-label="统计范围"
      >
        {RANGE_OPTIONS.map((opt) => {
          const active = opt.id === range
          return (
            <button
              key={opt.id}
              type="button"
              aria-pressed={active}
              onClick={() => setRange(opt.id)}
              data-testid={`usage-range-${opt.id}`}
              className={`rounded-[4px] px-[7px] py-[3px] text-[11px] transition-colors ${
                active
                  ? 'bg-hover font-medium text-primary'
                  : 'text-muted hover:bg-hover/60 hover:text-secondary'
              }`}
            >
              {opt.label}
            </button>
          )
        })}
      </div>

      {error && (
        <div
          className="flex items-center justify-between gap-[8px] border-b border-border bg-danger/10 px-[12px] py-[8px] text-[12px] text-danger"
          role="alert"
        >
          <span className="min-w-0 flex-1 truncate">{error}</span>
          <button
            type="button"
            onClick={() => void loadSummary(range)}
            className="shrink-0 rounded-[4px] px-[8px] py-[2px] font-medium hover:bg-danger/15"
          >
            重试
          </button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {loading && !summary ? (
          <LoadingSkeleton />
        ) : accounts.length === 0 ? (
          <div className="flex flex-col items-start gap-[10px] px-[16px] py-[20px]" data-testid="seat-usage-empty">
            <p className="text-[13px] text-secondary">当前范围内暂无席位用量记录</p>
            <button
              type="button"
              disabled={sampling}
              onClick={() => void handleSampleNow()}
              className="inline-flex items-center gap-[6px] rounded-[4px] border border-border px-[10px] py-[5px] text-[12px] text-primary transition-colors hover:bg-hover disabled:opacity-50"
            >
              <RefreshCw01Icon width={13} height={13} className={sampling ? 'animate-spin' : ''} />
              <span>{sampling ? '采样中' : '立即采样额度'}</span>
            </button>
          </div>
        ) : (
          accounts.map((account) => (
            <AccountUsageSection key={account.accountKey} account={account} />
          ))
        )}
      </div>
    </div>
  )
}
