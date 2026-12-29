/**
 * monitorHosts.ts - Which hosts the status bar shows, and the HTTP calls that
 * manage the monitored host list.
 */
import type { MonitorHost, MonitorHostState, Session, SystemMetrics } from '@shared/types'
import { appPath } from './basePath'
import { worstTone } from './monitorSeries'

export const LOCAL_HOST_ID = 'local'
export const MAX_STATUS_HOSTS = 3

const hostPart = (target: string) => target.slice(target.indexOf('@') + 1)

/** The monitor host a terminal session runs on; local sessions map to this server. */
export function hostIdForSession(session: Pick<Session, 'remote' | 'host'> | null, hosts: MonitorHost[]): string {
  if (!session?.remote || !session.host) return LOCAL_HOST_ID
  const match = hosts.find((host) => host.name === session.host || hostPart(host.target) === session.host)
  return match?.id ?? LOCAL_HOST_ID
}

interface VisibleHostsInput {
  hosts: MonitorHost[]
  pinnedHostIds: string[]
  pinsCustomized: boolean
  followTerminalHost: boolean
  terminalHostId: string
}

/** First slot follows the terminal (or is this server), then pinned hosts; unpinned setups fill with remote hosts. */
export function visibleHostIds(input: VisibleHostsInput): string[] {
  const known = new Set(input.hosts.map((host) => host.id))
  const first = input.followTerminalHost && known.has(input.terminalHostId) ? input.terminalHostId : LOCAL_HOST_ID
  const rest = input.pinsCustomized
    ? input.pinnedHostIds
    : input.hosts.filter((host) => host.id !== LOCAL_HOST_ID).map((host) => host.id)
  const ids: string[] = []
  for (const id of [first, ...rest]) {
    if (!known.has(id) && id !== LOCAL_HOST_ID) continue
    if (!ids.includes(id)) ids.push(id)
    if (ids.length >= MAX_STATUS_HOSTS) break
  }
  return ids
}

/** The same machines with the ones that need a look in front; within a group the order stays. */
export function alertHostsFirst(
  hostIds: string[],
  hosts: Pick<MonitorHostState, 'id' | 'status'>[],
  metrics: Record<string, SystemMetrics | undefined>
): string[] {
  const urgency = (id: string) => {
    if (hosts.find((host) => host.id === id)?.status === 'error') return 0
    const tone = worstTone(metrics[id] ?? null)
    if (tone === 'danger') return 0
    return tone === 'warn' ? 1 : 2
  }
  return [...hostIds].sort((a, b) => urgency(a) - urgency(b))
}

export interface ProbeResult {
  ok: boolean
  latencyMs?: number
  os?: string
  cores?: number
  gpus?: string[]
  error?: string
}

export interface HostDraft {
  name?: string
  target: string
  port?: number | string
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(appPath(path), {
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
  })
  const body = (await response.json().catch(() => ({}))) as T & { error?: string }
  if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`)
  return body
}

export const monitorApi = {
  list: () => call<{ hosts: MonitorHostState[] }>('/api/monitor-hosts'),
  add: (draft: HostDraft) => call<{ host: MonitorHost }>('/api/monitor-hosts', { method: 'POST', body: JSON.stringify(draft) }),
  remove: (id: string) => call<{ ok: true }>(`/api/monitor-hosts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  test: (draft: HostDraft) => call<ProbeResult>('/api/monitor-hosts/test', { method: 'POST', body: JSON.stringify(draft) }),
}
