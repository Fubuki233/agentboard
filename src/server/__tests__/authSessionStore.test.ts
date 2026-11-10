import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createSqliteAuthSessionStore, type StoredAuthSession } from '../authSessionStore'

function session(overrides: Partial<StoredAuthSession> = {}): StoredAuthSession {
  return { id: 'a'.repeat(64), username: 'agentboard', expiresAt: 10_000, ...overrides }
}

function rowCount(db: Database): number {
  return (db.query('SELECT COUNT(*) AS n FROM auth_sessions').get() as { n: number }).n
}

describe('createSqliteAuthSessionStore', () => {
  test('creates the auth_sessions table with the contract columns', () => {
    const db = new Database(':memory:')
    createSqliteAuthSessionStore(db)
    const columns = db.query('PRAGMA table_info(auth_sessions)').all() as Array<{
      name: string
      type: string
      pk: number
      notnull: number
    }>
    expect(columns.map((column) => column.name)).toEqual(['id', 'username', 'expires_at'])
    expect(columns.find((column) => column.name === 'id')?.pk).toBe(1)
    expect(columns.find((column) => column.name === 'username')?.notnull).toBe(1)
    expect(columns.find((column) => column.name === 'expires_at')?.notnull).toBe(1)
  })

  test('creating the store twice on the same database is harmless', () => {
    const db = new Database(':memory:')
    const first = createSqliteAuthSessionStore(db)
    first.save(session())
    expect(() => createSqliteAuthSessionStore(db)).not.toThrow()
    expect(createSqliteAuthSessionStore(db).load(0)).toEqual([session()])
  })

  test('load returns an empty list for an empty table', () => {
    const store = createSqliteAuthSessionStore(new Database(':memory:'))
    expect(store.load(0)).toEqual([])
  })

  test('save then load round-trips id, username and expiresAt', () => {
    const store = createSqliteAuthSessionStore(new Database(':memory:'))
    store.save(session({ id: 'b'.repeat(64), username: 'operator', expiresAt: 5_000 }))
    expect(store.load(1_000)).toEqual([
      { id: 'b'.repeat(64), username: 'operator', expiresAt: 5_000 },
    ])
  })

  test('save is an upsert keyed by id', () => {
    const db = new Database(':memory:')
    const store = createSqliteAuthSessionStore(db)
    store.save(session({ username: 'first', expiresAt: 5_000 }))
    store.save(session({ username: 'second', expiresAt: 9_000 }))
    expect(rowCount(db)).toBe(1)
    expect(store.load(0)).toEqual([session({ username: 'second', expiresAt: 9_000 })])
  })

  test('load only returns rows whose expiresAt is strictly after now', () => {
    const store = createSqliteAuthSessionStore(new Database(':memory:'))
    store.save(session({ id: 'expired', expiresAt: 1_000 }))
    store.save(session({ id: 'boundary', expiresAt: 2_000 }))
    store.save(session({ id: 'live', expiresAt: 3_000 }))
    expect(store.load(2_000).map((row) => row.id)).toEqual(['live'])
  })

  test('load deletes expired rows from the table', () => {
    const db = new Database(':memory:')
    const store = createSqliteAuthSessionStore(db)
    store.save(session({ id: 'expired', expiresAt: 1_000 }))
    store.save(session({ id: 'live', expiresAt: 3_000 }))
    store.load(2_000)
    expect(rowCount(db)).toBe(1)
    expect(db.query('SELECT id FROM auth_sessions').all()).toEqual([{ id: 'live' }])
  })

  test('delete removes only the named row', () => {
    const db = new Database(':memory:')
    const store = createSqliteAuthSessionStore(db)
    store.save(session({ id: 'one' }))
    store.save(session({ id: 'two' }))
    store.delete('one')
    expect(db.query('SELECT id FROM auth_sessions').all()).toEqual([{ id: 'two' }])
  })

  test('delete of an unknown id is a no-op', () => {
    const store = createSqliteAuthSessionStore(new Database(':memory:'))
    store.save(session({ id: 'keep' }))
    expect(() => store.delete('missing')).not.toThrow()
    expect(store.load(0).map((row) => row.id)).toEqual(['keep'])
  })

  test('rows written through one store instance are visible to another on the same database', () => {
    const db = new Database(':memory:')
    createSqliteAuthSessionStore(db).save(session({ id: 'restart' }))
    expect(createSqliteAuthSessionStore(db).load(0).map((row) => row.id)).toEqual(['restart'])
  })
})
