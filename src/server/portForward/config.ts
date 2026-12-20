/**
 * config.ts - Parsing and URL resolution for wildcard subdomain port preview.
 * Keeps no import on ../config so ../config can import parsePortProxyDomains cleanly.
 */
import { isIP } from 'node:net'
import {
  isValidPort,
  sanitizePreviewNextPath,
  type PortProtocol,
  type PortProxyDomainMapping,
  type PortTicketResponse,
} from '../../shared/portForward'

const HOSTNAME_REGEX =
  /^([a-zA-Z0-9]|[a-zA-Z0-9][a-zA-Z0-9-]{0,61}[a-zA-Z0-9])(\.([a-zA-Z0-9]|[a-zA-Z0-9][a-zA-Z0-9-]{0,61}[a-zA-Z0-9]))*$/

function isValidDomainName(value: string): boolean {
  return value.length > 0 && value.length <= 253 && HOSTNAME_REGEX.test(value)
}

function normalizeDomain(raw: string): string | null {
  const cleaned = raw.trim().toLowerCase().replace(/^\*\./, '').replace(/\.$/, '')
  if (!cleaned || !isValidDomainName(cleaned)) return null
  return cleaned
}

export function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  return (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized === '::1' ||
    normalized.startsWith('127.')
  )
}

/** Splits a Host header value into lowercase hostname (without brackets) and optional port string. */
export function splitHostHeader(rawHost: string): { hostname: string; port: string } | null {
  const trimmed = rawHost.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('[')) {
    const endBracket = trimmed.indexOf(']')
    if (endBracket < 2) return null
    const hostname = trimmed.slice(1, endBracket).toLowerCase()
    const rest = trimmed.slice(endBracket + 1)
    if (!rest) return { hostname, port: '' }
    if (!rest.startsWith(':')) return null
    const port = rest.slice(1)
    if (!/^\d{1,5}$/.test(port)) return null
    return { hostname, port }
  }
  const colon = trimmed.lastIndexOf(':')
  if (colon > 0 && !trimmed.slice(0, colon).includes(':')) {
    const hostname = trimmed.slice(0, colon).toLowerCase().replace(/\.$/, '')
    const port = trimmed.slice(colon + 1)
    if (!/^\d{1,5}$/.test(port)) return null
    return hostname ? { hostname, port } : null
  }
  const hostname = trimmed.toLowerCase().replace(/\.$/, '')
  return hostname ? { hostname, port: '' } : null
}

/**
 * Parses AGENTBOARD_PORT_PROXY_DOMAINS:
 *   "agentboard.zyh111.icu=p.zyh111.icu,us.example.com=p.example.com"
 *   or a bare default domain: "p.zyh111.icu" (or "*.p.zyh111.icu")
 */
export function parsePortProxyDomains(raw: string | undefined): PortProxyDomainMapping[] {
  if (!raw) return []
  const byMainHost = new Map<string, string>()
  for (const part of raw.split(/[;,\n]/)) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const eq = trimmed.indexOf('=')
    if (eq >= 0) {
      const rawMain = trimmed.slice(0, eq).trim().toLowerCase().replace(/\.$/, '')
      const previewDomain = normalizeDomain(trimmed.slice(eq + 1))
      if (!previewDomain) continue
      const mainHost = rawMain === '*'
        ? '*'
        : (isIP(rawMain) || isValidDomainName(rawMain) ? rawMain : null)
      if (!mainHost) continue
      byMainHost.set(mainHost, previewDomain)
    } else {
      const previewDomain = normalizeDomain(trimmed)
      if (!previewDomain) continue
      byMainHost.set('*', previewDomain)
    }
  }
  return [...byMainHost.entries()].map(([mainHost, previewDomain]) => ({
    mainHost,
    previewDomain,
  }))
}

export interface MatchedPreviewHost {
  port: number
  previewDomain: string
  hostname: string
  hostPort: string
}

/** Matches `<port>.<previewDomain>` against configured preview domains. */
export function matchPreviewHost(
  rawHost: string,
  mappings: readonly PortProxyDomainMapping[] | undefined
): MatchedPreviewHost | null {
  if (!Array.isArray(mappings) || mappings.length === 0) return null
  const parts = splitHostHeader(rawHost)
  if (!parts) return null
  const dot = parts.hostname.indexOf('.')
  if (dot <= 0) return null
  const portPart = parts.hostname.slice(0, dot)
  if (!/^\d{1,5}$/.test(portPart)) return null
  const port = Number(portPart)
  if (!isValidPort(port)) return null
  const suffix = parts.hostname.slice(dot + 1)
  const matched = mappings.find((mapping) => mapping.previewDomain === suffix)
  if (!matched) return null
  return {
    port,
    previewDomain: matched.previewDomain,
    hostname: parts.hostname,
    hostPort: parts.port,
  }
}

/** Resolves which preview domain should serve ports when accessed via `requestHost`. */
export function resolvePreviewDomainForHost(
  requestHost: string,
  mappings: readonly PortProxyDomainMapping[] | undefined
): string | null {
  if (!Array.isArray(mappings) || mappings.length === 0) return null
  const parts = splitHostHeader(requestHost)
  if (!parts) return null
  const exact = mappings.find((mapping) => mapping.mainHost === parts.hostname)
  if (exact) return exact.previewDomain
  if (isLoopbackHost(parts.hostname)) return null
  const wildcard = mappings.find((mapping) => mapping.mainHost === '*')
  return wildcard?.previewDomain ?? null
}

export interface BuildPreviewUrlsOptions {
  port: number
  protocol: PortProtocol
  requestHost: string
  requestProtocol: 'http' | 'https'
  mappings: readonly PortProxyDomainMapping[]
  ticket: string
  nextPath?: string
}

export function buildPreviewUrls(options: BuildPreviewUrlsOptions): PortTicketResponse {
  const safeNext = sanitizePreviewNextPath(options.nextPath)
  const parts = splitHostHeader(options.requestHost)
  const previewDomain = resolvePreviewDomainForHost(options.requestHost, options.mappings)

  if (previewDomain) {
    const portSuffix = parts?.port ? `:${parts.port}` : ''
    const origin = `${options.requestProtocol}://${options.port}.${previewDomain}${portSuffix}`
    const displayUrl = `${origin}${safeNext}`
    const url = options.ticket
      ? `${origin}/__agentboard_auth?ticket=${encodeURIComponent(options.ticket)}&next=${encodeURIComponent(safeNext)}`
      : displayUrl
    return {
      port: options.port,
      ticket: options.ticket,
      url,
      displayUrl,
      mode: 'subdomain',
    }
  }

  const directHost = !parts || isLoopbackHost(parts.hostname) ? 'localhost' : parts.hostname
  const formattedHost = directHost.includes(':') ? `[${directHost}]` : directHost
  const directUrl = `${options.protocol}://${formattedHost}:${options.port}${safeNext}`
  return {
    port: options.port,
    ticket: '',
    url: directUrl,
    displayUrl: directUrl,
    mode: 'direct',
  }
}

/** Builds CSP `frame-src` allowlist entries for configured wildcard preview domains. */
export function buildPreviewFrameSrc(
  mappings: readonly PortProxyDomainMapping[] | undefined
): string[] {
  if (!Array.isArray(mappings) || mappings.length === 0) return []
  const domains = new Set(mappings.map((mapping) => mapping.previewDomain))
  const sources: string[] = []
  for (const domain of domains) {
    sources.push(`https://*.${domain}:*`, `http://*.${domain}:*`)
  }
  return sources
}
