import { describe, expect, test } from 'bun:test'
import {
  buildSystemUserSshTarget,
  isValidSystemUsername,
  parseSystemUsers,
  sessionBelongsToSystemUser,
} from '../systemUsers'
import type { Session } from '../../shared/types'

const session: Session = {
  id: 'session-1',
  name: 'alpha',
  tmuxWindow: 'codex-alpha:0',
  projectPath: '/tmp/alpha',
  status: 'unknown',
  lastActivity: new Date(0).toISOString(),
  createdAt: new Date(0).toISOString(),
  source: 'external',
}

describe('system user isolation helpers', () => {
  test('accepts regular Unix usernames and always rejects root', () => {
    expect(isValidSystemUsername('zyh')).toBe(true)
    expect(isValidSystemUsername('build-user')).toBe(true)
    expect(isValidSystemUsername('root')).toBe(false)
    expect(isValidSystemUsername('bad user')).toBe(false)
    expect(isValidSystemUsername('-option')).toBe(false)
  })

  test('deduplicates configured users and drops forbidden values', () => {
    expect(parseSystemUsers('zyh, root, sr,zyh,bad user', 'zyh')).toEqual([
      'zyh',
      'sr',
    ])
    expect(parseSystemUsers(undefined, 'zyh')).toEqual(['zyh'])
  })

  test('builds a non-injectable SSH target and checks session ownership', () => {
    expect(buildSystemUserSshTarget('sr', '127.0.0.1')).toBe('sr@127.0.0.1')
    expect(() => buildSystemUserSshTarget('root', '127.0.0.1')).toThrow()
    expect(sessionBelongsToSystemUser(session, 'zyh', 'zyh')).toBe(true)
    expect(sessionBelongsToSystemUser({ ...session, systemUser: 'sr' }, 'zyh', 'zyh')).toBe(false)
  })
})
