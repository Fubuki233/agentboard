import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { Database } from 'bun:sqlite'
import { AuthManager, type AuthManagerOptions } from '../auth'
import { createSqliteAuthSessionStore, type AuthSessionStore, type StoredAuthSession } from '../authSessionStore'

const TEST_HASH = '$argon2id$v=19$m=65536,t=2,p=1$test$test'
const PASSWORD = 'correct horse'
const TTL_MS = 60_000

function digest(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function requestWith(cookie: string | null): Request {
  return new Request('http://localhost:4040/api/sessions', {
    headers: cookie ? { cookie } : {},
  })
}

function makeAuth(options: AuthManagerOptions & { sessionStore?: AuthSessionStore }) {
  return new AuthManager({
    username: 'agentboard',
    passwordHash: TEST_HASH,
    sessionTtlMs: TTL_MS,
    verifyPassword: async (password) => password === PASSWORD,
    ...options,
  })
}

async function loginToken(auth: AuthManager): Promise<string> {
  const result = await auth.login('agentboard', PASSWORD, 'client')
  if (!result.ok) throw new Error('Expected successful login')
  return result.token
}

function cookieFor(auth: AuthManager, token: string): string {
  return auth.sessionCookie(token).split(';')[0] ?? ''
}

function storedIds(db: Database): string[] {
  return (db.query('SELECT id FROM auth_sessions ORDER BY rowid').all() as Array<{ id: string }>).map(
    (row) => row.id,
  )
}

function counter(prefix: string): () => string {
  let next = 0
  return () => `${prefix}-${next++}`
}

describe('AuthManager session persistence', () => {
  test('a token issued by one instance authenticates on a new instance sharing the store', async () => {
    const db = new Database(':memory:')
    const store = createSqliteAuthSessionStore(db)
    const first = makeAuth({ sessionStore: store, randomToken: () => 'restart-token' })
    const token = await loginToken(first)

    const restarted = makeAuth({ sessionStore: createSqliteAuthSessionStore(db) })
    const identity = restarted.authenticate(requestWith(cookieFor(first, token)))
    expect(identity.authenticated).toBe(true)
    expect(identity.username).toBe('agentboard')
    expect(restarted.isSessionValid(identity.sessionId)).toBe(true)
  })

  test('a token issued without a store does not survive a restart', async () => {
    const first = makeAuth({ randomToken: () => 'volatile-token' })
    const token = await loginToken(first)
    const restarted = makeAuth({})
    expect(restarted.authenticate(requestWith(cookieFor(first, token))).authenticated).toBe(false)
  })

  test('login saves the hashed token id, username and expiry', async () => {
    const db = new Database(':memory:')
    const now = 1_000_000
    const auth = makeAuth({
      sessionStore: createSqliteAuthSessionStore(db),
      now: () => now,
      randomToken: () => 'saved-token',
    })
    await loginToken(auth)
    expect(db.query('SELECT id, username, expires_at FROM auth_sessions').all()).toEqual([
      { id: digest('saved-token'), username: 'agentboard', expires_at: now + TTL_MS },
    ])
  })

  test('login calls save with the stored session shape', async () => {
    const saved: StoredAuthSession[] = []
    const recorder: AuthSessionStore = {
      load: () => [],
      save: (session) => {
        saved.push(session)
      },
      delete: () => {},
    }
    const auth = makeAuth({ sessionStore: recorder, now: () => 5_000, randomToken: () => 'recorded' })
    await loginToken(auth)
    expect(saved).toEqual([{ id: digest('recorded'), username: 'agentboard', expiresAt: 5_000 + TTL_MS }])
  })

  test('a restarted instance loads only sessions that have not expired', async () => {
    const db = new Database(':memory:')
    let now = 1_000
    const first = makeAuth({
      sessionStore: createSqliteAuthSessionStore(db),
      now: () => now,
      sessionTtlMs: 500,
      randomToken: counter('exp'),
    })
    const expiring = await loginToken(first)
    now = 1_200
    const later = await loginToken(first)

    now = 1_600
    const restarted = makeAuth({ sessionStore: createSqliteAuthSessionStore(db), now: () => now, sessionTtlMs: 500 })
    expect(restarted.authenticate(requestWith(cookieFor(first, expiring))).authenticated).toBe(false)
    expect(restarted.authenticate(requestWith(cookieFor(first, later))).authenticated).toBe(true)
  })

  test('the constructor deletes expired rows it loads', async () => {
    const db = new Database(':memory:')
    const store = createSqliteAuthSessionStore(db)
    store.save({ id: 'stale', username: 'agentboard', expiresAt: 100 })
    makeAuth({ sessionStore: store, now: () => 200 })
    expect(storedIds(db)).toEqual([])
  })

  test('expiry found during authenticate deletes the stored row', async () => {
    const db = new Database(':memory:')
    let now = 1_000
    const auth = makeAuth({
      sessionStore: createSqliteAuthSessionStore(db),
      now: () => now,
      sessionTtlMs: 500,
      randomToken: () => 'short-lived',
    })
    const token = await loginToken(auth)
    expect(storedIds(db)).toEqual([digest(token)])

    now = 1_501
    expect(auth.authenticate(requestWith(cookieFor(auth, token))).authenticated).toBe(false)
    expect(storedIds(db)).toEqual([])
  })

  test('expiry found during isSessionValid deletes the stored row', async () => {
    const db = new Database(':memory:')
    let now = 1_000
    const auth = makeAuth({
      sessionStore: createSqliteAuthSessionStore(db),
      now: () => now,
      sessionTtlMs: 500,
      randomToken: () => 'valid-check',
    })
    await loginToken(auth)
    now = 1_501
    expect(auth.isSessionValid(digest('valid-check'))).toBe(false)
    expect(storedIds(db)).toEqual([])
  })

  test('logout deletes the stored row and the token stops working after restart', async () => {
    const db = new Database(':memory:')
    const auth = makeAuth({ sessionStore: createSqliteAuthSessionStore(db), randomToken: () => 'logout-me' })
    const token = await loginToken(auth)
    auth.logout(requestWith(cookieFor(auth, token)))
    expect(storedIds(db)).toEqual([])

    const restarted = makeAuth({ sessionStore: createSqliteAuthSessionStore(db) })
    expect(restarted.authenticate(requestWith(cookieFor(auth, token))).authenticated).toBe(false)
  })

  test('logout without a session cookie deletes nothing', async () => {
    const db = new Database(':memory:')
    const auth = makeAuth({ sessionStore: createSqliteAuthSessionStore(db), randomToken: () => 'keeper' })
    await loginToken(auth)
    auth.logout(requestWith(null))
    expect(storedIds(db)).toEqual([digest('keeper')])
  })

  test('evicting the oldest session past MAX_SESSIONS deletes its stored row', async () => {
    const db = new Database(':memory:')
    const auth = makeAuth({ sessionStore: createSqliteAuthSessionStore(db), randomToken: counter('evict') })
    for (let index = 0; index < 65; index += 1) {
      await loginToken(auth)
    }
    const ids = storedIds(db)
    expect(ids).toHaveLength(64)
    expect(ids).not.toContain(digest('evict-0'))
    expect(ids).toContain(digest('evict-64'))
  })

  test('a throwing store does not break login, authenticate, or logout', async () => {
    const broken: AuthSessionStore = {
      load: () => {
        throw new Error('disk gone')
      },
      save: () => {
        throw new Error('disk gone')
      },
      delete: () => {
        throw new Error('disk gone')
      },
    }
    let auth: AuthManager | undefined
    expect(() => {
      auth = makeAuth({ sessionStore: broken, randomToken: () => 'resilient' })
    }).not.toThrow()
    if (!auth) throw new Error('constructor failed')

    const token = await loginToken(auth)
    expect(auth.authenticate(requestWith(cookieFor(auth, token))).authenticated).toBe(true)
    expect(() => auth!.logout(requestWith(cookieFor(auth!, token)))).not.toThrow()
  })
})
