/**
 * seatUsageApi.ts - Frontend API helpers for seat-level ACP token usage and
 * subscription quota percentage attribution.
 */
import type { SeatUsageSummaryResponse, UsageRangePreset } from '@shared/acp'
import { appPath } from './basePath'

export async function fetchSeatUsageSummary(
  systemUser: string,
  range: UsageRangePreset = 'cycle'
): Promise<SeatUsageSummaryResponse> {
  const params = new URLSearchParams()
  if (systemUser) params.set('systemUser', systemUser)
  params.set('range', range)
  const res = await fetch(appPath(`/api/acp/usage/seats?${params.toString()}`))
  const data = (await res.json().catch(() => ({}))) as SeatUsageSummaryResponse & { error?: string }
  if (!res.ok) {
    throw new Error(data.error || `加载席位用量失败 (${res.status})`)
  }
  return data
}

export interface TriggerSeatUsageSampleResult {
  summary: SeatUsageSummaryResponse
  sampledProviders: string[]
  skipped: boolean
}

export async function triggerSeatUsageSample(
  systemUser: string,
  options: { force?: boolean; range?: UsageRangePreset } = {}
): Promise<TriggerSeatUsageSampleResult> {
  const res = await fetch(appPath('/api/acp/usage/seats/sample'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemUser: systemUser || undefined,
      force: options.force ?? true,
      range: options.range ?? 'cycle',
    }),
  })
  const data = (await res.json().catch(() => ({}))) as TriggerSeatUsageSampleResult & {
    error?: string
  }
  if (!res.ok) {
    throw new Error(data.error || `刷新订阅额度采样失败 (${res.status})`)
  }
  return data
}
