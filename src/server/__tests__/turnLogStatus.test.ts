import { describe, expect, test } from 'bun:test'
import { resolveTurnStatus, TurnLogStatus, STALE_TURN_MS } from '../turnLogStatus'
import type { Session } from '../../shared/types'

describe('resolveTurnStatus', () => {
  test('returns pane status when turn is null', () => {
    expect(resolveTurnStatus('working', null, Date.now())).toBe('working')
    expect(resolveTurnStatus('waiting', null, Date.now())).toBe('waiting')
    expect(resolveTurnStatus('permission', null, Date.now())).toBe('permission')
  })

  test('returns waiting when turn is closed', () => {
    const now = Date.now()
    expect(resolveTurnStatus('working', { open: false, writtenAt: now }, now)).toBe('waiting')
    expect(resolveTurnStatus('permission', { open: false, writtenAt: now }, now)).toBe('waiting')
  })

  test('returns permission status when pane is permission and turn is open', () => {
    const now = Date.now()
    expect(resolveTurnStatus('permission', { open: true, writtenAt: now }, now)).toBe('permission')
  })

  test('returns working when turn is open and recent', () => {
    const now = Date.now()
    const recentWrite = now - 1000 // 1 second ago
    expect(resolveTurnStatus('waiting', { open: true, writtenAt: recentWrite }, now)).toBe('working')
  })

  test('returns pane status when turn is open but stale', () => {
    const now = Date.now()
    const staleWrite = now - STALE_TURN_MS - 1000 // Just past the stale threshold
    expect(resolveTurnStatus('waiting', { open: true, writtenAt: staleWrite }, now)).toBe('waiting')
    expect(resolveTurnStatus('permission', { open: true, writtenAt: staleWrite }, now)).toBe('permission')
  })

  test('returns working at the boundary of STALE_TURN_MS', () => {
    const now = Date.now()
    const boundaryWrite = now - STALE_TURN_MS + 1000 // Just before stale
    expect(resolveTurnStatus('waiting', { open: true, writtenAt: boundaryWrite }, now)).toBe('working')
  })
})

