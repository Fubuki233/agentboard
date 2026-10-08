import { describe, expect, test } from 'bun:test'
import { initDatabase } from '../db'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

describe('database slot support', () => {
  function withTempDb(fn: (db: ReturnType<typeof initDatabase>, dbPath: string) => void) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentboard-test-'))
    const dbPath = path.join(tmpDir, 'test.db')
    try {
      const db = initDatabase({ path: dbPath })
      fn(db, dbPath)
      db.db.close()
    } finally {
      // WAL mode leaves -wal/-shm sidecars next to the DB file.
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  test('insertSession without slot stores null', () => {
    withTempDb((db) => {
      const session = {
        sessionId: 'test-session',
        logFilePath: '/tmp/test.jsonl',
        projectPath: '/tmp/project',
        slug: null as string | null,
        agentType: 'claude' as const,
        displayName: 'test',
        createdAt: new Date().toISOString(),
        lastActivityAt: new Date().toISOString(),
        lastUserMessage: null,
        currentWindow: 'agentboard:0',
        isPinned: false,
        lastResumeError: null,
        wakeStartedAt: null,
        lastKnownLogSize: null,
        isCodexExec: false,
        launchCommand: null,
        slot: undefined,
      }

      db.insertSession(session)
      const retrieved = db.getSessionById('test-session')
      expect(retrieved?.slot).toBeNull()
    })
  })

  test('updateSession with slot persists the slot', () => {
    withTempDb((db) => {
      const sessionId = 'test-session'
      const session = {
        sessionId,
        logFilePath: '/tmp/test.jsonl',
        projectPath: '/tmp/project',
        slug: null as string | null,
        agentType: 'claude' as const,
        displayName: 'test',
        createdAt: new Date().toISOString(),
        lastActivityAt: new Date().toISOString(),
        lastUserMessage: null,
        currentWindow: 'agentboard:0',
        isPinned: false,
        lastResumeError: null,
        wakeStartedAt: null,
        lastKnownLogSize: null,
        isCodexExec: false,
        launchCommand: null,
      }

      db.insertSession(session)
      db.updateSession(sessionId, { slot: 's12345678' })
      const retrieved = db.getSessionById(sessionId)
      expect(retrieved?.slot).toBe('s12345678')
    })
  })

  test('clearSlot resets slot to null', () => {
    withTempDb((db) => {
      const sessionId = 'test-session'
      const session = {
        sessionId,
        logFilePath: '/tmp/test.jsonl',
        projectPath: '/tmp/project',
        slug: null as string | null,
        agentType: 'claude' as const,
        displayName: 'test',
        createdAt: new Date().toISOString(),
        lastActivityAt: new Date().toISOString(),
        lastUserMessage: null,
        currentWindow: 'agentboard:0',
        isPinned: false,
        lastResumeError: null,
        wakeStartedAt: null,
        lastKnownLogSize: null,
        isCodexExec: false,
        launchCommand: null,
        slot: 's12345678',
      }

      db.insertSession(session)
      let retrieved = db.getSessionById(sessionId)
      expect(retrieved?.slot).toBe('s12345678')

      db.clearSlot('s12345678')
      retrieved = db.getSessionById(sessionId)
      expect(retrieved?.slot).toBeNull()
    })
  })

  test('claimCurrentWindow accepts slot in extraPatch', () => {
    withTempDb((db) => {
      const sessionId = 'test-session'
      const window = 'agentboard:1'
      const session = {
        sessionId,
        logFilePath: '/tmp/test.jsonl',
        projectPath: '/tmp/project',
        slug: null as string | null,
        agentType: 'claude' as const,
        displayName: 'test',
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

      db.insertSession(session)
      db.claimCurrentWindow(sessionId, window, { slot: 's12345678' })
      const retrieved = db.getSessionById(sessionId)
      expect(retrieved?.currentWindow).toBe(window)
      expect(retrieved?.slot).toBe('s12345678')
    })
  })

  test('slot column persists across database reopening', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentboard-test-'))
    const dbPath = path.join(tmpDir, 'test.db')
    try {
      // Create and close database
      {
        const db = initDatabase({ path: dbPath })
        const sessionId = 'test-session'
        const session = {
          sessionId,
          logFilePath: '/tmp/test.jsonl',
          projectPath: '/tmp/project',
          slug: null as string | null,
          agentType: 'claude' as const,
          displayName: 'test',
          createdAt: new Date().toISOString(),
          lastActivityAt: new Date().toISOString(),
          lastUserMessage: null,
          currentWindow: 'agentboard:0',
          isPinned: false,
          lastResumeError: null,
          wakeStartedAt: null,
          lastKnownLogSize: null,
          isCodexExec: false,
          launchCommand: null,
          slot: 's12345678',
        }

        db.insertSession(session)
        db.db.close()
      }

      // Reopen database
      {
        const db = initDatabase({ path: dbPath })
        const retrieved = db.getSessionById('test-session')
        expect(retrieved?.slot).toBe('s12345678')
        db.db.close()
      }
    } finally {
      // WAL mode leaves -wal/-shm sidecars next to the DB file.
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('migration is idempotent - reopening does not error on column creation', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentboard-test-'))
    const dbPath = path.join(tmpDir, 'test.db')
    try {
      // First initialization
      {
        const db = initDatabase({ path: dbPath })
        db.db.close()
      }

      // Second initialization - should not error
      expect(() => {
        const db = initDatabase({ path: dbPath })
        db.db.close()
      }).not.toThrow()
    } finally {
      // WAL mode leaves -wal/-shm sidecars next to the DB file.
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('multiple sessions with different slots', () => {
    withTempDb((db) => {
      const now = new Date().toISOString()

      const makeSession = (id: string, slot: string | undefined) => ({
        sessionId: id,
        logFilePath: `/tmp/${id}.jsonl`,
        projectPath: '/tmp/project',
        slug: null as string | null,
        agentType: 'claude' as const,
        displayName: id,
        createdAt: now,
        lastActivityAt: now,
        lastUserMessage: null,
        currentWindow: null,
        isPinned: false,
        lastResumeError: null,
        wakeStartedAt: null,
        lastKnownLogSize: null,
        isCodexExec: false,
        launchCommand: null,
        slot,
      })

      db.insertSession(makeSession('session-1', 's11111111'))
      db.insertSession(makeSession('session-2', 's22222222'))
      db.insertSession(makeSession('session-3', undefined))

      const s1 = db.getSessionById('session-1')
      const s2 = db.getSessionById('session-2')
      const s3 = db.getSessionById('session-3')

      expect(s1?.slot).toBe('s11111111')
      expect(s2?.slot).toBe('s22222222')
      expect(s3?.slot).toBeNull()
    })
  })
})
