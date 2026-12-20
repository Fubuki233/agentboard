import type { AgentSession, Session } from '@shared/types'
import type {
  SessionSortDirection,
  SessionSortMode,
} from '../stores/settingsStore'

const SESSION_STATUS_ORDER: Record<Session['status'], number> = {
  permission: 0,
  waiting: 1,
  working: 2,
  unknown: 3,
}

export interface SortOptions {
  mode: SessionSortMode
  direction: SessionSortDirection
  manualOrder?: string[]
}

export function getSessionOrderKey(session: Session): string {
  const agentId = session.agentSessionId?.trim()
  return agentId && agentId.length > 0 ? agentId : session.id
}

const DEFAULT_SORT_OPTIONS: SortOptions = {
  mode: 'created',
  direction: 'desc',
}

export function sortSessions(
  sessions: Session[],
  options: SortOptions = DEFAULT_SORT_OPTIONS
): Session[] {
  const { mode, direction, manualOrder } = options

  // Manual mode: sort by the order array, new sessions go to the top (newest first)
  if (mode === 'manual' && manualOrder && manualOrder.length > 0) {
    const orderMap = new Map(manualOrder.map((id, idx) => [id, idx]))
    return sessions.toSorted((a, b) => {
      const aKey = getSessionOrderKey(a)
      const bKey = getSessionOrderKey(b)
      const aIdx = orderMap.get(aKey) ?? orderMap.get(a.id) ?? -Infinity
      const bIdx = orderMap.get(bKey) ?? orderMap.get(b.id) ?? -Infinity
      if (aIdx === -Infinity && bIdx === -Infinity) {
        // Both are new sessions, sort by createdAt desc (newest at top)
        return Date.parse(b.createdAt) - Date.parse(a.createdAt)
      }
      return aIdx - bIdx
    })
  }

  return sessions.toSorted((a, b) => {
    if (mode === 'status') {
      // Sort by status priority, then by lastActivity descending
      const aOrder =
        SESSION_STATUS_ORDER[a.status] ?? SESSION_STATUS_ORDER.unknown
      const bOrder =
        SESSION_STATUS_ORDER[b.status] ?? SESSION_STATUS_ORDER.unknown
      if (aOrder !== bOrder) return aOrder - bOrder
      return Date.parse(b.lastActivity) - Date.parse(a.lastActivity)
    }

    // Sort by createdAt timestamp
    const aTime = Date.parse(a.createdAt)
    const bTime = Date.parse(b.createdAt)
    return direction === 'desc' ? bTime - aTime : aTime - bTime
  })
}

function getAgentSessionIdentity(session: AgentSession): string {
  return `${session.host ?? ''}\u0000${session.sessionId}`
}

function parseAgentActivity(value: string): number {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : 0
}

/**
 * Build the agent transcript timeline shown in History: ended sessions that
 * are neither hibernating (they have their own list) nor running.
 *
 * A session can briefly be present in more than one bucket while snapshots are
 * crossing the WebSocket, so any record that is also hibernating or running is
 * dropped. The list is ordered by latest log output.
 */
export function getAgentHistory(
  activeSessions: AgentSession[],
  hibernatingSessions: AgentSession[],
  historySessions: AgentSession[]
): AgentSession[] {
  const byIdentity = new Map<string, AgentSession>()

  for (const session of historySessions) {
    byIdentity.set(getAgentSessionIdentity(session), session)
  }
  // Hibernating sessions have their own list; listing them here too made
  // History mostly a copy of it. Running sessions are not history either.
  for (const session of [...hibernatingSessions, ...activeSessions]) {
    byIdentity.delete(getAgentSessionIdentity(session))
  }

  return Array.from(byIdentity.values()).toSorted((a, b) => {
    const activityDifference =
      parseAgentActivity(b.lastActivityAt) - parseAgentActivity(a.lastActivityAt)
    if (activityDifference !== 0) return activityDifference

    const sessionDifference = a.sessionId.localeCompare(b.sessionId)
    if (sessionDifference !== 0) return sessionDifference
    return (a.host ?? '').localeCompare(b.host ?? '')
  })
}

export function getUniqueProjects(
  sessions: Session[],
  historySessions: AgentSession[]
): string[] {
  // Track the most recent activity timestamp for each project
  const projectActivity = new Map<string, number>()

  for (const session of sessions) {
    const path = session.projectPath?.trim()
    if (path) {
      const timestamp = Date.parse(session.lastActivity) || 0
      const existing = projectActivity.get(path) || 0
      if (timestamp > existing) {
        projectActivity.set(path, timestamp)
      }
    }
  }

  for (const session of historySessions) {
    const path = session.projectPath?.trim()
    if (path) {
      const timestamp = Date.parse(session.lastActivityAt) || 0
      const existing = projectActivity.get(path) || 0
      if (timestamp > existing) {
        projectActivity.set(path, timestamp)
      }
    }
  }

  // Sort by most recent activity (descending)
  return Array.from(projectActivity.keys()).toSorted((a, b) => {
    const aTime = projectActivity.get(a) || 0
    const bTime = projectActivity.get(b) || 0
    return bTime - aTime
  })
}

export function getUniqueHosts(
  sessions: Session[],
  historySessions: AgentSession[]
): string[] {
  const hostActivity = new Map<string, number>()

  for (const session of sessions) {
    const host = session.host?.trim()
    if (host) {
      const timestamp = Date.parse(session.lastActivity) || 0
      const existing = hostActivity.get(host) || 0
      if (timestamp > existing) {
        hostActivity.set(host, timestamp)
      }
    }
  }

  for (const session of historySessions) {
    const host = session.host?.trim()
    if (host) {
      const timestamp = Date.parse(session.lastActivityAt) || 0
      const existing = hostActivity.get(host) || 0
      if (timestamp > existing) {
        hostActivity.set(host, timestamp)
      }
    }
  }

  return Array.from(hostActivity.keys()).toSorted((a, b) => {
    const aTime = hostActivity.get(a) || 0
    const bTime = hostActivity.get(b) || 0
    return bTime - aTime
  })
}
