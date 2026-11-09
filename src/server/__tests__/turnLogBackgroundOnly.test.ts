import { describe, expect, test } from 'bun:test'
import type { Session } from '../../shared/types'
import type { TurnSnapshot } from '../turnCompletionTracker'
import { TurnLogStatus } from '../turnLogStatus'

const NOW = 1_700_000_000_000

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: 's1',
    name: 's1',
    tmuxWindow: 'agentboard:1',
    projectPath: '/tmp/project',
    status: 'working',
    lastActivity: '2026-11-09T10:00:00.000Z',
    createdAt: '2026-11-09T09:00:00.000Z',
    source: 'managed',
    ...overrides,
  }
}

/** A tracker whose every session has a log, and whose turn snapshot is fixed. */
function trackerWith(turn: TurnSnapshot | null, hasLog = true) {
  return new TurnLogStatus({
    logPath: () => (hasLog ? '/logs/session.jsonl' : null),
    turn: () => turn,
  })
}

describe('TurnLogStatus.backgroundOnly', () => {
  test('a closed turn with background work is background only', () => {
    const tracker = trackerWith({ open: false, writtenAt: NOW })
    expect(tracker.backgroundOnly(session({ backgroundWork: true }))).toBe(true)
  })

  test('an open turn is never background only, even with background work', () => {
    const tracker = trackerWith({ open: true, writtenAt: NOW })
    expect(tracker.backgroundOnly(session({ backgroundWork: true }))).toBe(false)
  })

  test('a closed turn without background work is not background only', () => {
    const tracker = trackerWith({ open: false, writtenAt: NOW })
    expect(tracker.backgroundOnly(session({ backgroundWork: false }))).toBe(false)
    expect(tracker.backgroundOnly(session({ backgroundWork: undefined }))).toBe(false)
  })

  test('with no log the session flag is kept, true when set', () => {
    const tracker = trackerWith(null, false)
    expect(tracker.backgroundOnly(session({ backgroundOnly: true }))).toBe(true)
  })

  test('with no log the session flag is kept, false when unset', () => {
    const tracker = trackerWith(null, false)
    expect(tracker.backgroundOnly(session())).toBe(false)
    expect(tracker.backgroundOnly(session({ backgroundOnly: false }))).toBe(false)
  })

  test('with a log but no turn snapshot the session flag is kept', () => {
    const tracker = trackerWith(null, true)
    expect(tracker.backgroundOnly(session({ backgroundOnly: true }))).toBe(true)
    expect(tracker.backgroundOnly(session({ backgroundOnly: false }))).toBe(false)
  })
})

describe('TurnLogStatus.apply', () => {
  test('returns the same object when nothing changed', () => {
    const tracker = trackerWith({ open: false, writtenAt: NOW })
    const input = session({ status: 'waiting', backgroundWork: false, backgroundOnly: false })
    const [output] = tracker.apply([input], NOW)
    expect(output).toBe(input)
  })

  test('returns a new object when backgroundOnly changed and the status stayed the same', () => {
    const tracker = trackerWith({ open: false, writtenAt: NOW })
    const input = session({ status: 'working', backgroundWork: true, backgroundOnly: false })
    const [output] = tracker.apply([input], NOW)
    expect(output).not.toBe(input)
    expect(output!.status).toBe('working')
    expect(output!.backgroundOnly).toBe(true)
  })

  test('a session without a log is returned as the same object', () => {
    const tracker = trackerWith(null, false)
    const input = session({ status: 'waiting' })
    const [output] = tracker.apply([input], NOW)
    expect(output).toBe(input)
  })
})
