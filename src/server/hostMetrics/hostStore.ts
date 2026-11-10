/**
 * hostStore.ts - The machines the resource monitor watches: this server, hosts
 * from AGENTBOARD_REMOTE_HOSTS (read-only) and SSH hosts users add, which are
 * kept as JSON in app_settings.
 */
import type { MonitorHost } from '../../shared/types'

export const MONITOR_HOSTS_KEY = 'monitor_hosts'
export const LOCAL_HOST_ID = 'local'
const MAX_NAME_LENGTH = 32
const DEFAULT_PORT = 22

const USER_PATTERN = /^[A-Za-z0-9._-]{1,32}$/
const HOST_PATTERN = /^[A-Za-z0-9.-]{1,253}$/

/** `user@host` or `host`; never something ssh could read as an option. */
export function isValidTarget(target: string): boolean {
  if (target.startsWith('-')) return false
  const at = target.indexOf('@')
  const user = at >= 0 ? target.slice(0, at) : null
  const host = at >= 0 ? target.slice(at + 1) : target
  if (user !== null && !USER_PATTERN.test(user)) return false
  return HOST_PATTERN.test(host) && !host.startsWith('-') && !host.startsWith('.')
}

const hostPart = (target: string) => target.slice(target.indexOf('@') + 1)

export interface HostInput {
  name: string
  target: string
  port: number
}

export function validateHostInput(input: unknown): { ok: true; value: HostInput } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') return { ok: false, error: 'Request body must be an object' }
  const raw = input as Record<string, unknown>
  const target = typeof raw.target === 'string' ? raw.target.trim() : ''
  if (!isValidTarget(target)) return { ok: false, error: 'target must look like user@host or host' }

  const port = raw.port === undefined || raw.port === null || raw.port === '' ? DEFAULT_PORT : Number(raw.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: 'port must be an integer between 1 and 65535' }
  }

  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : hostPart(target)
  if (name.length > MAX_NAME_LENGTH) return { ok: false, error: `name must be at most ${MAX_NAME_LENGTH} characters` }
  return { ok: true, value: { name, target, port } }
}

export const manualHostId = (target: string, port: number) => `ssh:${target}:${port}`

interface StoreDeps {
  getAppSetting: (key: string) => string | null
  setAppSetting: (key: string, value: string) => void
  envHosts: string[]
  localName: string
}

export function createMonitorHostStore(deps: StoreDeps) {
  function readManual(): MonitorHost[] {
    const stored = deps.getAppSetting(MONITOR_HOSTS_KEY)
    if (!stored) return []
    try {
      const parsed = JSON.parse(stored) as unknown
      if (!Array.isArray(parsed)) return []
      return parsed.flatMap((entry) => {
        const result = validateHostInput(entry)
        if (!result.ok) return []
        const { name, target, port } = result.value
        return [{ id: manualHostId(target, port), name, target, port, source: 'manual' as const }]
      })
    } catch {
      return []
    }
  }

  function writeManual(hosts: MonitorHost[]) {
    deps.setAppSetting(
      MONITOR_HOSTS_KEY,
      JSON.stringify(hosts.map(({ name, target, port }) => ({ name, target, port })))
    )
  }

  function list(): MonitorHost[] {
    const local: MonitorHost = { id: LOCAL_HOST_ID, name: deps.localName, target: 'localhost', port: 0, source: 'local' }
    const env = deps.envHosts.map((target): MonitorHost => ({
      id: `env:${target}`,
      name: hostPart(target),
      target,
      port: DEFAULT_PORT,
      source: 'env',
    }))
    return [local, ...env, ...readManual()]
  }

  return {
    list,
    add(input: HostInput): MonitorHost {
      const host: MonitorHost = { id: manualHostId(input.target, input.port), ...input, source: 'manual' }
      if (list().some((existing) => existing.id === host.id)) throw new Error('duplicate')
      writeManual([...readManual(), host])
      return host
    },
    remove(id: string): boolean {
      const manual = readManual()
      const next = manual.filter((host) => host.id !== id)
      if (next.length === manual.length) return false
      writeManual(next)
      return true
    },
  }
}

export type MonitorHostStore = ReturnType<typeof createMonitorHostStore>