describe('TurnLogStatus', () => {
  const baseSession: Session = {
    id: 'session-1',
    name: 'session 1',
    tmuxWindow: 'window:0',
    projectPath: '/tmp/project',
    status: 'waiting',
    lastActivity: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    source: 'managed',
  }

  test('returns unchanged session when no log path', () => {
    const tracker = new TurnLogStatus({
      logPath: () => null,
      turn: () => null,
    })

    const sessions = [baseSession]
    const result = tracker.apply(sessions)
    expect(result).toHaveLength(1)
    expect(result[0]).toBe(sessions[0]) // Session unchanged
  })

  test('updates status when turn is closed', () => {
    const now = Date.now()
    const tracker = new TurnLogStatus({
      logPath: (session) => session.id === baseSession.id ? '/tmp/log' : null,
      turn: () => ({ open: false, writtenAt: now }),
    })

    const result = tracker.apply([baseSession], now)
    expect(result).toHaveLength(1)
    expect(result[0]?.status).toBe('waiting')
  })

  test('updates status to working when turn is open and recent', () => {
    const now = Date.now()
    const tracker = new TurnLogStatus({
      logPath: (session) => session.id === baseSession.id ? '/tmp/log' : null,
      turn: () => ({ open: true, writtenAt: now - 1000 }),
    })

    const sessions = [{ ...baseSession, status: 'waiting' as const }]
    const result = tracker.apply(sessions, now)
    expect(result[0]?.status).toBe('working')
  })

  test('preserves permission status when turn is open', () => {
    const now = Date.now()
    const tracker = new TurnLogStatus({
      logPath: (session) => session.id === baseSession.id ? '/tmp/log' : null,
      turn: () => ({ open: true, writtenAt: now - 1000 }),
    })

    const sessions = [{ ...baseSession, status: 'permission' as const }]
    const result = tracker.apply(sessions, now)
    expect(result[0]?.status).toBe('permission')
  })

  test('returns same session object when status unchanged', () => {
    const now = Date.now()
    const tracker = new TurnLogStatus({
      logPath: (session) => session.id === baseSession.id ? '/tmp/log' : null,
      turn: () => ({ open: true, writtenAt: now - 1000 }),
    })

    const sessions = [{ ...baseSession, status: 'working' as const }]
    const result = tracker.apply(sessions, now)
    expect(result[0]).toBe(sessions[0]) // Same object when status unchanged
  })

  test('creates new session object when status changes', () => {
    const now = Date.now()
    const tracker = new TurnLogStatus({
      logPath: (session) => session.id === baseSession.id ? '/tmp/log' : null,
      turn: () => ({ open: false, writtenAt: now }),
    })

    const sessions = [{ ...baseSession, status: 'working' as const }]
    const result = tracker.apply(sessions, now)
    expect(result[0]).not.toBe(sessions[0]) // Different object when status changes
    expect(result[0]?.status).toBe('waiting')
  })

  test('forgets pane status when session is removed from list', () => {
    const now = Date.now()
    const tracker = new TurnLogStatus({
      logPath: (session) => `/tmp/${session.id}`,
      turn: () => ({ open: true, writtenAt: now - 1000 }),
    })

    const session1 = { ...baseSession, id: 'session-1' }
    const session2 = { ...baseSession, id: 'session-2', status: 'waiting' as const }

    tracker.apply([session1, session2], now)

    // Apply with only session-1; session-2's pane status should be forgotten
    const result = tracker.apply([session1], now)
    expect(result).toHaveLength(1)

    // Re-apply with session-2; it should use its original status, not remembered state
    const reapply = tracker.apply([session2], now)
    expect(reapply[0]?.status).toBe('working') // From the fresh turn marker
  })

  test('resolve uses recorded pane status across calls', () => {
    const now = Date.now()
    const tracker = new TurnLogStatus({
      logPath: (session) => session.id === baseSession.id ? '/tmp/log' : null,
      turn: () => ({ open: true, writtenAt: now - 1000 }),
    })

    const sessions = [{ ...baseSession, status: 'waiting' as const }]
    tracker.apply(sessions, now)

    // Resolve with different pane status should use the recorded one
    const resolved = tracker.resolve({ ...baseSession, status: 'permission' as const }, now)
    expect(resolved).toBe('working') // Uses recorded 'waiting' from apply
  })

  test('resolve returns pane status when no log path', () => {
    const tracker = new TurnLogStatus({
      logPath: () => null,
      turn: () => null,
    })

    const resolved = tracker.resolve({ ...baseSession, status: 'permission' as const })
    expect(resolved).toBe('permission')
  })

  test('handles multiple sessions with different log statuses', () => {
    const now = Date.now()
    const session1 = { ...baseSession, id: 'session-1', status: 'working' as const }
    const session2 = { ...baseSession, id: 'session-2', status: 'waiting' as const }

    const tracker = new TurnLogStatus({
      logPath: (session) => session.id === session1.id ? '/tmp/log1' : session.id === session2.id ? '/tmp/log2' : null,
      turn: (logPath) => {
        if (logPath === '/tmp/log1') return { open: false, writtenAt: now }
        if (logPath === '/tmp/log2') return { open: true, writtenAt: now - 1000 }
        return null
      },
    })

    const result = tracker.apply([session1, session2], now)
    expect(result[0]?.id).toBe('session-1')
    expect(result[0]?.status).toBe('waiting') // Closed turn
    expect(result[1]?.id).toBe('session-2')
    expect(result[1]?.status).toBe('working') // Open, recent turn
  })
})

describe('TurnLogStatus with the agent report', () => {
  const session: Session = {
    id: 'session-1', name: 's', tmuxWindow: 'w:0', projectPath: '/tmp/p', status: 'working',
    lastActivity: new Date().toISOString(), createdAt: new Date().toISOString(), source: 'managed',
  }
  const openTurn = () => ({ open: true, writtenAt: Date.now() })

  test('an open dialog is permission even when the pane saw nothing', () => {
    const tracker = new TurnLogStatus({ logPath: () => '/tmp/log', turn: openTurn, awaitingUser: () => true })
    expect(tracker.apply([session])[0]?.status).toBe('permission')
  })

  test('prompt-like text the agent does not report is not permission', () => {
    const tracker = new TurnLogStatus({ logPath: () => '/tmp/log', turn: openTurn, awaitingUser: () => false })
    expect(tracker.apply([{ ...session, status: 'permission' }])[0]?.status).toBe('working')
  })

  test('without a report the pane still decides', () => {
    const tracker = new TurnLogStatus({ logPath: () => '/tmp/log', turn: openTurn, awaitingUser: () => undefined })
    expect(tracker.apply([{ ...session, status: 'permission' }])[0]?.status).toBe('permission')
  })

  test('sessions without a turn log follow the report too', () => {
    const tracker = new TurnLogStatus({ logPath: () => null, turn: () => null, awaitingUser: () => true })
    expect(tracker.apply([{ ...session, status: 'waiting' }])[0]?.status).toBe('permission')
  })

  test('a later poll picks up the report without a new pane capture', () => {
    let awaiting: boolean | undefined = false
    const tracker = new TurnLogStatus({ logPath: () => '/tmp/log', turn: openTurn, awaitingUser: () => awaiting })
    tracker.apply([session])
    awaiting = true
    expect(tracker.resolve(session)).toBe('permission')
  })
})

