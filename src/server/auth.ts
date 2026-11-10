import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'
import type { AuthSessionStore } from './authSessionStore'

const COOKIE_NAME = 'agentboard_session'
const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000
const LOGIN_WINDOW_MS = 15 * 60 * 1000
const MAX_LOGIN_FAILURES = 5
const MAX_TRACKED_CLIENTS = 10_000
const MAX_SESSIONS = 64

interface SessionRecord {
  username: string
  expiresAt: number
}

interface LoginAttempts {
  failures: number
  windowStartedAt: number
}

export interface AuthManagerOptions {
  username?: string
  passwordHash?: string
  sessionTtlMs?: number
  secureCookie?: boolean
  allowedHosts?: string[]
  allowedOrigins?: string[]
  bindHostname?: string
  now?: () => number
  randomToken?: () => string
  verifyPassword?: (password: string, hash: string) => Promise<boolean>
  /** Persists sessions so they outlive a restart. */
  sessionStore?: AuthSessionStore
}

export interface AuthIdentity {
  authenticated: boolean
  username?: string
  sessionId: string | null
}

export type LoginResult =
  | { ok: true; token: string; username: string }
  | { ok: false; status: 401; error: string }
  | { ok: false; status: 429; error: string; retryAfterSeconds: number }

function tokenDigest(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftHash = createHash('sha256').update(left).digest()
  const rightHash = createHash('sha256').update(right).digest()
  return timingSafeEqual(leftHash, rightHash)
}

function parseCookies(header: string | null): Map<string, string> {
  const cookies = new Map<string, string>()
  if (!header) return cookies
  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 1) continue
    const name = part.slice(0, separator).trim()
    const value = part.slice(separator + 1).trim()
    if (name) cookies.set(name, value)
  }
  return cookies
}

function normalizeHostname(value: string): string | null {
  const trimmed = value.trim().toLowerCase().replace(/\.$/, '')
  if (!trimmed) return null
  if (isIP(trimmed)) return trimmed
  try {
    return new URL(`http://${trimmed}`).hostname.toLowerCase().replace(/^\[|\]$/g, '')
  } catch {
    return null
  }
}

function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.origin.toLowerCase()
  } catch {
    return null
  }
}

export function isLoopbackHostname(value: string): boolean {
  const hostname = normalizeHostname(value)
  if (!hostname) return false
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '::1' ||
    hostname.startsWith('127.')
  )
}

export function isSupportedPasswordHash(hash: string): boolean {
  return /^\$(argon2id|2[aby])\$/.test(hash)
}

export class AuthManager {
  readonly required: boolean
  readonly username: string
  private readonly passwordHash: string
  private readonly sessionTtlMs: number
  private readonly secureCookie: boolean
  private readonly explicitAllowedHosts: string[]
  private readonly allowedHosts = new Set<string>()
  private readonly allowedOrigins = new Set<string>()
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly attempts = new Map<string, LoginAttempts>()
  private readonly now: () => number
  private readonly randomToken: () => string
  private readonly verifyPassword: (password: string, hash: string) => Promise<boolean>
  private readonly store: AuthSessionStore | null

  constructor(options: AuthManagerOptions = {}) {
    this.username = options.username?.trim() || 'agentboard'
    this.passwordHash = options.passwordHash?.trim() || ''
    this.required = this.passwordHash.length > 0
    this.sessionTtlMs = options.sessionTtlMs && options.sessionTtlMs > 0
      ? options.sessionTtlMs
      : DEFAULT_SESSION_TTL_MS
    this.secureCookie = options.secureCookie === true
    this.now = options.now ?? Date.now
    this.randomToken = options.randomToken ?? (() => randomBytes(32).toString('base64url'))
    this.verifyPassword = options.verifyPassword ?? ((password, hash) => Bun.password.verify(password, hash))
    this.store = options.sessionStore ?? null

    if (this.required && !isSupportedPasswordHash(this.passwordHash)) {
      throw new Error(
        'AGENTBOARD_AUTH_PASSWORD_HASH must be an Argon2id or bcrypt hash; plaintext passwords are not accepted.',
      )
    }

    if (this.required && this.store) {
      try {
        for (const stored of this.store.load(this.now())) {
          this.sessions.set(stored.id, { username: stored.username, expiresAt: stored.expiresAt })
        }
      } catch {
        // A broken store only costs persistence; sign-in keeps working in memory.
      }
    }

    this.explicitAllowedHosts = options.allowedHosts ?? []
    for (const hostname of ['localhost', '127.0.0.1', '::1', options.bindHostname ?? '']) {
      this.addAllowedHost(hostname)
    }
    for (const hostname of this.explicitAllowedHosts) this.addAllowedHost(hostname)
    for (const origin of options.allowedOrigins ?? []) {
      const normalized = normalizeOrigin(origin)
      if (normalized) this.allowedOrigins.add(normalized)
    }
  }

  assertSafeDeployment(bindHostname: string): void {
    const exposesAdditionalHost = this.explicitAllowedHosts.some(
      (hostname) => !isLoopbackHostname(hostname),
    )
    if (exposesAdditionalHost && !this.required) {
      throw new Error(
        'Refusing external AGENTBOARD_ALLOWED_HOSTS without authentication.',
      )
    }
    if (isLoopbackHostname(bindHostname)) return
    if (!this.required) {
      throw new Error(
        'Refusing non-loopback binding without authentication. Set AGENTBOARD_AUTH_PASSWORD_HASH first.',
      )
    }
    if (this.explicitAllowedHosts.length === 0) {
      throw new Error(
        'Refusing non-loopback binding without AGENTBOARD_ALLOWED_HOSTS.',
      )
    }
  }

