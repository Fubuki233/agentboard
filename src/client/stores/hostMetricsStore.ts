/**
 * hostMetricsStore.ts - Monitored hosts, their latest reading and the samples
 * of the last ten minutes, which the monitor panel draws as charts.
 */
import { create } from 'zustand'
import type { MonitorHostState, SystemMetrics } from '@shared/types'

/** Ten minutes of two-second samples. */
export const MAX_SAMPLES = 300
export const LOCAL_HOST_ID = 'local'

interface HostMetricsState {
  hosts: MonitorHostState[]
  metrics: Record<string, SystemMetrics>
  samples: Record<string, SystemMetrics[]>
  setHosts: (hosts: MonitorHostState[]) => void
  apply: (hostId: string, metrics: SystemMetrics) => void
}

export const useHostMetricsStore = create<HostMetricsState>()((set) => ({
  hosts: [],
  metrics: {},
  samples: {},
  setHosts: (hosts) => set({ hosts }),
  apply: (hostId, metrics) =>
    set((state) => ({
      metrics: { ...state.metrics, [hostId]: metrics },
      samples: { ...state.samples, [hostId]: [...(state.samples[hostId] ?? []), metrics].slice(-MAX_SAMPLES) },
    })),
}))
