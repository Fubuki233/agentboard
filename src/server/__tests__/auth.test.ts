import { describe, expect, test } from 'bun:test'
import { AuthManager, isLoopbackHostname, isSupportedPasswordHash } from '../auth'

const TEST_HASH = '$argon2id$v=19$m=65536,t=2,p=1$test$test'

function request(
  url = 'http://localhost:4040/api/sessions',
  headers: Record<string, string> = {},
): Request {
  return new Request(url, { headers })
}

describe('AuthManager', () => {
  test('allows local deployments without authentication', () => {
    const auth = new AuthManager({ bindHostname: '127.0.0.1' })
    expect(auth.required).toBe(false)
    expect(auth.authenticate(request()).authenticated).toBe(true)
    expect(() => auth.assertSafeDeployment('127.0.0.1')).not.toThrow()
  })

  test('fails closed for unsafe network bindings', () => {
    const disabled = new AuthManager({ bindHostname: '0.0.0.0' })
    expect(() => disabled.assertSafeDeployment('0.0.0.0')).toThrow('without authentication')

    const missingHosts = new AuthManager({
      bindHostname: '0.0.0.0',
      passwordHash: TEST_HASH,
      verifyPassword: async () => true,
    })
    expect(() => missingHosts.assertSafeDeployment('0.0.0.0')).toThrow('AGENTBOARD_ALLOWED_HOSTS')

    const configured = new AuthManager({
      bindHostname: '0.0.0.0',
      passwordHash: TEST_HASH,
      allowedHosts: ['console.example.com'],
      verifyPassword: async () => true,
    })
    expect(() => configured.assertSafeDeployment('0.0.0.0')).not.toThrow()

    const proxiedWithoutAuth = new AuthManager({
      bindHostname: '127.0.0.1',
      allowedHosts: ['console.example.com'],
    })
    expect(() => proxiedWithoutAuth.assertSafeDeployment('127.0.0.1')).toThrow(
      'external AGENTBOARD_ALLOWED_HOSTS',
    )
  })

  test('validates Host and Origin independently', () => {
    const auth = new AuthManager({
      bindHostname: '0.0.0.0',
      passwordHash: TEST_HASH,
      allowedHosts: ['console.example.com'],
      allowedOrigins: ['https://console.example.com'],
      verifyPassword: async () => true,
    })
    expect(auth.isHostAllowed(request('https://console.example.com/api/health'))).toBe(true)
    expect(auth.isHostAllowed(request('https://evil.example/api/health'))).toBe(false)
    expect(auth.isOriginAllowed(request('https://console.example.com/api/auth/login', {
      origin: 'https://console.example.com',
    }))).toBe(true)
    expect(auth.isOriginAllowed(request('https://console.example.com/api/auth/login', {
      origin: 'https://evil.example',
    }))).toBe(false)
  })

  test('creates, authenticates, and revokes a session', async () => {
    const auth = new AuthManager({
      username: 'operator',
      passwordHash: TEST_HASH,
      secureCookie: true,
      randomToken: () => 'session-token',
      verifyPassword: async (password) => password === 'correct horse',
    })
    const result = await auth.login('operator', 'correct horse', '127.0.0.1')
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('Expected successful login')

    const cookie = auth.sessionCookie(result.token)
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('SameSite=Strict')
    expect(cookie).toContain('Secure')
    const identity = auth.authenticate(request(undefined, {
      cookie: cookie.split(';')[0] ?? '',
    }))
    expect(identity.authenticated).toBe(true)
    expect(identity.username).toBe('operator')

    auth.logout(request(undefined, { cookie: cookie.split(';')[0] ?? '' }))
    expect(auth.isSessionValid(identity.sessionId)).toBe(false)
  })

  test('expires sessions server-side', async () => {
    let now = 1_000
    const auth = new AuthManager({
      passwordHash: TEST_HASH,
      sessionTtlMs: 500,
      now: () => now,
      randomToken: () => 'expiring-token',
      verifyPassword: async () => true,
    })
    const result = await auth.login('agentboard', 'password', 'client')
    if (!result.ok) throw new Error('Expected successful login')
    const cookie = auth.sessionCookie(result.token).split(';')[0] ?? ''
    expect(auth.authenticate(request(undefined, { cookie })).authenticated).toBe(true)
    now = 1_501
    expect(auth.authenticate(request(undefined, { cookie })).authenticated).toBe(false)
  })

  test('rate limits repeated failures and still verifies unknown users', async () => {
    let verificationCount = 0
    const auth = new AuthManager({
      passwordHash: TEST_HASH,
      verifyPassword: async () => {
        verificationCount += 1
        return false
      },
    })
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const result = await auth.login('unknown', 'wrong', 'client')
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.status).toBe(401)
    }
    const limited = await auth.login('unknown', 'wrong', 'client')
    expect(limited.ok).toBe(false)
    if (!limited.ok) expect(limited.status).toBe(429)
    expect(verificationCount).toBe(5)
  })
})

describe('auth helpers', () => {
  test('recognizes loopback hostnames and supported password hashes', () => {
    expect(isLoopbackHostname('localhost')).toBe(true)
    expect(isLoopbackHostname('127.0.0.42')).toBe(true)
    expect(isLoopbackHostname('::1')).toBe(true)
    expect(isLoopbackHostname('0.0.0.0')).toBe(false)
    expect(isSupportedPasswordHash('$argon2id$example')).toBe(true)
    expect(isSupportedPasswordHash('$2b$example')).toBe(true)
    expect(isSupportedPasswordHash('plaintext')).toBe(false)
  })
})
