import { describe, expect, test } from 'bun:test'
import type { Session } from '@shared/types'
import { getBoardColumn, groupSessionsByColumn } from '../lib/sessionBoard'

function makeSession(id: string, status: Session['status'], backgroundOnly?: boolean): Session {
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

describe('getBoardColumn with background work', () => {
  test('permission stays in attention regardless of unread or background work', () => {
    expect(getBoardColumn('permission', false)).toBe('attention')
    expect(getBoardColumn('permission', true, true)).toBe('attention')
    expect(getBoardColumn('permission', true, false)).toBe('attention')
  })

  test('working, unread, background only goes to review', () => {
    expect(getBoardColumn('working', true, true)).toBe('review')
  })

  test('working, read, background only stays in running', () => {
    expect(getBoardColumn('working', false, true)).toBe('running')
  })

  test('working, unread, in the foreground stays in running', () => {
    expect(getBoardColumn('working', true, false)).toBe('running')
  })

  test('working with the flag omitted behaves as foreground work', () => {
    expect(getBoardColumn('working', true)).toBe('running')
  })

  test('waiting follows unread: review when unread, idle otherwise', () => {
    expect(getBoardColumn('waiting', true)).toBe('review')
    expect(getBoardColumn('waiting', false)).toBe('idle')
  })

  test('waiting ignores the background flag', () => {
    expect(getBoardColumn('waiting', false, true)).toBe('idle')
  })
})

describe('groupSessionsByColumn with background work', () => {
  test('uses each session backgroundOnly flag', () => {
    const sessions = [
      makeSession('bg-unread', 'working', true),
      makeSession('bg-read', 'working', true),
      makeSession('fg-unread', 'working', false),
    ]
    // bg-read has been read, so it is not in the unread list.
    const groups = groupSessionsByColumn(sessions, ['bg-unread', 'fg-unread'])
    expect(groups.review.map((session) => session.id)).toEqual(['bg-unread'])
    expect(groups.running.map((session) => session.id).sort()).toEqual(['bg-read', 'fg-unread'])
  })

  test('a session without the flag is treated as foreground', () => {
    const groups = groupSessionsByColumn([makeSession('s', 'working')], ['s'])
    expect(groups.running.map((session) => session.id)).toEqual(['s'])
    expect(groups.review).toEqual([])
  })
})
