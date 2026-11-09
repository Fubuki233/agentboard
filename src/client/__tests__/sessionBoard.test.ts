import { describe, expect, test } from 'bun:test'
import type { Session } from '@shared/types'
import {
  BOARD_COLUMNS,
  canQuickReply,
  getBoardColumn,
  groupSessionsByColumn,
  groupSessionsByProject,
} from '../lib/sessionBoard'

function makeSession(overrides: Partial<Session> & { id: string }): Session {
  return {
    name: overrides.id,
    tmuxWindow: `win-${overrides.id}`,
    projectPath: '/work/alpha',
    status: 'waiting',
    lastActivity: '2026-11-09T10:00:00.000Z',
    createdAt: '2026-11-09T09:00:00.000Z',
    source: 'managed',
    ...overrides,
  }
}

describe('getBoardColumn', () => {
  test('permission maps to attention regardless of unread', () => {
    expect(getBoardColumn('permission', true)).toBe('attention')
    expect(getBoardColumn('permission', false)).toBe('attention')
  })

  test('working maps to running regardless of unread', () => {
    expect(getBoardColumn('working', true)).toBe('running')
    expect(getBoardColumn('working', false)).toBe('running')
  })

  test('waiting maps to review when unread, idle otherwise', () => {
    expect(getBoardColumn('waiting', true)).toBe('review')
    expect(getBoardColumn('waiting', false)).toBe('idle')
  })

  test('unknown maps to review when unread, idle otherwise', () => {
    expect(getBoardColumn('unknown', true)).toBe('review')
    expect(getBoardColumn('unknown', false)).toBe('idle')
  })
})

describe('groupSessionsByColumn', () => {
  test('every column key is present even when empty', () => {
    const groups = groupSessionsByColumn([], [])
    expect(Object.keys(groups).sort()).toEqual([...BOARD_COLUMNS].sort())
    for (const column of BOARD_COLUMNS) {
      expect(groups[column]).toEqual([])
    }
  })

  test('each session lands in exactly one column', () => {
    const sessions = [
      makeSession({ id: 'p', status: 'permission' }),
      makeSession({ id: 'w', status: 'working' }),
      makeSession({ id: 'r', status: 'waiting' }),
      makeSession({ id: 'i', status: 'unknown' }),
      makeSession({ id: 'u', status: 'waiting' }),
    ]
    const groups = groupSessionsByColumn(sessions, ['r', 'u'])

    const placed = BOARD_COLUMNS.flatMap((column) => groups[column].map((s) => s.id)).sort()
    expect(placed).toEqual(['i', 'p', 'r', 'u', 'w'].sort())
    expect(groups.attention.map((s) => s.id)).toEqual(['p'])
    expect(groups.running.map((s) => s.id)).toEqual(['w'])
    expect(groups.review.map((s) => s.id).sort()).toEqual(['r', 'u'].sort())
    expect(groups.idle.map((s) => s.id)).toEqual(['i'])
  })

  test('permission and working sessions are not affected by unread ids', () => {
    const sessions = [makeSession({ id: 'p', status: 'permission' }), makeSession({ id: 'w', status: 'working' })]
    const groups = groupSessionsByColumn(sessions, ['p', 'w'])
    expect(groups.attention.map((s) => s.id)).toEqual(['p'])
    expect(groups.running.map((s) => s.id)).toEqual(['w'])
    expect(groups.review).toEqual([])
  })

  test('each column is sorted by lastActivity, newest first', () => {
    const sessions = [
      makeSession({ id: 'old', status: 'waiting', lastActivity: '2026-11-09T08:00:00.000Z' }),
      makeSession({ id: 'new', status: 'waiting', lastActivity: '2026-11-09T12:00:00.000Z' }),
      makeSession({ id: 'mid', status: 'waiting', lastActivity: '2026-11-09T10:00:00.000Z' }),
      makeSession({ id: 'perm-a', status: 'permission', lastActivity: '2026-11-08T00:00:00.000Z' }),
      makeSession({ id: 'perm-b', status: 'permission', lastActivity: '2026-11-09T23:00:00.000Z' }),
    ]
    const groups = groupSessionsByColumn(sessions, [])
    expect(groups.idle.map((s) => s.id)).toEqual(['new', 'mid', 'old'])
    expect(groups.attention.map((s) => s.id)).toEqual(['perm-b', 'perm-a'])
  })

  test('sorting compares timestamps, not string order', () => {
    // Different offsets: string order would be wrong, instant order is right.
    const sessions = [
      makeSession({ id: 'a', status: 'working', lastActivity: '2026-11-09T09:00:00+05:00' }), // 04:00Z
      makeSession({ id: 'b', status: 'working', lastActivity: '2026-11-09T06:00:00Z' }),
    ]
    const groups = groupSessionsByColumn(sessions, [])
    expect(groups.running.map((s) => s.id)).toEqual(['b', 'a'])
  })

  test('does not mutate the input array order', () => {
    const sessions = [
      makeSession({ id: 'old', status: 'working', lastActivity: '2026-11-09T01:00:00.000Z' }),
      makeSession({ id: 'new', status: 'working', lastActivity: '2026-11-09T02:00:00.000Z' }),
    ]
    groupSessionsByColumn(sessions, [])
    expect(sessions.map((s) => s.id)).toEqual(['old', 'new'])
  })
})

