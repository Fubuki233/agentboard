import { describe, expect, test, afterEach } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { initDatabase } from '../db'

/**
 * Case 8: initDatabase on temp file -> PRAGMA journal_mode returns 'wal'; :memory: still works
 * Case 9: db.transaction commits all writes on success; on throw nothing persists and error propagates
 */

describe('db.wal and db.transaction', () => {
  let tempFile: string

  afterEach(() => {
    if (tempFile && fs.existsSync(tempFile)) {
      fs.rmSync(tempFile, { force: true })
    }
  })

  test('case 8a: initDatabase on temp file sets PRAGMA journal_mode to wal', () => {
    tempFile = path.join(os.tmpdir(), `test-${Date.now()}.db`)

    try {
      const db = initDatabase({ path: tempFile })

      // Query the journal mode
      const result = db.db.query('PRAGMA journal_mode').all() as Array<{ journal_mode: string }>

      expect(result).toHaveLength(1)
      expect(result[0]?.journal_mode?.toLowerCase()).toBe('wal')
    } finally {
      // Cleanup
      if (fs.existsSync(tempFile)) {
        fs.rmSync(tempFile, { force: true })
      }
      // Clean up WAL files
      const walFile = `${tempFile}-wal`
      const shm = `${tempFile}-shm`
      if (fs.existsSync(walFile)) fs.rmSync(walFile, { force: true })
      if (fs.existsSync(shm)) fs.rmSync(shm, { force: true })
    }
  })

  test('case 8b: initDatabase with :memory: still works', () => {
    const db = initDatabase({ path: ':memory:' })

    // Should be able to query and use the in-memory database
    expect(db.db).toBeDefined()

    // :memory: databases don't use WAL
    const result = db.db.query('PRAGMA journal_mode').all() as Array<{ journal_mode: string }>
    expect(result).toHaveLength(1)
    // :memory: should use delete or something else, not wal
    expect(result[0]?.journal_mode?.toLowerCase()).not.toBe('wal')
  })

  test('case 9a: db.transaction commits all writes on success', () => {
    const db = initDatabase({ path: ':memory:' })

    // Prepare a session record
    const sessionRecord = {
      sessionId: 'test-session',
      logFilePath: '/tmp/test.log',
      projectPath: '/tmp/project',
      slug: null as string | null,
      agentType: 'claude' as const,
      displayName: 'Test',
      createdAt: new Date().toISOString(),
      lastActivityAt: new Date().toISOString(),
      lastUserMessage: null,
      currentWindow: null,
      isPinned: false,
      lastResumeError: null,
      wakeStartedAt: null,
      lastKnownLogSize: null,
      isCodexExec: false,
      launchCommand: null,
    }

    try {
      // Use transaction to insert
      db.transaction(() => {
        db.insertSession(sessionRecord)
        return true
      })

      // Verify the session was committed
      const retrieved = db.getSessionById('test-session')
      expect(retrieved).toBeDefined()
      expect(retrieved?.sessionId).toBe('test-session')
      expect(retrieved?.displayName).toBe('Test')
    } catch (error) {
      throw new Error(`Transaction failed: ${error}`)
    }
  })

  test('case 9b: db.transaction rollback on throw - no writes persist', () => {
    const db = initDatabase({ path: ':memory:' })

    const sessionRecord = {
      sessionId: 'rollback-test',
      logFilePath: '/tmp/rollback.log',
      projectPath: '/tmp/project',
      slug: null as string | null,
      agentType: 'claude' as const,
      displayName: 'Rollback Test',
      createdAt: new Date().toISOString(),
      lastActivityAt: new Date().toISOString(),
      lastUserMessage: null,
      currentWindow: null,
      isPinned: false,
      lastResumeError: null,
      wakeStartedAt: null,
      lastKnownLogSize: null,
      isCodexExec: false,
      launchCommand: null,
    }

    let caughtError: Error | null = null
    try {
      db.transaction(() => {
        db.insertSession(sessionRecord)
        // Throw to trigger rollback
        throw new Error('Intentional rollback')
      })
    } catch (error) {
      caughtError = error as Error
    }

    // Error should propagate
    expect(caughtError).toBeDefined()
    expect(caughtError?.message).toBe('Intentional rollback')

    // Session should NOT be persisted
    const retrieved = db.getSessionById('rollback-test')
    expect(retrieved).toBeNull()
  })

  test('nested db.transaction joins the outer transaction and returns its value', () => {
    const db = initDatabase({ path: ':memory:' })
    const value = db.transaction(() => db.transaction(() => 42))
    expect(value).toBe(42)
    expect(db.db.inTransaction).toBe(false)
  })

  test('case 9c: db.transaction propagates error from fn', () => {
    const db = initDatabase({ path: ':memory:' })

    const testError = new Error('Test error from transaction')

    try {
      db.transaction(() => {
        throw testError
      })
      // Should not reach here
      expect(true).toBe(false)
    } catch (error) {
      expect(error).toBe(testError)
    }
  })
})
