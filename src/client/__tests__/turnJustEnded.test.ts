import { describe, expect, test } from 'bun:test'
import type { Session } from '@shared/types'
import { turnJustEnded } from '../utils/unreadSessions'

function session(status: Session['status'], backgroundOnly = false): Session {
  return {
    id: 's',
    name: 's',
    tmuxWindow: 'agentboard:s',
    projectPath: '/tmp/project',
    status,
    lastActivity: '2026-11-09T10:00:00.000Z',
    createdAt: '2026-11-09T09:00:00.000Z',
    source: 'managed',
    backgroundOnly,
  }
}

describe('turnJustEnded', () => {
  test('working to waiting is a finished turn', () => {
    expect(turnJustEnded(session('working'), session('waiting'))).toBe(true)
  })

  test('no previous session is not a finished turn', () => {
    expect(turnJustEnded(undefined, session('waiting'))).toBe(false)
  })

  test('waiting to waiting is not a finished turn', () => {
    expect(turnJustEnded(session('waiting'), session('waiting'))).toBe(false)
  })

  test('working to working is not a finished turn', () => {
    expect(turnJustEnded(session('working'), session('working'))).toBe(false)
  })

  test('working to permission is not a finished turn', () => {
    expect(turnJustEnded(session('working'), session('permission'))).toBe(false)
  })

  test('a working turn that leaves only background work counts as ended', () => {
    expect(turnJustEnded(session('working', false), session('working', true))).toBe(true)
  })

  test('background work that was already flagged does not end again', () => {
    expect(turnJustEnded(session('working', true), session('working', true))).toBe(false)
  })

  test('a background flag set while not working does not count', () => {
    expect(turnJustEnded(session('waiting', false), session('waiting', true))).toBe(false)
  })
})
