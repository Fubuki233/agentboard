import { describe, expect, test } from 'bun:test'
import type { Session } from '../../shared/types'
import { SessionRegistry } from '../SessionRegistry'

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: 's1',
    name: 's1',
    tmuxWindow: 'agentboard:1',
    projectPath: '/tmp/project',
    status: 'working',
    lastActivity: '2026-11-09T10:00:00.000Z',
    createdAt: '2026-11-09T09:00:00.000Z',
    source: 'managed',
    ...overrides,
  }
}

function countSessionEmits(registry: SessionRegistry, action: () => void): number {
  let emits = 0
  const listener = () => {
    emits += 1
  }
  registry.on('sessions', listener)
  action()
  registry.off('sessions', listener)
  return emits
}

describe('SessionRegistry backgroundOnly changes', () => {
  test('a backgroundOnly change alone emits a sessions update', () => {
    const registry = new SessionRegistry()
    registry.replaceSessions([session({ backgroundOnly: false })])
    const emits = countSessionEmits(registry, () => {
      registry.replaceSessions([session({ backgroundOnly: true })])
    })
    expect(emits).toBe(1)
    expect(registry.get('s1')?.backgroundOnly).toBe(true)
  })

  test('an identical backgroundOnly value does not emit', () => {
    const registry = new SessionRegistry()
    registry.replaceSessions([session({ backgroundOnly: true })])
    const emits = countSessionEmits(registry, () => {
      registry.replaceSessions([session({ backgroundOnly: true })])
    })
    expect(emits).toBe(0)
  })
})
