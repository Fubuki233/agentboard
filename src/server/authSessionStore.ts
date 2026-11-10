/**
 * authSessionStore.ts - Keeps sign-in sessions in SQLite so a restart or
 * redeploy does not sign every browser out. Only the SHA-256 digest of each
 * token is stored, never the token itself.
 */
import type { Database } from 'bun:sqlite'

export interface StoredAuthSession {
  /** sha256 hex digest of the session token. */
  id: string
  username: string
  expiresAt: number
}

export interface AuthSessionStore {
  /** Unexpired sessions; expired rows are deleted on the way. */
  load: (now: number) => StoredAuthSession[]
  save: (session: StoredAuthSession) => void
  delete: (id: string) => void
}

const CREATE_SQL = `
CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
`

export function createSqliteAuthSessionStore(db: Database): AuthSessionStore {
  db.exec(CREATE_SQL)
  const deleteExpired = db.prepare('DELETE FROM auth_sessions WHERE expires_at <= $now')
  const selectLive = db.prepare('SELECT id, username, expires_at FROM auth_sessions WHERE expires_at > $now')
  const upsert = db.prepare(
    'INSERT OR REPLACE INTO auth_sessions (id, username, expires_at) VALUES ($id, $username, $expiresAt)'
  )
  const remove = db.prepare('DELETE FROM auth_sessions WHERE id = $id')

  return {
    load(now) {
      deleteExpired.run({ $now: now })
      const rows = selectLive.all({ $now: now }) as Array<{ id: string; username: string; expires_at: number }>
      return rows.map((row) => ({ id: row.id, username: row.username, expiresAt: row.expires_at }))
    },
    save(session) {
      upsert.run({ $id: session.id, $username: session.username, $expiresAt: session.expiresAt })
    },
    delete(id) {
      remove.run({ $id: id })
    },
  }
}
