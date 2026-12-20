/**
 * proxy.ts - Subdomain-isolated HTTP + WebSocket reverse proxy for local ports.
 * Uses single-use tickets to mint Host-Only preview cookies per port subdomain
 * so proxied frontends can never access Agentboard's own origin or cookies.
 */
import type { ServerWebSocket } from 'bun'
import { createHash, randomBytes } from 'node:crypto'
import {
  isValidPort,
  sanitizePreviewNextPath,
  type PortEntry,
  type PortProtocol,
  type PortProxyDomainMapping,
  type PortTicketResponse,
} from '../../shared/portForward'
import { buildPreviewUrls, matchPreviewHost, splitHostHeader, type MatchedPreviewHost } from './config'
import type { PortForwardStore } from './store'

export const PREVIEW_AUTH_PATH = '/__agentboard_auth'
export const PREVIEW_COOKIE_NAME = 'agentboard_preview_session'
const MAIN_AUTH_COOKIE_NAME = 'agentboard_session'
const TICKET_TTL_MS = 60_000
const PREVIEW_SESSION_TTL_MS = 12 * 60 * 60 * 1000
const RECENT_AUTH_PORT_TTL_MS = 10 * 60 * 1000
const MAX_TICKETS = 256
const MAX_PREVIEW_SESSIONS = 256
const ON_DEMAND_SCAN_COOLDOWN_MS = 1000

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
])

const RESPONSE_HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'x-frame-options',
])

interface TicketRecord {
  port: number
  authSessionId: string | null
  expiresAt: number
}

interface PreviewSessionRecord {
  port: number
  authSessionId: string | null
  expiresAt: number
}

export interface ProxyServerLike {
  upgrade(
    req: Request,
    options: {
      headers?: HeadersInit
      data: PortProxySocketData
    }
  ): boolean
  timeout?(req: Request, seconds: number): void
}

export interface PortProxySocketData {
  kind: 'port-proxy'
  port: number
  upstreamUrl: string
  protocols: string[]
  upstreamHeaders: Record<string, string>
  upstreamSocket: WebSocket | null
  pendingMessages: Array<string | Buffer>
}

export interface PortForwardProxyDeps {
  authRequired: boolean
  isMainSessionValid: (sessionId: string | null) => boolean
  store: Pick<PortForwardStore, 'get'>
  getEntries: () => readonly PortEntry[]
  refreshEntries?: () => Promise<readonly PortEntry[]>
  selfPort: number
  mappings: readonly PortProxyDomainMapping[]
  secureCookie?: boolean
  now?: () => number
  randomToken?: () => string
  fetchImpl?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>
  createUpstreamWebSocket?: (
    url: string,
    options: { protocols?: string[]; headers?: Record<string, string> }
  ) => WebSocket
}

function digest(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function parseCookies(header: string | null): Map<string, string> {
  const map = new Map<string, string>()
  if (!header) return map
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 1) continue
    const key = part.slice(0, eq).trim()
    const value = part.slice(eq + 1).trim()
    if (key) map.set(key, value)
  }
  return map
}

/** Strips Agentboard's own cookies before forwarding Cookie header to an upstream app. */
export function stripInternalCookies(rawCookie: string | null): string | null {
  if (!rawCookie) return null
  const kept = rawCookie
    .split(';')
    .map((part) => part.trim())
    .filter((part) => {
      const eq = part.indexOf('=')
      if (eq < 1) return false
      const name = part.slice(0, eq).trim()
      return name !== PREVIEW_COOKIE_NAME && name !== MAIN_AUTH_COOKIE_NAME
    })
  return kept.length > 0 ? kept.join('; ') : null
}

/** Rewrites an upstream localhost Location header back to the external preview origin. */
export function rewriteUpstreamLocation(
  location: string,
  port: number,
  externalOrigin: string
): string {
  try {
    const parsed = new URL(location)
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0'
    const parsedPort = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80)
    if (isLoopback && parsedPort === port) {
      return `${externalOrigin}${parsed.pathname}${parsed.search}${parsed.hash}`
    }
    return location
  } catch {
    return location
  }
}

/** Removes frame-ancestors from an upstream CSP header so Dockview iframe preview works. */
export function relaxFrameAncestorsCsp(csp: string): string {
  return csp
    .split(';')
    .map((directive) => directive.trim())
    .filter((directive) => directive.length > 0 && !directive.toLowerCase().startsWith('frame-ancestors'))
    .join('; ')
}

