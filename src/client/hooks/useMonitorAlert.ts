/**
 * useMonitorAlert.ts - Whether a monitored machine needs a look: it is offline, or one
 * of its headline readings is high.
 */
import { worstTone } from '../lib/monitorSeries'
import type { MeterTone } from '../lib/systemMetrics'
import { useHostMetricsStore } from '../stores/hostMetricsStore'

export type MonitorAlert = 'danger' | 'warn'

export function useMonitorAlert(): MonitorAlert | null {
  return useHostMetricsStore((state) => {
    const online = state.hosts.filter((host) => host.status !== 'error')
    const tones: MeterTone[] = online.map((host) => worstTone(state.metrics[host.id] ?? null))
    if (tones.includes('danger')) return 'danger'
    return tones.includes('warn') || online.length < state.hosts.length ? 'warn' : null
  })
}