describe('canQuickReply', () => {
  const approval = 'Running bash\nDo you want to proceed?\n> 1. Yes\n  2. No'

  test('true for a permission prompt on claude', () => {
    expect(canQuickReply(makeSession({ id: 's', status: 'permission', agentType: 'claude', activitySummary: approval }))).toBe(
      true
    )
  })

  test('true for a permission prompt on claude-rp', () => {
    expect(
      canQuickReply(makeSession({ id: 's', status: 'permission', agentType: 'claude-rp', activitySummary: approval }))
    ).toBe(true)
  })

  test('true for a permission prompt on codex', () => {
    expect(
      canQuickReply(
        makeSession({
          id: 's',
          status: 'permission',
          agentType: 'codex',
          activitySummary: 'Would you like to run the following command?',
        })
      )
    ).toBe(true)
  })

  test('true when remote is explicitly false', () => {
    expect(
      canQuickReply(
        makeSession({ id: 's', status: 'permission', agentType: 'claude', remote: false, activitySummary: approval })
      )
    ).toBe(true)
  })

  test('false for an open question', () => {
    expect(
      canQuickReply(
        makeSession({
          id: 's',
          status: 'permission',
          agentType: 'claude',
          activitySummary: 'Keep the old API or remove it?',
        })
      )
    ).toBe(false)
  })

  test('false for agentType pi', () => {
    expect(canQuickReply(makeSession({ id: 's', status: 'permission', agentType: 'pi', activitySummary: approval }))).toBe(
      false
    )
  })

  test('false when agentType is undefined', () => {
    expect(canQuickReply(makeSession({ id: 's', status: 'permission', activitySummary: approval }))).toBe(false)
  })

  test('false for remote sessions', () => {
    expect(
      canQuickReply(
        makeSession({ id: 's', status: 'permission', agentType: 'claude', remote: true, activitySummary: approval })
      )
    ).toBe(false)
  })

  test.each(['working', 'waiting', 'unknown'] as const)('false for non-permission status %s', (status) => {
    expect(canQuickReply(makeSession({ id: 's', status, agentType: 'claude', activitySummary: approval }))).toBe(false)
  })

  test('false when activitySummary is missing', () => {
    expect(canQuickReply(makeSession({ id: 's', status: 'permission', agentType: 'claude' }))).toBe(false)
  })
})

describe('groupSessionsByProject', () => {
  test('returns an empty list for no sessions', () => {
    expect(groupSessionsByProject([])).toEqual([])
  })

  test('groups by projectPath in first-seen order', () => {
    const sessions = [
      makeSession({ id: '1', projectPath: '/work/beta' }),
      makeSession({ id: '2', projectPath: '/work/alpha' }),
      makeSession({ id: '3', projectPath: '/work/beta' }),
      makeSession({ id: '4', projectPath: '/work/gamma' }),
      makeSession({ id: '5', projectPath: '/work/alpha' }),
    ]
    const groups = groupSessionsByProject(sessions)
    expect(groups.map((g) => g.project)).toEqual(['/work/beta', '/work/alpha', '/work/gamma'])
  })

  test('preserves session order inside each group', () => {
    const sessions = [
      makeSession({ id: '1', projectPath: '/work/beta' }),
      makeSession({ id: '2', projectPath: '/work/alpha' }),
      makeSession({ id: '3', projectPath: '/work/beta' }),
      makeSession({ id: '4', projectPath: '/work/alpha' }),
    ]
    const groups = groupSessionsByProject(sessions)
    expect(groups[0]?.sessions.map((s) => s.id)).toEqual(['1', '3'])
    expect(groups[1]?.sessions.map((s) => s.id)).toEqual(['2', '4'])
  })

  test('every session appears in exactly one group', () => {
    const sessions = [
      makeSession({ id: '1', projectPath: '/a' }),
      makeSession({ id: '2', projectPath: '/b' }),
      makeSession({ id: '3', projectPath: '/a' }),
    ]
    const ids = groupSessionsByProject(sessions).flatMap((g) => g.sessions.map((s) => s.id))
    expect(ids.sort()).toEqual(['1', '2', '3'])
  })
})
