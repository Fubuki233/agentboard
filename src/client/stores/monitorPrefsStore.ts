/**
 * monitorPrefsStore.ts - How the resource monitor looks, kept per browser: which
 * hosts and metrics the status bar shows, and what the monitor panel has open.
 */
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import type { GpuMode, MetricKey } from '../lib/hostMetricKeys'
import { safeStorage } from '../utils/storage'

export const MAX_PINNED_HOSTS = 2
export const MAX_METRICS_PER_HOST = 4

/** All machines with small trends, or one machine with large charts. */
export type MonitorLayout = 'list' | 'chart'

interface MonitorPrefs {
  gpuMode: GpuMode
  /** Hosts shown after the first slot. Until the user pins, remote hosts fill in automatically. */
  pinnedHostIds: string[]
  pinsCustomized: boolean
  /** First slot shows the host of the selected terminal session. */
  followTerminalHost: boolean
  metricsByHost: Record<string, MetricKey[]>
  layout: MonitorLayout
  /** The machine the large charts show; null means the first one. */
  chartHostId: string | null
  /** Machines folded up in the list. */
  foldedHostIds: string[]
}

interface MonitorPrefsState extends MonitorPrefs {
  togglePin: (hostId: string) => void
  toggleMetric: (hostId: string, key: MetricKey, fallback: MetricKey[]) => void
  moveMetric: (hostId: string, from: number, to: number) => void
  toggleFold: (hostId: string) => void
  /** Shows one machine's large charts. */
  showChart: (hostId: string) => void
  set: (partial: Partial<MonitorPrefs>) => void
}

export const DEFAULT_MONITOR_PREFS: MonitorPrefs = {
  gpuMode: 'avg',
  pinnedHostIds: [],
  pinsCustomized: false,
  followTerminalHost: true,
  metricsByHost: {},
  layout: 'list',
  chartHostId: null,
  foldedHostIds: [],
}

const toggled = (ids: string[], id: string) => (ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id])

export const useMonitorPrefsStore = create<MonitorPrefsState>()(
  persist(
    (set) => ({
      ...DEFAULT_MONITOR_PREFS,
      togglePin: (hostId) =>
        set((state) => ({
          pinnedHostIds: toggled(state.pinnedHostIds, hostId).slice(-MAX_PINNED_HOSTS),
          pinsCustomized: true,
        })),
      toggleMetric: (hostId, key, fallback) =>
        set((state) => {
          const current = state.metricsByHost[hostId] ?? fallback
          if (!current.includes(key) && current.length >= MAX_METRICS_PER_HOST) return {}
          const next = current.includes(key) ? current.filter((candidate) => candidate !== key) : [...current, key]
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
      toggleFold: (hostId) => set((state) => ({ foldedHostIds: toggled(state.foldedHostIds, hostId) })),
      showChart: (chartHostId) => set({ layout: 'chart', chartHostId }),
      set: (partial) => set(partial),
    }),
    {
      name: 'agentboard-monitor-prefs',
      storage: createJSONStorage(() => safeStorage),
      version: 1,
      // Before v1 the monitor sat in the top bar and had density, position and
      // histogram options, and could draw one bar per GPU.
      migrate: (persisted) => {
        const old = (persisted ?? {}) as Partial<Omit<MonitorPrefs, 'gpuMode'>> & { gpuMode?: string }
        return {
          ...DEFAULT_MONITOR_PREFS,
          gpuMode: old.gpuMode === 'max' ? 'max' : 'avg',
          pinnedHostIds: old.pinnedHostIds ?? [],
          pinsCustomized: old.pinsCustomized ?? false,
          followTerminalHost: old.followTerminalHost ?? true,
          metricsByHost: old.metricsByHost ?? {},
        } as MonitorPrefsState
      },
    }
  )
)
