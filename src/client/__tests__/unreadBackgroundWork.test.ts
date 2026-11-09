import { describe, expect, test } from 'bun:test'
import type { Session } from '@shared/types'
import { nextUnreadSessionIds } from '../utils/unreadSessions'

function session(id: string, status: Session['status'], backgroundOnly = false): Session {
  return {
    id,
    name: id,
    tmuxWindow: `agentboard:${id}`,
    projectPath: '/tmp/project',
    status,
    lastActivity: '2026-11-09T10:00:00.000Z',
    createdAt: '2026-11-09T09:00:00.000Z',
    source: 'managed',
    backgroundOnly,
  }
}

describe('nextUnreadSessionIds', () => {
  test('a foreground working session clears its unread mark', () => {
    const previous = [session('s', 'waiting')]
    const next = [session('s', 'working', false)]
    expect(nextUnreadSessionIds(['s'], previous, next, null)).toEqual([])
  })

  test('working to waiting marks the session unread when it is not viewed', () => {
    const previous = [session('s', 'working')]
    const next = [session('s', 'waiting')]
    expect(nextUnreadSessionIds([], previous, next, null)).toEqual(['s'])
  })

  test('working to waiting does not mark the session that is being viewed', () => {
    const previous = [session('s', 'working')]
    const next = [session('s', 'waiting')]
    expect(nextUnreadSessionIds([], previous, next, 's')).toEqual([])
  })

  test('a turn ending with background work marks the session unread when not viewed', () => {
    const previous = [session('s', 'working', false)]
    const next = [session('s', 'working', true)]
    expect(nextUnreadSessionIds([], previous, next, null)).toEqual(['s'])
  })

  test('a turn ending with background work does not mark the viewed session', () => {
    const previous = [session('s', 'working', false)]
    const next = [session('s', 'working', true)]
    expect(nextUnreadSessionIds([], previous, next, 's')).toEqual([])
  })

  test('background work that was already flagged does not re-mark after being read', () => {
    const previous = [session('s', 'working', true)]
    const next = [session('s', 'working', true)]
    expect(nextUnreadSessionIds([], previous, next, null)).toEqual([])
  })

  test('a background-only session stays unread when nothing changes', () => {
    const unread = ['s']
    const previous = [session('s', 'working', true)]
    const next = [session('s', 'working', true)]
    const result = nextUnreadSessionIds(unread, previous, next, null)
    expect(result).toEqual(['s'])
    expect(result).toBe(unread)
  })

  test('background-only work that becomes foreground running clears the mark', () => {
    const previous = [session('s', 'working', true)]
    const next = [session('s', 'working', false)]
    expect(nextUnreadSessionIds(['s'], previous, next, null)).toEqual([])
  })

  test('an ordinary working to waiting transition still marks the session unread', () => {
    const previous = [session('s', 'working', false)]
    const next = [session('s', 'waiting', false)]
    expect(nextUnreadSessionIds([], previous, next, null)).toEqual(['s'])
  })

  test('background-only work moving to waiting marks the session unread when not viewed', () => {
    const previous = [session('s', 'working', true)]
    const next = [session('s', 'waiting', false)]
    expect(nextUnreadSessionIds([], previous, next, null)).toEqual(['s'])
  })
})
