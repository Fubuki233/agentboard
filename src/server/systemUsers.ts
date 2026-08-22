import type { Session } from '../shared/types'

const SYSTEM_USERNAME_REGEX = /^[a-z_][a-z0-9_-]{0,31}$/

export function isValidSystemUsername(username: string): boolean {
  return username !== 'root' && SYSTEM_USERNAME_REGEX.test(username)
}

export function parseSystemUsers(raw: string | undefined, localSystemUser: string): string[] {
  const configured = (raw ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)

  const candidates = configured.length > 0 ? configured : [localSystemUser]
  const users: string[] = []
  const seen = new Set<string>()

  for (const username of candidates) {
    if (!isValidSystemUsername(username) || seen.has(username)) continue
    seen.add(username)
    users.push(username)
  }

  if (users.length === 0 && isValidSystemUsername(localSystemUser)) {
    users.push(localSystemUser)
  }

  return users
}

export function buildSystemUserSshTarget(username: string, host: string): string {
  if (!isValidSystemUsername(username)) {
    throw new Error('Invalid system username')
  }
  return `${username}@${host}`
}

export function getSessionSystemUser(session: Session, localSystemUser: string): string {
  return session.systemUser ?? localSystemUser
}

export function sessionBelongsToSystemUser(
  session: Session,
  username: string,
  localSystemUser: string
): boolean {
  return getSessionSystemUser(session, localSystemUser) === username
}
