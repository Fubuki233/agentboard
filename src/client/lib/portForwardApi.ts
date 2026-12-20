/**
 * portForwardApi.ts - HTTP client and URL helpers for local port forwarding.
 */
import {
  sanitizePreviewNextPath,
  type PortEntry,
  type PortForwardConfig,
  type PortProtocol,
  type PortTicketResponse,
  type PortVisibility,
} from '@shared/portForward'
import { appPath } from './basePath'

export interface PortsListResponse {
  ports: PortEntry[]
  config: PortForwardConfig
}

function parseError(body: string, fallback: string): string {
  try {
    const payload = JSON.parse(body) as { error?: string; message?: string }
    return payload.error || payload.message || fallback
  } catch {
    return fallback
  }
}

async function ensureOk(response: Response, fallback: string): Promise<Response> {
  if (response.ok) return response
  throw new Error(parseError(await response.text().catch(() => ''), fallback))
}

function jsonRequest(method: string, body: Record<string, unknown>): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
}

export async function fetchPorts(refresh = false): Promise<PortsListResponse> {
  const query = refresh ? '?refresh=1' : ''
  const response = await ensureOk(await fetch(appPath(`/api/ports${query}`)), 'Failed to load ports')
  return (await response.json()) as PortsListResponse
}

export async function savePortRule(input: {
  port: number
  label?: string
  protocol?: PortProtocol
  rewriteHost?: boolean
  visibility?: PortVisibility
  path?: string
}): Promise<{ port?: PortEntry; ports: PortEntry[] }> {
  const response = await ensureOk(
    await fetch(appPath('/api/ports'), jsonRequest('POST', input)),
    'Failed to add port forward'
  )
  return (await response.json()) as { port?: PortEntry; ports: PortEntry[] }
}

export async function updatePortRule(
  port: number,
  patch: {
    label?: string
    protocol?: PortProtocol
    rewriteHost?: boolean
    visibility?: PortVisibility
    path?: string
  }
): Promise<{ port?: PortEntry; ports: PortEntry[] }> {
  const response = await ensureOk(
    await fetch(appPath(`/api/ports/${port}`), jsonRequest('PATCH', patch)),
    'Failed to update port forward'
  )
  return (await response.json()) as { port?: PortEntry; ports: PortEntry[] }
}

export async function deletePortRule(port: number): Promise<{ ok: boolean; ports: PortEntry[] }> {
  const response = await ensureOk(
    await fetch(appPath(`/api/ports/${port}`), { method: 'DELETE' }),
    'Failed to remove port forward'
  )
  return (await response.json()) as { ok: boolean; ports: PortEntry[] }
}

export async function requestPortTicket(
  port: number,
  options?: { nextPath?: string; protocol?: PortProtocol; autoForward?: boolean }
): Promise<PortTicketResponse> {
  const payload: Record<string, unknown> = {}
  if (options?.nextPath) payload.nextPath = options.nextPath
  if (options?.protocol) payload.protocol = options.protocol
  if (options?.autoForward !== undefined) payload.autoForward = options.autoForward
  const response = await ensureOk(
    await fetch(appPath(`/api/ports/${port}/ticket`), jsonRequest('POST', payload)),
    'Failed to open forwarded port'
  )
  return (await response.json()) as PortTicketResponse
}

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return lower === 'localhost' || lower.endsWith('.localhost') || lower === '::1' || lower.startsWith('127.')
}

/** Resolves the clean display URL for a port from the browser's current location. */
export function resolvePortDisplayUrl(
  port: number,
  protocol: PortProtocol,
  config: PortForwardConfig,
  loc: Pick<Location, 'protocol' | 'hostname' | 'port'> = window.location,
  nextPath = '/'
): { url: string; mode: 'subdomain' | 'direct' } {
  const safeNext = sanitizePreviewNextPath(nextPath)
  const hostname = loc.hostname.toLowerCase()
  const exact = config.domainMappings.find((item) => item.mainHost === hostname)
  const fallback = isLoopbackHostname(hostname)
    ? undefined
    : config.domainMappings.find((item) => item.mainHost === '*')
  const previewDomain = exact?.previewDomain ?? fallback?.previewDomain ?? null

  if (previewDomain) {
    const scheme = loc.protocol === 'https:' ? 'https' : 'http'
    const portSuffix = loc.port ? `:${loc.port}` : ''
    return {
      url: `${scheme}://${port}.${previewDomain}${portSuffix}${safeNext}`,
      mode: 'subdomain',
    }
  }

  const host = isLoopbackHostname(hostname) || !hostname ? 'localhost' : hostname
  const formattedHost = host.includes(':') ? `[${host}]` : host
  return {
    url: `${protocol}://${formattedHost}:${port}${safeNext}`,
    mode: 'direct',
  }
}

/**
 * Opens a port in a new browser tab without triggering popup blockers: opens
 * the tab synchronously inside the click gesture, then redirects once the
 * one-time preview ticket returns.
 */
export async function openPortInNewTab(
  port: number,
  options?: { nextPath?: string; protocol?: PortProtocol; autoForward?: boolean }
): Promise<PortTicketResponse> {
  const popup = typeof window !== 'undefined' ? window.open('about:blank', '_blank') : null
  if (popup) {
    try {
      popup.opener = null
    } catch {
      // Ignore cross-origin opener assignment failure.
    }
  }
  try {
    const ticket = await requestPortTicket(port, options)
    if (popup && !popup.closed) {
      popup.location.replace(ticket.url)
    } else if (typeof window !== 'undefined') {
      window.open(ticket.url, '_blank', 'noopener')
    }
    return ticket
  } catch (error) {
    if (popup && !popup.closed) popup.close()
    throw error
  }
}