  addAllowedHost(value: string): void {
    const hostname = normalizeHostname(value)
    if (hostname && hostname !== '0.0.0.0' && hostname !== '::') {
      this.allowedHosts.add(hostname)
    }
  }

  isHostAllowed(request: Request): boolean {
    const rawHost = request.headers.get('host') ?? new URL(request.url).host
    const hostname = normalizeHostname(rawHost)
    return hostname !== null && this.allowedHosts.has(hostname)
  }

  isHostAllowedValue(hostname: string): boolean {
    const normalized = normalizeHostname(hostname)
    return normalized !== null && this.allowedHosts.has(normalized)
  }

  isOriginAllowed(request: Request): boolean {
    const origin = normalizeOrigin(request.headers.get('origin') ?? '')
    if (!origin) return false
    if (this.allowedOrigins.size > 0) return this.allowedOrigins.has(origin)

    const requestUrl = new URL(request.url)
    const host = request.headers.get('host') ?? requestUrl.host
    const expectedOrigin = normalizeOrigin(`${requestUrl.protocol}//${host}`)
    return expectedOrigin !== null && origin === expectedOrigin
  }

  authenticate(request: Request): AuthIdentity {
    if (!this.required) {
      return { authenticated: true, username: this.username, sessionId: null }
    }
    const token = parseCookies(request.headers.get('cookie')).get(COOKIE_NAME)
    if (!token) return { authenticated: false, sessionId: null }
    const sessionId = tokenDigest(token)
    const session = this.sessions.get(sessionId)
    if (!session) return { authenticated: false, sessionId: null }
    if (session.expiresAt <= this.now()) {
      this.forget(sessionId)
      return { authenticated: false, sessionId: null }
    }
    return { authenticated: true, username: session.username, sessionId }
  }

  isSessionValid(sessionId: string | null): boolean {
    if (!this.required) return true
    if (!sessionId) return false
    const session = this.sessions.get(sessionId)
    if (!session || session.expiresAt <= this.now()) {
      if (session) this.forget(sessionId)
      return false
    }
    return true
  }

  async login(username: string, password: string, clientKey: string): Promise<LoginResult> {
    if (!this.required) {
      return { ok: true, token: '', username: this.username }
    }

    const now = this.now()
    if (this.attempts.size >= 1_000) {
      for (const [key, attempt] of this.attempts) {
        if (now - attempt.windowStartedAt >= LOGIN_WINDOW_MS) this.attempts.delete(key)
      }
      if (this.attempts.size >= MAX_TRACKED_CLIENTS) {
        const oldestKey = this.attempts.keys().next().value
        if (oldestKey) this.attempts.delete(oldestKey)
      }
    }
    const prior = this.attempts.get(clientKey)
    if (prior && now - prior.windowStartedAt < LOGIN_WINDOW_MS && prior.failures >= MAX_LOGIN_FAILURES) {
      return {
        ok: false,
        status: 429,
        error: 'Too many login attempts. Try again later.',
        retryAfterSeconds: Math.max(1, Math.ceil((LOGIN_WINDOW_MS - (now - prior.windowStartedAt)) / 1000)),
      }
    }

    let passwordMatches = false
    try {
      passwordMatches = await this.verifyPassword(password, this.passwordHash)
    } catch {
      passwordMatches = false
    }
    const usernameMatches = constantTimeEqual(username, this.username)
    if (!usernameMatches || !passwordMatches) {
      const active = prior && now - prior.windowStartedAt < LOGIN_WINDOW_MS
        ? prior
        : { failures: 0, windowStartedAt: now }
      active.failures += 1
      this.attempts.set(clientKey, active)
      return { ok: false, status: 401, error: 'Invalid username or password.' }
    }

    this.attempts.delete(clientKey)
    const token = this.randomToken()
    if (this.sessions.size >= MAX_SESSIONS) {
      const oldestSessionId = this.sessions.keys().next().value
      if (oldestSessionId) this.forget(oldestSessionId)
    }
    const session = { id: tokenDigest(token), username: this.username, expiresAt: now + this.sessionTtlMs }
    this.sessions.set(session.id, { username: session.username, expiresAt: session.expiresAt })
    this.persist(() => this.store?.save(session))
    return { ok: true, token, username: this.username }
  }

  logout(request: Request): string | null {
    const identity = this.authenticate(request)
    if (identity.sessionId) this.forget(identity.sessionId)
    return identity.sessionId
  }

  private forget(sessionId: string): void {
    this.sessions.delete(sessionId)
    this.persist(() => this.store?.delete(sessionId))
  }

  private persist(write: () => void): void {
    try {
      write()
    } catch {
      // Persistence is best effort; the in-memory session stays authoritative.
    }
  }

  sessionCookie(token: string): string {
    const maxAge = Math.max(1, Math.floor(this.sessionTtlMs / 1000))
    return [
      `${COOKIE_NAME}=${token}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Strict',
      `Max-Age=${maxAge}`,
      ...(this.secureCookie ? ['Secure'] : []),
    ].join('; ')
  }

  clearSessionCookie(): string {
    return [
      `${COOKIE_NAME}=`,
      'Path=/',
      'HttpOnly',
      'SameSite=Strict',
      'Max-Age=0',
      ...(this.secureCookie ? ['Secure'] : []),
    ].join('; ')
  }
}
