import { afterEach, describe, expect, test } from 'bun:test'
import { getAuthStatus, login, logout } from '../lib/auth'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('auth API client', () => {
  test('loads authentication status without caching', async () => {
    let captured: RequestInit | undefined
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      captured = init
      return Response.json({ required: true, authenticated: false })
    }) as unknown as typeof fetch

    expect(await getAuthStatus()).toEqual({ required: true, authenticated: false })
    expect(captured?.cache).toBe('no-store')
    expect(captured?.credentials).toBe('same-origin')
  })

  test('posts login credentials and returns the session status', async () => {
    let captured: RequestInit | undefined
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      captured = init
      return Response.json({ required: true, authenticated: true, username: 'operator' })
    }) as unknown as typeof fetch

    const status = await login({ username: 'operator', password: 'secret' })
    expect(status.authenticated).toBe(true)
    expect(captured?.method).toBe('POST')
    expect(JSON.parse(String(captured?.body))).toEqual({
      username: 'operator',
      password: 'secret',
    })
  })

  test('surfaces server errors and tolerates an already-expired logout', async () => {
    globalThis.fetch = (async () => Response.json(
      { error: 'Invalid username or password.' },
      { status: 401 },
    )) as unknown as typeof fetch
    await expect(login({ username: 'operator', password: 'wrong' })).rejects.toThrow(
      'Invalid username or password.',
    )
    await expect(logout()).resolves.toBeUndefined()
  })
})
