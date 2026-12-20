/**
 * portForward.ts - Shared types and URL helpers for VS Code-style local port
 * forwarding and frontend preview.
 */

export type PortProtocol = 'http' | 'https'
export type PortVisibility = 'private' | 'public'

export interface PortForwardRule {
  port: number
  label: string
  protocol: PortProtocol
  /** Rewrite upstream Host/Origin headers to localhost:<port> (fixes Vite 6+ allowedHosts). */
  rewriteHost: boolean
  /** Access policy: 'private' requires Agentboard auth; 'public' allows anonymous access. */
  visibility?: PortVisibility
  /** Optional default entry path (e.g. '/water-sim/showcase'). */
  path?: string
}

export interface DetectedPort {
  port: number
  bindAddress: string
  pid?: number
  processName?: string
  sessionId?: string
  sessionName?: string
}

export interface PortEntry {
  port: number
  label: string
  protocol: PortProtocol
  rewriteHost: boolean
  visibility?: PortVisibility
  /** True when explicitly saved/forwarded by the user or auto-forwarded. */
  forwarded: boolean
  /** True when auto-forwarded on detection (clears automatically when stopped). */
  autoForwarded?: boolean
  /** True when a local process is currently listening on this port. */
  listening: boolean
  /** Subpath observed in terminal output (e.g. '/water-sim/showcase'). */
  detectedPath?: string
  bindAddress?: string
  pid?: number
  processName?: string
  sessionId?: string
  sessionName?: string
}

export interface PortProxyDomainMapping {
  /** Exact Agentboard hostname, or '*' for the default preview domain. */
  mainHost: string
  /** Base preview domain; port N is served at `N.<previewDomain>`. */
  previewDomain: string
}

export interface PortForwardConfig {
  domainMappings: PortProxyDomainMapping[]
  selfPort: number
  /** True when preview subdomains require Agentboard ticket/cookie authentication. */
  authRequired?: boolean
}

export interface PortTicketResponse {
  port: number
  ticket: string
  /** Auth-handoff URL (subdomain mode) or direct localhost URL (direct mode). */
  url: string
  /** Clean display URL without the one-time ticket query string. */
  displayUrl: string
  mode: 'subdomain' | 'direct'
}

export const PORT_MIN = 1
export const PORT_MAX = 65535
export const PORT_LABEL_MAX_LENGTH = 40

export function isValidPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= PORT_MIN && port <= PORT_MAX
}

/** Sanitizes a relative navigation path so auth redirects never become open redirects. */
export function sanitizePreviewNextPath(raw: string | null | undefined): string {
  if (!raw) return '/'
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return '/'
  }
  return trimmed
}

/** Parses an http(s) localhost / 127.0.0.1 / [::1] URL into its port and relative path. */
export function parseLocalhostPortUrl(rawUrl: string): { port: number; protocol: PortProtocol; nextPath: string } | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1' && host !== '0.0.0.0') {
      return null
    }
    const port = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80)
    if (!isValidPort(port)) return null
    const nextPath = sanitizePreviewNextPath(`${parsed.pathname}${parsed.search}${parsed.hash}`)
    return {
      port,
      protocol: parsed.protocol === 'https:' ? 'https' : 'http',
      nextPath,
    }
  } catch {
    return null
  }
}
