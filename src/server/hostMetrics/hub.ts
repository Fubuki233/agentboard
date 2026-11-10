/**
 * hub.ts - Keeps one sampling stream per remote monitor host and only runs
 * them while a browser is connected. The local host is sampled elsewhere and
 * is always reported as ok.
 */
import type { MonitorHost, MonitorHostState, MonitorHostStatus, SystemMetrics } from '../../shared/types'
import type { MonitorHostStore } from './hostStore'
import { LOCAL_HOST_ID } from './hostStore'
import type { HostStream, StreamHandlers } from './remoteStream'

interface HubDeps {
  store: Pick<MonitorHostStore, 'list'>
  createStream: (host: MonitorHost, handlers: StreamHandlers) => HostStream
  onMetrics: (hostId: string, metrics: SystemMetrics) => void
  onHosts: (hosts: MonitorHostState[]) => void
  now?: () => number
}

interface Entry {
  host: MonitorHost
  stream: HostStream
  status: MonitorHostStatus
  error?: string
  lastSampleAt?: number
  metrics?: SystemMetrics
}

export function createHostMetricsHub(deps: HubDeps) {
  const now = deps.now ?? Date.now
  const entries = new Map<string, Entry>()
  let audience = 0

  function states(): MonitorHostState[] {
    return deps.store.list().map((host) => {
      if (host.id === LOCAL_HOST_ID) return { ...host, status: 'ok' }
      const entry = entries.get(host.id)
      return {
        ...host,
        status: entry?.status ?? 'idle',
        ...(entry?.error ? { error: entry.error } : {}),
        ...(entry?.lastSampleAt ? { lastSampleAt: entry.lastSampleAt } : {}),
      }
    })
  }

  const publishHosts = () => deps.onHosts(states())

  function track(host: MonitorHost): Entry {
    const entry: Entry = { host, status: 'idle', stream: null as unknown as HostStream }
    entry.stream = deps.createStream(host, {
      onMetrics(metrics) {
        entry.metrics = metrics
        entry.lastSampleAt = now()
        deps.onMetrics(host.id, metrics)
      },
      onStatus(status, error) {
        const changed = status !== entry.status || error !== entry.error
        entry.status = status
        entry.error = status === 'error' ? error : undefined
        if (changed) publishHosts()
      },
    })
    return entry
  }

  /** Reconciles streams with the stored host list. */
  function refresh() {
    const wanted = new Map(deps.store.list().filter((host) => host.id !== LOCAL_HOST_ID).map((host) => [host.id, host]))
    for (const [id, entry] of entries) {
      if (wanted.has(id)) continue
      entry.stream.stop()
      entries.delete(id)
    }
    for (const [id, host] of wanted) {
      if (entries.has(id)) continue
      const entry = track(host)
      entries.set(id, entry)
      if (audience > 0) entry.stream.start()
    }
    publishHosts()
  }

  return {
    refresh,
    states,
    /** Latest reading of every remote host, for sockets that just connected. */
    latest(): Array<[string, SystemMetrics]> {
      return [...entries].flatMap(([id, entry]) => (entry.metrics ? [[id, entry.metrics] as [string, SystemMetrics]] : []))
    },
    setAudience(count: number) {
      const wasActive = audience > 0
      audience = count
      if (wasActive === count > 0) return
      for (const entry of entries.values()) {
        if (count > 0) entry.stream.start()
        else entry.stream.stop()
      }
    },
    stopAll() {
      for (const entry of entries.values()) entry.stream.stop()
    },
  }
}

export type HostMetricsHub = ReturnType<typeof createHostMetricsHub>
