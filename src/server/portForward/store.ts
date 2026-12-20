/**
 * store.ts - Persisted manual port forwarding rules stored in app_settings.
 */
import {
  PORT_LABEL_MAX_LENGTH,
  isValidPort,
  sanitizePreviewNextPath,
  type PortForwardRule,
  type PortProtocol,
  type PortVisibility,
} from '../../shared/portForward'

export const PORT_FORWARD_RULES_KEY = 'port_forward_rules'
const MAX_RULES = 64

export type ValidatePortRuleResult =
  | { ok: true; value: PortForwardRule }
  | { ok: false; error: string }

export function validatePortRuleInput(
  input: unknown,
  selfPort: number
): ValidatePortRuleResult {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'Request body must be an object' }
  }
  const raw = input as Record<string, unknown>
  const port = typeof raw.port === 'number' ? raw.port : Number(raw.port)
  if (!isValidPort(port)) {
    return { ok: false, error: 'Port must be an integer between 1 and 65535' }
  }
  if (port === selfPort) {
    return { ok: false, error: 'Cannot forward Agentboard server port' }
  }

  const labelRaw = typeof raw.label === 'string' ? raw.label.trim() : ''
  if (labelRaw.length > PORT_LABEL_MAX_LENGTH) {
    return { ok: false, error: `Label must be at most ${PORT_LABEL_MAX_LENGTH} characters` }
  }

  const protocolRaw = raw.protocol === undefined || raw.protocol === '' ? 'http' : raw.protocol
  if (protocolRaw !== 'http' && protocolRaw !== 'https') {
    return { ok: false, error: 'Protocol must be http or https' }
  }
  const protocol: PortProtocol = protocolRaw

  const rewriteHost = raw.rewriteHost === undefined ? true : Boolean(raw.rewriteHost)
  const visibilityRaw = raw.visibility === undefined || raw.visibility === '' ? 'private' : raw.visibility
  if (visibilityRaw !== 'private' && visibilityRaw !== 'public') {
    return { ok: false, error: 'Visibility must be private or public' }
  }
  const visibility: PortVisibility = visibilityRaw
  const rawPath = typeof raw.path === 'string' ? sanitizePreviewNextPath(raw.path) : '/'
  const entryPath = rawPath !== '/' ? rawPath.slice(0, 256) : undefined

  return {
    ok: true,
    value: {
      port,
      label: labelRaw,
      protocol,
      rewriteHost,
      ...(visibility === 'public' ? { visibility } : {}),
      ...(entryPath ? { path: entryPath } : {}),
    },
  }
}

interface StoreDeps {
  getAppSetting: (key: string) => string | null
  setAppSetting: (key: string, value: string) => void
  selfPort: number
}

export function createPortForwardStore(deps: StoreDeps) {
  function readAll(): PortForwardRule[] {
    const raw = deps.getAppSetting(PORT_FORWARD_RULES_KEY)
    if (!raw) return []
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) return []
      const byPort = new Map<number, PortForwardRule>()
      for (const entry of parsed) {
        const result = validatePortRuleInput(entry, deps.selfPort)
        if (result.ok) byPort.set(result.value.port, result.value)
      }
      return [...byPort.values()].sort((a, b) => a.port - b.port)
    } catch {
      return []
    }
  }

  function writeAll(rules: PortForwardRule[]): void {
    const sorted = [...rules].sort((a, b) => a.port - b.port).slice(0, MAX_RULES)
    deps.setAppSetting(PORT_FORWARD_RULES_KEY, JSON.stringify(sorted))
  }

  return {
    list(): PortForwardRule[] {
      return readAll()
    },
    get(port: number): PortForwardRule | undefined {
      return readAll().find((rule) => rule.port === port)
    },
    upsert(rule: PortForwardRule): PortForwardRule {
      const current = readAll()
      const exists = current.some((item) => item.port === rule.port)
      if (!exists && current.length >= MAX_RULES) {
        throw new Error('limit_reached')
      }
      const next = exists
        ? current.map((item) => (item.port === rule.port ? rule : item))
        : [...current, rule]
      writeAll(next)
      return rule
    },
    remove(port: number): boolean {
      const current = readAll()
      const next = current.filter((item) => item.port !== port)
      if (next.length === current.length) return false
      writeAll(next)
      return true
    },
  }
}

export type PortForwardStore = ReturnType<typeof createPortForwardStore>
