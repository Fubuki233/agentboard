/**
 * monitorPrefsStore.ts - How the top-bar monitor looks, kept per browser:
 * which hosts are pinned, which metrics each host shows and display options.
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { GpuMode, MetricKey } from '../lib/hostMetricKeys'

export const MAX_PINNED_HOSTS = 2
export const MAX_METRICS_PER_HOST = 4

export type MonitorDensity = 'compact' | 'standard'
export type MonitorPlacement = 'topbar' | 'strip'
export type HistogramWindowSec = 30 | 120 | 600

interface MonitorPrefs {
  density: MonitorDensity
  placement: MonitorPlacement
  histogramWindowSec: HistogramWindowSec
  gpuMode: GpuMode
  /** Hosts shown after the first slot. Until the user pins, remote hosts fill in automatically. */
  pinnedHostIds: string[]
  pinsCustomized: boolean
  /** First slot shows the host of the selected terminal session. */
  followTerminalHost: boolean
  metricsByHost: Record<string, MetricKey[]>
}

interface MonitorPrefsState extends MonitorPrefs {
  togglePin: (hostId: string) => void
  toggleMetric: (hostId: string, key: MetricKey, fallback: MetricKey[]) => void
  moveMetric: (hostId: string, from: number, to: number) => void
  set: (partial: Partial<MonitorPrefs>) => void
}

export const DEFAULT_MONITOR_PREFS: MonitorPrefs = {
  density: 'compact',
  placement: 'topbar',
  histogramWindowSec: 30,
  gpuMode: 'cards',
  pinnedHostIds: [],
  pinsCustomized: false,
  followTerminalHost: true,
  metricsByHost: {},
}

export const useMonitorPrefsStore = create<MonitorPrefsState>()(
  persist(
    (set) => ({
      ...DEFAULT_MONITOR_PREFS,
      togglePin: (hostId) =>
        set((state) => {
          const pinned = state.pinnedHostIds.includes(hostId)
            ? state.pinnedHostIds.filter((id) => id !== hostId)
            : [...state.pinnedHostIds, hostId].slice(-MAX_PINNED_HOSTS)
          return { pinnedHostIds: pinned, pinsCustomized: true }
        }),
      toggleMetric: (hostId, key, fallback) =>
        set((state) => {
          const current = state.metricsByHost[hostId] ?? fallback
          let next: MetricKey[]
          if (current.includes(key)) next = current.filter((candidate) => candidate !== key)
          else if (current.length >= MAX_METRICS_PER_HOST) return {}
          else next = [...current, key]
          return { metricsByHost: { ...state.metricsByHost, [hostId]: next } }
        }),
      moveMetric: (hostId, from, to) =>
        set((state) => {
          const current = [...(state.metricsByHost[hostId] ?? [])]
          if (from < 0 || from >= current.length || to < 0 || to >= current.length) return {}
          const [moved] = current.splice(from, 1)
          current.splice(to, 0, moved)
          return { metricsByHost: { ...state.metricsByHost, [hostId]: current } }
        }),
      set: (partial) => set(partial),
    }),
    { name: 'agentboard-monitor-prefs' }
  )
)
