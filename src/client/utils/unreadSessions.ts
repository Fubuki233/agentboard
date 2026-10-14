// unreadSessions.ts - Tracks sessions whose finished task the user has not seen
// A session becomes unread when it goes working -> waiting while the user is
// not looking at it, and is read again once they open it.
import type { Session } from '@shared/types'

/**
 * Next unread ids after a session snapshot. `viewingId` is the session the
 * user is looking at right now (selected and page visible), or null.
 * Returns `unread` itself when nothing changed.
 */
export function nextUnreadSessionIds(
  unread: string[],
  previous: Session[],
  next: Session[],
  viewingId: string | null
): string[] {
  const previousStatus = new Map(previous.map((session) => [session.id, session.status]))
  const result = new Set(unread)
  for (const session of next) {
    if (session.status === 'working') {
      result.delete(session.id)
    } else if (
      previousStatus.get(session.id) === 'working' &&
      session.status === 'waiting' &&
      session.id !== viewingId
    ) {
      result.add(session.id)
    }
  }
  return sameIds(unread, result) ? unread : [...result]
}

/** Drops ids of sessions that no longer exist. */
export function pruneUnreadSessionIds(unread: string[], sessions: Session[]): string[] {
  const ids = new Set(sessions.map((session) => session.id))
  const kept = unread.filter((id) => ids.has(id))
  return kept.length === unread.length ? unread : kept
}

export function withoutUnreadSessionId(unread: string[], sessionId: string | null): string[] {
  return sessionId !== null && unread.includes(sessionId)
    ? unread.filter((id) => id !== sessionId)
    : unread
}

export function isPageVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState === 'visible'
}

function sameIds(ids: string[], set: Set<string>): boolean {
  return ids.length === set.size && ids.every((id) => set.has(id))
}
