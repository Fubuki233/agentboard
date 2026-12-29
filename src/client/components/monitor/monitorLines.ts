/**
 * monitorLines.ts - The lines each monitor chart draws. They are built once, so
 * a chart only changes when its samples or its tone do.
 */
import type { SystemMetrics } from '@shared/types'
import { pickReceived, pickSent } from '../../lib/monitorSeries'
import type { MeterTone } from '../../lib/systemMetrics'
import { CHART_COLOR } from './monitorStyles'
import type { TrendLine } from './TrendChart'

type Pick = (metrics: SystemMetrics) => number | null

const cache = new Map<Pick, Partial<Record<MeterTone, TrendLine[]>>>()

export function percentLines(pick: Pick, tone: MeterTone): TrendLine[] {
  const byTone = cache.get(pick) ?? {}
  cache.set(pick, byTone)
  return (byTone[tone] ??= [{ pick, color: CHART_COLOR[tone] }])
}

export const NETWORK_LINES: TrendLine[] = [
  { pick: pickReceived, color: '--accent' },
  { pick: pickSent, color: '--text-secondary' },
]
