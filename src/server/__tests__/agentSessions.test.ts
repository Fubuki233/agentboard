import { describe, expect, test } from 'bun:test'
import {
  deriveDisplayName,
  isAutomaticCodexDisplayName,
  resolveAgentSessionDisplayName,
  toAgentSession,
} from '../agentSessions'
import type { AgentSessionRecord } from '../db'

const baseRecord: AgentSessionRecord = {
  id: 1,
  sessionId: 'session-12345678-abcdef',
  logFilePath: '/tmp/session.jsonl',
  projectPath: '/projects/alpha',
  slug: null,
  agentType: 'claude',
  displayName: 'Alpha Project',
  createdAt: '2024-01-01T00:00:00.000Z',
  lastActivityAt: '2024-01-02T00:00:00.000Z',
  lastUserMessage: null,
  currentWindow: 'agentboard:1',
  isPinned: false,
  lastResumeError: null,
  wakeStartedAt: null,
  lastKnownLogSize: null,
  isCodexExec: false,
  launchCommand: null,
  slot: null,
}

describe('agentSessions', () => {
  test('toAgentSession maps record and active state', () => {
    const active = toAgentSession(baseRecord)
    expect(active.sessionId).toBe(baseRecord.sessionId)
    expect(active.isActive).toBe(true)

    const inactive = toAgentSession({ ...baseRecord, currentWindow: null })
    expect(inactive.isActive).toBe(false)
  })

  test('deriveDisplayName uses fallback, leaf, and session id', () => {
    expect(deriveDisplayName('/projects/alpha', 'session-12345678', '  custom  ')).toBe(
      'custom'
    )
    expect(deriveDisplayName('/projects/alpha', 'session-12345678')).toBe('alpha')
    expect(deriveDisplayName('', 'session-12345678')).toBe('session-')
  })

  test('uses the Codex CLI title for automatically named Codex sessions', () => {
    const record = {
      ...baseRecord,
      agentType: 'codex' as const,
      sessionId: '01a0275b-1234-5678-9abc-def012345678',
      displayName: 'codex-20260822-104459-2472682',
    }

    expect(isAutomaticCodexDisplayName(record)).toBe(true)
    expect(
      resolveAgentSessionDisplayName(record, () => ({
        name: null,
        title: '  Fix\n the   login page  ',
      }))
    ).toBe('Fix the login page')
  })

  test('prefers a Codex /rename name and preserves an AgentBoard custom name', () => {
    const generated = {
      ...baseRecord,
      agentType: 'codex' as const,
      displayName: 'bold-arch',
    }
    expect(
      resolveAgentSessionDisplayName(generated, () => ({
        name: 'CLI custom name',
        title: 'Original title',
      }))
    ).toBe('CLI custom name')

    const custom = { ...generated, displayName: 'release-api' }
    expect(isAutomaticCodexDisplayName(custom)).toBe(false)
    expect(
      resolveAgentSessionDisplayName(custom, () => ({
        name: null,
        title: 'Original title',
      }))
    ).toBe('release-api')
  })

  test('keeps existing names when Codex has no indexed title', () => {
    const record = {
      ...baseRecord,
      agentType: 'codex' as const,
      displayName: '42',
    }
    expect(resolveAgentSessionDisplayName(record, () => null)).toBe('42')
  })
})
