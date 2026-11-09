/**
 * systemMetricsStore.ts - The latest host reading and a short CPU history.
 */
import { create } from 'zustand'
import type { SystemMetrics } from '@shared/types'

/** One minute of two-second samples. */
export const CPU_HISTORY_LENGTH = 30

interface SystemMetricsState {
  metrics: SystemMetrics | null
  cpuHistory: number[]
  apply: (metrics: SystemMetrics) => void
}

export const useSystemMetricsStore = create<SystemMetricsState>()((set) => ({
  metrics: null,
  cpuHistory: [],
  apply: (metrics) =>
    set((state) => ({
      metrics,
      cpuHistory: metrics.cpu
        ? [...state.cpuHistory, metrics.cpu.percent].slice(-CPU_HISTORY_LENGTH)
        : state.cpuHistory,
    })),
}))