export function resolveRequestProtocol(req: Request, tlsFallback: boolean): 'http' | 'https' {
  const forwarded = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
  if (forwarded === 'https' || forwarded === 'http') return forwarded
  try {
    const url = new URL(req.url)
    if (url.protocol === 'https:') return 'https'
    if (url.protocol === 'http:') return 'http'
  } catch {
    // fall through
  }
  return tlsFallback ? 'https' : 'http'
}

function previewErrorPage(status: number, title: string, detail: string): Response {
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body style="font-family:system-ui,sans-serif;padding:2rem;color:#e5e7eb;background:#111827"><h2>${title}</h2><p>${detail}</p></body></html>`
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}

export function createPortForwardProxy(deps: PortForwardProxyDeps) {
  const now = deps.now ?? Date.now
  const randomToken = deps.randomToken ?? (() => randomBytes(32).toString('base64url'))
  const fetchImpl = deps.fetchImpl ?? fetch
  const createUpstreamWebSocket =
    deps.createUpstreamWebSocket ??
    ((url, options) => {
      // Bun's WebSocket constructor accepts `{ protocols, headers }`.
      const BunWebSocket = WebSocket as unknown as new (
        url: string,
        init?: { protocols?: string[]; headers?: Record<string, string> }
      ) => WebSocket
      return new BunWebSocket(url, options)
    })

  const tickets = new Map<string, TicketRecord>()
  const previewSessions = new Map<string, PreviewSessionRecord>()
  const recentlyAuthorizedPorts = new Map<number, number>()
  let lastOnDemandScanAt = 0

  async function maybeRefreshEntries(): Promise<void> {
    if (!deps.refreshEntries) return
    const t = now()
    if (t - lastOnDemandScanAt < ON_DEMAND_SCAN_COOLDOWN_MS) return
    lastOnDemandScanAt = t
    try {
      await deps.refreshEntries()
    } catch {
      // Fall back to cached entries on transient scan failures.
    }
  }

  function pruneExpired(): void {
    const t = now()
    for (const [key, value] of tickets) {
      if (value.expiresAt <= t) tickets.delete(key)
    }
    for (const [key, value] of previewSessions) {
      if (value.expiresAt <= t) previewSessions.delete(key)
    }
    for (const [port, expiresAt] of recentlyAuthorizedPorts) {
      if (expiresAt <= t) recentlyAuthorizedPorts.delete(port)
    }
  }

  function matchRequestHost(req: Request): MatchedPreviewHost | null {
    const rawHost = req.headers.get('host') ?? new URL(req.url).host
    return matchPreviewHost(rawHost, deps.mappings)
  }

  function isPortAllowed(port: number): boolean {
    if (!isValidPort(port) || port === deps.selfPort) return false
    if (deps.store.get(port)) return true
    const authUntil = recentlyAuthorizedPorts.get(port)
    if (authUntil && authUntil > now()) return true
    return deps.getEntries().some((entry) => entry.port === port && (entry.forwarded || entry.listening))
  }

  function resolveUpstreamHost(port: number): string {
    const entry = deps.getEntries().find((item) => item.port === port && item.listening)
    const bind = entry?.bindAddress?.trim()
    if (!bind || bind === '0.0.0.0' || bind === '::' || bind === '127.0.0.1') {
      return '127.0.0.1'
    }
    if (bind.includes(':')) return `[${bind.replace(/^\[|\]$/g, '')}]`
    return bind
  }

  function resolveRule(port: number): {
    protocol: PortProtocol
    rewriteHost: boolean
    publicAccess: boolean
  } {
    const saved = deps.store.get(port)
    return {
      protocol: saved?.protocol ?? 'http',
      rewriteHost: saved?.rewriteHost ?? true,
      publicAccess: saved?.visibility === 'public',
    }
  }

  function issueTicket(options: {
    port: number
    authSessionId: string | null
    requestHost: string
    requestProtocol: 'http' | 'https'
    nextPath?: string
    protocolOverride?: PortProtocol
  }): PortTicketResponse {
    if (!isValidPort(options.port) || options.port === deps.selfPort) {
      throw new Error('Invalid port')
    }
    pruneExpired()
    recentlyAuthorizedPorts.set(options.port, now() + RECENT_AUTH_PORT_TTL_MS)

    const rule = resolveRule(options.port)
    const protocol = options.protocolOverride ?? rule.protocol
    let ticket = ''

    if (deps.authRequired && !rule.publicAccess) {
      ticket = randomToken()
      if (tickets.size >= MAX_TICKETS) {
        const oldest = tickets.keys().next().value
        if (oldest) tickets.delete(oldest)
      }
      tickets.set(digest(ticket), {
        port: options.port,
        authSessionId: options.authSessionId,
        expiresAt: now() + TICKET_TTL_MS,
      })
    }

    return buildPreviewUrls({
      port: options.port,
      protocol,
      requestHost: options.requestHost,
      requestProtocol: options.requestProtocol,
      mappings: deps.mappings,
      ticket,
      nextPath: options.nextPath,
    })
  }

  function redeemTicket(rawTicket: string, port: number): string | null {
    pruneExpired()
    if (!rawTicket) return null
    const key = digest(rawTicket)
    const record = tickets.get(key)
    if (!record) return null
    tickets.delete(key)
    if (record.expiresAt <= now() || record.port !== port) return null
    if (!deps.isMainSessionValid(record.authSessionId)) return null

    const previewToken = randomToken()
    if (previewSessions.size >= MAX_PREVIEW_SESSIONS) {
      const oldest = previewSessions.keys().next().value
      if (oldest) previewSessions.delete(oldest)
    }
    previewSessions.set(digest(previewToken), {
      port,
      authSessionId: record.authSessionId,
      expiresAt: now() + PREVIEW_SESSION_TTL_MS,
    })
    return previewToken
  }

  function isPreviewAuthenticated(req: Request, port: number): boolean {
    if (!deps.authRequired) return true
    if (deps.store.get(port)?.visibility === 'public') return true
    pruneExpired()
    const token = parseCookies(req.headers.get('cookie')).get(PREVIEW_COOKIE_NAME)
    if (!token) return false
    const key = digest(token)
    const session = previewSessions.get(key)
    if (!session) return false
    if (session.port !== port || session.expiresAt <= now() || !deps.isMainSessionValid(session.authSessionId)) {
      previewSessions.delete(key)
      return false
    }
    return true
  }

  function buildPreviewCookie(token: string, isHttps: boolean): string {
    const maxAge = Math.floor(PREVIEW_SESSION_TTL_MS / 1000)
    const useSecure = isHttps || deps.secureCookie === true
    // Intentionally omit Domain= so the cookie stays Host-Only to <port>.<previewDomain>.
    // SameSite=None; Secure lets Dockview's cross-subdomain iframe send the cookie cleanly.
    return [
      `${PREVIEW_COOKIE_NAME}=${token}`,
      'Path=/',
      'HttpOnly',
      useSecure ? 'SameSite=None' : 'SameSite=Lax',
      `Max-Age=${maxAge}`,
      ...(useSecure ? ['Secure'] : []),
    ].join('; ')
  }

  function buildUpstreamHeaders(
    req: Request,
    matched: MatchedPreviewHost,
    externalProto: 'http' | 'https',
    rule: { protocol: PortProtocol; rewriteHost: boolean },
    clientIp: string | null
  ): Record<string, string> {
    const headers: Record<string, string> = {}
    const externalHost = matched.hostPort ? `${matched.hostname}:${matched.hostPort}` : matched.hostname
    const externalOrigin = `${externalProto}://${externalHost}`

    req.headers.forEach((value, key) => {
      const lower = key.toLowerCase()
      if (HOP_BY_HOP_HEADERS.has(lower)) return
      if (lower === 'cookie') {
        const cleaned = stripInternalCookies(value)
        if (cleaned) headers.cookie = cleaned
        return
      }
      if (lower === 'origin' && rule.rewriteHost && value.toLowerCase() === externalOrigin.toLowerCase()) {
        headers.origin = `${rule.protocol}://localhost:${matched.port}`
        return
      }
      headers[key] = value
    })

    headers.host = rule.rewriteHost ? `localhost:${matched.port}` : externalHost
    headers['x-forwarded-host'] = externalHost
    headers['x-forwarded-proto'] = externalProto
    if (clientIp) {
      const prior = req.headers.get('x-forwarded-for')
      headers['x-forwarded-for'] = prior ? `${prior}, ${clientIp}` : clientIp
    }
    return headers
  }

  async function handleRequest(
    req: Request,
    server: ProxyServerLike,
    clientIp: string | null
  ): Promise<Response | undefined | null> {
    const matched = matchRequestHost(req)
    if (!matched) return null

    const url = new URL(req.url)
    const externalProto = resolveRequestProtocol(req, deps.secureCookie === true)
    const externalHost = matched.hostPort ? `${matched.hostname}:${matched.hostPort}` : matched.hostname
    const externalOrigin = `${externalProto}://${externalHost}`

    if (matched.port === deps.selfPort) {
      return previewErrorPage(403, 'Port Blocked', 'Agentboard server port cannot be proxied.')
    }

    if (url.pathname === PREVIEW_AUTH_PATH) {
      const next = sanitizePreviewNextPath(url.searchParams.get('next'))
      if (!deps.authRequired) {
        return new Response(null, {
          status: 302,
          headers: { Location: next, 'Cache-Control': 'no-store' },
        })
      }
      const ticket = url.searchParams.get('ticket') ?? ''
      const previewToken = redeemTicket(ticket, matched.port)
      if (!previewToken) {
        return previewErrorPage(
          401,
          'Preview Link Expired',
          'This preview ticket is invalid or expired. Reopen the port from Agentboard.'
        )
      }
      return new Response(null, {
        status: 302,
        headers: {
          Location: next,
          'Set-Cookie': buildPreviewCookie(previewToken, externalProto === 'https'),
          'Cache-Control': 'no-store',
        },
      })
    }

    if (!isPreviewAuthenticated(req, matched.port)) {
      return previewErrorPage(
        401,
        'Authentication Required',
        'Open this port from Agentboard to establish a preview session.'
      )
    }

    const hasListeningEntry = deps
      .getEntries()
      .some((entry) => entry.port === matched.port && entry.listening)
    if (!isPortAllowed(matched.port) || !hasListeningEntry) {
      await maybeRefreshEntries()
    }

    if (!isPortAllowed(matched.port)) {
      return previewErrorPage(
        403,
        'Port Not Forwarded',
        `Port ${matched.port} is neither forwarded nor currently listening on this host.`
      )
    }

    const rule = resolveRule(matched.port)
    const upstreamHost = resolveUpstreamHost(matched.port)
    const upstreamHeaders = buildUpstreamHeaders(req, matched, externalProto, rule, clientIp)

    // WebSocket upgrade (Vite HMR, Next.js Fast Refresh, Storybook, etc.)
    if (req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
      const wsProto = rule.protocol === 'https' ? 'wss' : 'ws'
      const upstreamUrl = `${wsProto}://${upstreamHost}:${matched.port}${url.pathname}${url.search}`
      const protocolHeader = req.headers.get('sec-websocket-protocol') ?? ''
      const protocols = protocolHeader
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)

      const data: PortProxySocketData = {
        kind: 'port-proxy',
        port: matched.port,
        upstreamUrl,
        protocols,
        upstreamHeaders,
        upstreamSocket: null,
        pendingMessages: [],
      }

      const upgraded = server.upgrade(req, {
        data,
        ...(protocols.length > 0 ? { headers: { 'Sec-WebSocket-Protocol': protocols[0]! } } : {}),
      })
      if (upgraded) return undefined
      return new Response('WebSocket upgrade failed', { status: 400 })
    }

    // Disable Bun's 10s idle timeout so SSE / Vite HMR / long-polling work cleanly.
    if (typeof server.timeout === 'function') server.timeout(req, 0)

    const upstreamUrl = `${rule.protocol}://${upstreamHost}:${matched.port}${url.pathname}${url.search}`
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD'

    let upstreamRes: Response
    try {
      upstreamRes = await fetchImpl(upstreamUrl, {
        method: req.method,
        headers: upstreamHeaders,
        body: hasBody ? req.body : undefined,
        redirect: 'manual',
      })
    } catch {
      return previewErrorPage(
        502,
        `Port ${matched.port} Unreachable`,
        `Could not connect to ${upstreamHost}:${matched.port}. Make sure the local server is running.`
      )
    }

    const responseHeaders = new Headers()
    // Bun's fetch() transparently decompresses gzip/br/deflate/zstd bodies while
    // keeping the original Content-Encoding/Content-Length headers. Forwarding
    // those stale headers causes browsers to fail with ERR_CONTENT_DECODING_FAILED.
    const wasEncoded = upstreamRes.headers.has('content-encoding')
    upstreamRes.headers.forEach((value, key) => {
      const lower = key.toLowerCase()
      if (RESPONSE_HOP_BY_HOP_HEADERS.has(lower)) return
      if (wasEncoded && (lower === 'content-encoding' || lower === 'content-length')) return
      if (lower === 'location') {
        responseHeaders.append(key, rewriteUpstreamLocation(value, matched.port, externalOrigin))
        return
      }
      if (lower === 'content-security-policy') {
        const relaxed = relaxFrameAncestorsCsp(value)
        if (relaxed) responseHeaders.append(key, relaxed)
        return
      }
      responseHeaders.append(key, value)
    })

    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: responseHeaders,
    })
  }

  const websocket = {
    open(ws: ServerWebSocket<PortProxySocketData>) {
      const data = ws.data
      let upstream: WebSocket
      try {
        upstream = createUpstreamWebSocket(data.upstreamUrl, {
          ...(data.protocols.length > 0 ? { protocols: data.protocols } : {}),
          headers: data.upstreamHeaders,
        })
      } catch {
        ws.close(1011, 'Upstream WebSocket connect failed')
        return
      }
      upstream.binaryType = 'arraybuffer'
      data.upstreamSocket = upstream

      upstream.addEventListener('open', () => {
        for (const msg of data.pendingMessages) {
          try {
            upstream.send(msg)
          } catch {
            // ignore
          }
        }
        data.pendingMessages.length = 0
      })

      upstream.addEventListener('message', (event) => {
        try {
          if (typeof event.data === 'string') {
            ws.send(event.data)
          } else if (event.data instanceof ArrayBuffer) {
            ws.send(new Uint8Array(event.data))
          } else if (ArrayBuffer.isView(event.data)) {
            ws.send(new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength))
          }
        } catch {
          // client closed
        }
      })

      upstream.addEventListener('close', (event) => {
        data.upstreamSocket = null
        try {
          const code = event.code >= 1000 && event.code <= 4999 && event.code !== 1005 && event.code !== 1006
            ? event.code
            : 1000
          ws.close(code, event.reason)
        } catch {
          // already closed
        }
      })

      upstream.addEventListener('error', () => {
        try {
          ws.close(1011, 'Upstream WebSocket error')
        } catch {
          // already closed
        }
      })
    },
    message(ws: ServerWebSocket<PortProxySocketData>, message: string | BufferSource) {
      const upstream = ws.data.upstreamSocket
      const payload = typeof message === 'string'
        ? message
        : Buffer.from(
            message instanceof ArrayBuffer
              ? new Uint8Array(message)
              : new Uint8Array(message.buffer, message.byteOffset, message.byteLength)
          )
      if (!upstream || upstream.readyState === WebSocket.CONNECTING) {
        if (ws.data.pendingMessages.length < 64) {
          ws.data.pendingMessages.push(payload)
        }
        return
      }
      if (upstream.readyState === WebSocket.OPEN) {
        try {
          upstream.send(payload)
        } catch {
          // upstream closing
        }
      }
    },
    close(ws: ServerWebSocket<PortProxySocketData>, code?: number, reason?: string) {
      const upstream = ws.data.upstreamSocket
      ws.data.upstreamSocket = null
      ws.data.pendingMessages.length = 0
      if (upstream && (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING)) {
        try {
          const safeCode = code && code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006 ? code : 1000
          upstream.close(safeCode, reason)
        } catch {
          // ignore
        }
      }
    },
  }

  return {
    matchRequestHost,
    issueTicket,
    redeemTicket,
    isPreviewAuthenticated,
    handleRequest,
    websocket,
  }
}

export type PortForwardProxy = ReturnType<typeof createPortForwardProxy>

export function isPortProxySocketData(data: unknown): data is PortProxySocketData {
  return Boolean(data && typeof data === 'object' && (data as { kind?: unknown }).kind === 'port-proxy')
}

export function extractRequestHost(req: Request): string {
  const rawHost = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || req.headers.get('host')
  if (rawHost && splitHostHeader(rawHost)) return rawHost
  return new URL(req.url).host
}
