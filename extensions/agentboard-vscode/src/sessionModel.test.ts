import { describe, expect, test } from 'bun:test'
import {
  completedSessions,
  groupSessions,
  groupSessionsByWorkspace,
  projectName,
  resolveActiveSessionTarget,
  resolveDormantSessionTarget,
  workspaceIconColor,
  workspaceIconColors,
} from './sessionModel'
import type { AgentSession, Session, SessionStatus } from './types'

function makeSession(id: string, status: SessionStatus, lastActivity: string): Session {
  return {
    id,
    name: id,
    tmuxWindow: `agentboard:${id}`,
    projectPath: `/workspace/${id}`,
    status,
    lastActivity,
    createdAt: lastActivity,
    source: 'managed',
  }
}

describe('session model', () => {
  test('groups attention states first and sorts each group by recent activity', () => {
    const groups = groupSessions([
      makeSession('waiting', 'waiting', '2026-08-30T01:00:00Z'),
      makeSession('working-old', 'working', '2026-08-30T00:00:00Z'),
      makeSession('permission', 'permission', '2026-08-30T01:00:00Z'),
      makeSession('working-new', 'working', '2026-08-30T02:00:00Z'),
    ])

    expect(groups.map((group) => group.status)).toEqual(['permission', 'working', 'waiting'])
    expect(groups[1]?.sessions.map((session) => session.id)).toEqual(['working-new', 'working-old'])
  })

  test('gets a stable project name from Unix and Windows paths', () => {
    expect(projectName('/workspace/agentboard/')).toBe('agentboard')
    expect(projectName('C:\\work\\agentboard')).toBe('agentboard')
  })

  test('groups working sessions under their project paths without changing activity order', () => {
    const first = makeSession('first', 'working', '2026-08-30T03:00:00Z')
    const second = { ...makeSession('second', 'working', '2026-08-30T02:00:00Z'), projectPath: first.projectPath }
    const third = makeSession('third', 'working', '2026-08-30T01:00:00Z')

    expect(groupSessionsByWorkspace([first, second, third])).toEqual([
      { projectPath: first.projectPath, sessions: [first, second] },
      { projectPath: third.projectPath, sessions: [third] },
    ])
  })

  test('uses the same project-path grouping for sleeping and history sessions', () => {
    const makeDormant = (sessionId: string, projectPath: string): AgentSession => ({
      sessionId,
      logFilePath: `/logs/${sessionId}.jsonl`,
      projectPath,
      agentType: 'codex',
      displayName: sessionId,
      createdAt: '2026-08-30T00:00:00Z',
      lastActivityAt: '2026-08-30T01:00:00Z',
      isActive: false,
    })
    const first = makeDormant('sleeping-1', '/workspace/alpha')
    const second = makeDormant('history-1', '/workspace/alpha')
    const third = makeDormant('history-2', '/workspace/beta')

    expect(groupSessionsByWorkspace([first, second, third])).toEqual([
      { projectPath: '/workspace/alpha', sessions: [first, second] },
      { projectPath: '/workspace/beta', sessions: [third] },
    ])
  })

  test('assigns stable distinct icon colors to visible workspaces', () => {
    const paths = ['/workspace/alpha', '/workspace/beta', '/workspace/gamma']
    const forward = workspaceIconColors(paths)
    const reverse = workspaceIconColors([...paths].reverse())

    expect(new Set(forward.values()).size).toBe(paths.length)
    expect([...forward]).toEqual([...reverse])
    expect(workspaceIconColor(paths[0]!)).toBe(workspaceIconColor(paths[0]!))
  })

  test('resolves sidebar commands to the current snapshot without opening a picker', () => {
    const current = makeSession('agentboard:@1', 'waiting', '2026-08-30T01:00:00Z')

    expect(resolveActiveSessionTarget('agentboard:@1', [current])).toBe(current)
    expect(resolveActiveSessionTarget({
      kind: 'session',
      session: { ...current, name: 'stale tree node' },
    }, [current])).toBe(current)
    expect(resolveActiveSessionTarget('agentboard:@2', [current])).toBeUndefined()
  })

  test('resolves sleeping and history command targets by agent session ID', () => {
    const dormant: AgentSession = {
      sessionId: 'agent-id',
      logFilePath: '/logs/agent.jsonl',
      projectPath: '/workspace/project',
      agentType: 'codex',
      displayName: 'Dormant title',
      createdAt: '2026-08-30T00:00:00Z',
      lastActivityAt: '2026-08-30T01:00:00Z',
      isActive: false,
    }

    expect(resolveDormantSessionTarget('agent-id', [dormant])).toBe(dormant)
    expect(resolveDormantSessionTarget({
      kind: 'dormant-session',
      session: { ...dormant, displayName: 'stale title' },
    }, [dormant])).toBe(dormant)
  })

  test('reports only working-to-waiting completion transitions', () => {
    const waiting = makeSession('done', 'waiting', '2026-08-30T01:00:00Z')
    const stillWorking = makeSession('busy', 'working', '2026-08-30T01:00:00Z')

    expect(completedSessions(new Map(), [waiting])).toEqual([])
    expect(completedSessions(
      new Map<string, SessionStatus>([['done', 'working'], ['busy', 'working']]),
      [waiting, stillWorking],
    )).toEqual([waiting])
  })
})
