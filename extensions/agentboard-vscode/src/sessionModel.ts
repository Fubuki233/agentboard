import type { AgentSession, Session, SessionStatus } from './types'

export const SESSION_STATUS_ORDER: SessionStatus[] = [
  'permission',
  'working',
  'waiting',
  'unknown',
]

export interface SessionGroup {
  status: SessionStatus
  label: string
  sessions: Session[]
}

export interface WorkspaceGroup<T extends { projectPath: string } = Session> {
  projectPath: string
  sessions: T[]
}

const STATUS_LABELS: Record<SessionStatus, string> = {
  permission: 'Needs permission',
  working: 'Working',
  waiting: 'Waiting',
  unknown: 'Unknown',
}

const WORKSPACE_ICON_COLORS = [
  'charts.blue',
  'charts.green',
  'charts.orange',
  'charts.purple',
  'charts.red',
  'charts.yellow',
  'terminal.ansiBrightBlue',
  'terminal.ansiBrightGreen',
  'terminal.ansiBrightMagenta',
  'terminal.ansiBrightCyan',
] as const

export function projectName(projectPath: string): string {
  const normalized = projectPath.replace(/[\\/]+$/, '')
  return normalized.split(/[\\/]/).at(-1) || projectPath
}

export function workspaceIconColor(projectPath: string): string {
  return WORKSPACE_ICON_COLORS[workspaceColorIndex(projectPath)]!
}

export function workspaceIconColors(projectPaths: Iterable<string>): Map<string, string> {
  const paths = [...new Set(projectPaths)].sort()
  const assignments = new Map<string, string>()
  const used = new Set<number>()

  for (const projectPath of paths) {
    const preferred = workspaceColorIndex(projectPath)
    let selected = preferred
    for (let offset = 0; offset < WORKSPACE_ICON_COLORS.length; offset += 1) {
      const candidate = (preferred + offset) % WORKSPACE_ICON_COLORS.length
      if (used.has(candidate)) continue
      selected = candidate
      used.add(candidate)
      break
    }
    assignments.set(projectPath, WORKSPACE_ICON_COLORS[selected]!)
  }
  return assignments
}

export function groupSessionsByWorkspace<T extends { projectPath: string }>(
  sessions: T[],
): WorkspaceGroup<T>[] {
  const groups = new Map<string, T[]>()
  for (const session of sessions) {
    const existing = groups.get(session.projectPath)
    if (existing) existing.push(session)
    else groups.set(session.projectPath, [session])
  }
  return [...groups].map(([projectPath, groupedSessions]) => ({
    projectPath,
    sessions: groupedSessions,
  }))
}

export function groupSessions(sessions: Session[]): SessionGroup[] {
  return SESSION_STATUS_ORDER.flatMap((status) => {
    const matching = sessions
      .filter((session) => session.status === status)
      .sort((left, right) => {
        const activity = Date.parse(right.lastActivity) - Date.parse(left.lastActivity)
        return activity || left.name.localeCompare(right.name)
      })
    return matching.length > 0
      ? [{ status, label: `${STATUS_LABELS[status]} (${matching.length})`, sessions: matching }]
      : []
  })
}

export function resolveActiveSessionTarget(
  value: unknown,
  sessions: Session[],
): Session | undefined {
  const id = typeof value === 'string'
    ? value
    : sessionIdFromValue(value, 'id', 'session')
  return id ? sessions.find((session) => session.id === id) : undefined
}

export function resolveDormantSessionTarget(
  value: unknown,
  sessions: AgentSession[],
): AgentSession | undefined {
  const id = typeof value === 'string'
    ? value
    : sessionIdFromValue(value, 'sessionId', 'dormant-session')
  return id ? sessions.find((session) => session.sessionId === id) : undefined
}

export function completedSessions(
  previousStatuses: ReadonlyMap<string, SessionStatus>,
  sessions: Session[],
): Session[] {
  return sessions.filter((session) => (
    previousStatuses.get(session.id) === 'working' && session.status === 'waiting'
  ))
}

function sessionIdFromValue(
  value: unknown,
  field: 'id' | 'sessionId',
  nodeKind: 'session' | 'dormant-session',
): string | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  if (typeof record[field] === 'string') return record[field]
  if (record.kind !== nodeKind || !record.session || typeof record.session !== 'object') {
    return undefined
  }
  const nested = record.session as Record<string, unknown>
  return typeof nested[field] === 'string' ? nested[field] : undefined
}

function workspaceColorIndex(projectPath: string): number {
  let hash = 2166136261
  for (let index = 0; index < projectPath.length; index += 1) {
    hash ^= projectPath.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0) % WORKSPACE_ICON_COLORS.length
}
