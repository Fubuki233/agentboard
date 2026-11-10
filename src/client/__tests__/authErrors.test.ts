import { afterEach, describe, expect, test } from 'bun:test'
import { AuthRequestError, isCredentialRejection, login } from '../lib/auth'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

function mockFetchResponse(body: unknown, status: number) {
  globalThis.fetch = (async () => Response.json(body, { status })) as unknown as typeof fetch
}

async function captureLoginError(): Promise<unknown> {
  try {
    await login({ username: 'operator', password: 'secret' })
  } catch (error) {
    return error
  }
  throw new Error('Expected login to reject')
}

describe('login() error mapping', () => {
  test('a 401 rejects with AuthRequestError carrying status 401', async () => {
    mockFetchResponse({ error: 'Invalid username or password.' }, 401)
    const error = await captureLoginError()
    expect(error).toBeInstanceOf(AuthRequestError)
    expect(error).toBeInstanceOf(Error)
    expect((error as AuthRequestError).status).toBe(401)
    expect((error as Error).message).toBe('Invalid username or password.')
  })

  test('a 429 rejects with AuthRequestError carrying status 429', async () => {
    mockFetchResponse({ error: 'Too many login attempts. Try again later.' }, 429)
    const error = await captureLoginError()
    expect(error).toBeInstanceOf(AuthRequestError)
    expect((error as AuthRequestError).status).toBe(429)
  })

  test('a 5xx rejects with AuthRequestError carrying the server status', async () => {
    mockFetchResponse({ error: 'Internal error' }, 503)
    const error = await captureLoginError()
    expect(error).toBeInstanceOf(AuthRequestError)
    expect((error as AuthRequestError).status).toBe(503)
  })

  test('a 5xx with a non-JSON body still rejects with AuthRequestError', async () => {
    globalThis.fetch = (async () => new Response('<html>bad gateway</html>', { status: 502 })) as unknown as typeof fetch
    const error = await captureLoginError()
    expect(error).toBeInstanceOf(AuthRequestError)
    expect((error as AuthRequestError).status).toBe(502)
  })

  test('a network failure propagates as-is, not as AuthRequestError', async () => {
    const networkError = new TypeError('fetch failed')
    globalThis.fetch = (async () => {
      throw networkError
    }) as unknown as typeof fetch
    const error = await captureLoginError()
    expect(error).toBe(networkError)
    expect(error).not.toBeInstanceOf(AuthRequestError)
  })
})

describe('isCredentialRejection', () => {
  test('is true only for AuthRequestError with status 401', () => {
    expect(isCredentialRejection(new AuthRequestError('nope', 401))).toBe(true)
  })

  test.each([
    ['429', new AuthRequestError('slow down', 429)],
    ['500', new AuthRequestError('boom', 500)],
    ['503', new AuthRequestError('unavailable', 503)],
    ['null status', new AuthRequestError('unknown', null)],
  ])('is false for AuthRequestError with status %s', (_label, error) => {
    expect(isCredentialRejection(error)).toBe(false)
  })

  test('is false for network errors and plain errors', () => {
    expect(isCredentialRejection(new TypeError('fetch failed'))).toBe(false)
    expect(isCredentialRejection(new Error('Invalid username or password.'))).toBe(false)
  })

  test('is false for non-error values', () => {
    expect(isCredentialRejection(undefined)).toBe(false)
    expect(isCredentialRejection(null)).toBe(false)
    expect(isCredentialRejection('401')).toBe(false)
    expect(isCredentialRejection({ status: 401 })).toBe(false)
  })
})

describe('AuthRequestError', () => {
  test('exposes its status and message', () => {
    const error = new AuthRequestError('Too many login attempts.', 429)
    expect(error.message).toBe('Too many login attempts.')
    expect(error.status).toBe(429)
  })
})
