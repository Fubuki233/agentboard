/**
 * hostMetricsStore.ts - Monitored hosts, their latest reading and per-metric
 * history (10 minutes of two-second samples) for the top-bar histograms.
 */
import { create } from 'zustand'
import type { MonitorHostState, SystemMetrics } from '@shared/types'
import { ALL_METRIC_KEYS, readMetric, type MetricKey } from '../lib/hostMetricKeys'

export const HISTORY_LENGTH = 300
export const LOCAL_HOST_ID = 'local'

type History = Partial<Record<MetricKey, number[]>>

interface HostMetricsState {
  hosts: MonitorHostState[]
  metrics: Record<string, SystemMetrics>
  history: Record<string, History>
  setHosts: (hosts: MonitorHostState[]) => void
  apply: (hostId: string, metrics: SystemMetrics) => void
}

export const useHostMetricsStore = create<HostMetricsState>()((set) => ({
  hosts: [],
  metrics: {},
  history: {},
  setHosts: (hosts) => set({ hosts }),
  apply: (hostId, metrics) =>
    set((state) => {
      const previous = state.history[hostId] ?? {}
      const next: History = { ...previous }
      for (const key of ALL_METRIC_KEYS) {
        const { percent } = readMetric(metrics, key, 'avg')
        if (percent === null) continue
        next[key] = [...(previous[key] ?? []), percent].slice(-HISTORY_LENGTH)
      }
      return {
        metrics: { ...state.metrics, [hostId]: metrics },
        history: { ...state.history, [hostId]: next },
      }
    }),
}))
