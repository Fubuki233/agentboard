import { afterEach, describe, expect, test } from 'bun:test'
import { initDatabase, type AgentSessionRecord, type SessionDatabase } from '../db'
import {
  reconcileLiveAgySession,
  stripAgyResumeFlags,
  verifyAgyWindowAssociation,
} from '../agySessionPersistence'
import { selectSessionsKilledByTmuxRestart } from '../tmuxRestartRecovery'
import type { Session } from '../../shared/types'

let db: SessionDatabase | null = null

afterEach(() => {
  db?.close()
  db = null
})

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    id: 'agentboard:@64',
    name: 'Continue-Previous-Claude',
    tmuxWindow: 'agentboard:@64',
    projectPath: '/home/zyh/pcb-agent',
    status: 'waiting',
    lastActivity: '2026-12-01T01:13:00.000Z',
    createdAt: '2026-12-01T01:13:00.000Z',
    agentType: 'agy',
    source: 'managed',
    command: "agy --conversation '1ade42d3-b5d1-4763-9005-63dc7c8f6c57'",
    slot: 's424e3605',
    ...overrides,
  }
}

describe('reconcileLiveAgySession', () => {
  test('persists a live agy window and makes it eligible for tmux restart auto-resume', () => {
    db = initDatabase({ path: ':memory:' })
    const activeMap = new Map<string, AgentSessionRecord>()
    const session = makeSession()

    const result = reconcileLiveAgySession({
      db,
      session,
      agySummary: {
        conversationId: '1ade42d3-b5d1-4763-9005-63dc7c8f6c57',
        title: 'Continue Previous Claude Work',
        preview: '继续之前的工作',
      },
      activeMap,
      getConversationDbPath: (id) => `/home/zyh/.gemini/antigravity-cli/conversations/${id}.db`,
      resolveDisplayName: (record) => record.displayName,
    })

    expect(result.dormantChanged).toBe(true)
    expect(result.orphaned).toEqual([])
    expect(result.session.agentSessionId).toBe('1ade42d3-b5d1-4763-9005-63dc7c8f6c57')
    expect(result.session.agentSessionName).toBe('Continue Previous Claude Work')
    expect(result.session.lastUserMessage).toBe('继续之前的工作')

    const persisted = db.getSessionById('1ade42d3-b5d1-4763-9005-63dc7c8f6c57')
    expect(persisted).not.toBeNull()
    expect(persisted?.agentType).toBe('agy')
    expect(persisted?.currentWindow).toBe('agentboard:@64')
    expect(persisted?.projectPath).toBe('/home/zyh/pcb-agent')
    expect(persisted?.slot).toBe('s424e3605')
    expect(persisted?.logFilePath).toBe(
      '/home/zyh/.gemini/antigravity-cli/conversations/1ade42d3-b5d1-4763-9005-63dc7c8f6c57.db'
    )

    // Simulated machine reboot: tmux server restarted, @64 is gone.
    const toResume = selectSessionsKilledByTmuxRestart({
      tmuxServerRestarted: true,
      activeSessions: db.getActiveSessions(),
      liveWindows: [],
    })
    expect(toResume).toEqual(['1ade42d3-b5d1-4763-9005-63dc7c8f6c57'])
  })

  test('preserves pinned state and updates window when re-claiming a dormant agy session', () => {
    db = initDatabase({ path: ':memory:' })
    const cid = '99b8b7be-2619-4c2f-92c6-b5420af6a0c9'
    db.insertSession({
      sessionId: cid,
      logFilePath: `/home/zyh/.gemini/antigravity-cli/conversations/${cid}.db`,
      projectPath: '/home/zyh/esaver',
      slug: null,
      agentType: 'agy',
      displayName: '水处理盘点',
      createdAt: '2026-11-30T09:00:00.000Z',
      lastActivityAt: '2026-11-30T09:10:00.000Z',
      lastUserMessage: '盘点数据目录',
      currentWindow: null,
      isPinned: true,
      lastResumeError: 'previous transient error',
      wakeStartedAt: '2026-12-01T01:00:00.000Z',
      lastKnownLogSize: null,
      isCodexExec: false,
      launchCommand: 'agy',
      slot: 's424e3605',
    })

    const activeMap = new Map<string, AgentSessionRecord>()
    const result = reconcileLiveAgySession({
      db,
      session: makeSession({
        id: 'agentboard:@65',
        tmuxWindow: 'agentboard:@65',
        name: '水处理数据目录只读盘点',
        projectPath: '/home/zyh/esaver',
      }),
      agySummary: {
        conversationId: cid,
        title: '水处理数据目录只读盘点',
        preview: '盘点数据目录',
      },
      activeMap,
      getConversationDbPath: (id) => `/home/zyh/.gemini/antigravity-cli/conversations/${id}.db`,
      resolveDisplayName: (record) => record.displayName,
    })

    expect(result.dormantChanged).toBe(true)
    expect(result.session.isPinned).toBe(true)
    const updated = db.getSessionById(cid)
    expect(updated?.currentWindow).toBe('agentboard:@65')
    expect(updated?.isPinned).toBe(true)
    expect(updated?.lastResumeError).toBeNull()
    expect(updated?.wakeStartedAt).toBeNull()
    expect(updated?.displayName).toBe('水处理数据目录只读盘点')
  })

  test('orphans prior agy conversation when a window switches to a new conversation', () => {
    db = initDatabase({ path: ':memory:' })
    const oldId = '11111111-1111-1111-1111-111111111111'
    const newId = '22222222-2222-2222-2222-222222222222'
    const oldRec = db.insertSession({
      sessionId: oldId,
      logFilePath: `/tmp/${oldId}.db`,
      projectPath: '/home/zyh/esaver',
      slug: null,
      agentType: 'agy',
      displayName: 'win-1',
      createdAt: '2026-11-30T09:00:00.000Z',
      lastActivityAt: '2026-11-30T09:10:00.000Z',
      lastUserMessage: 'old',
      currentWindow: 'agentboard:@70',
      isPinned: false,
      lastResumeError: null,
      wakeStartedAt: null,
      lastKnownLogSize: null,
      isCodexExec: false,
      launchCommand: 'agy',
      slot: 's424e3605',
    })

    const activeMap = new Map<string, AgentSessionRecord>([['agentboard:@70', oldRec]])
    const result = reconcileLiveAgySession({
      db,
      session: makeSession({
        id: 'agentboard:@70',
        tmuxWindow: 'agentboard:@70',
        name: 'win-1',
        projectPath: '/home/zyh/esaver',
      }),
      agySummary: {
        conversationId: newId,
        title: 'New Conversation',
        preview: 'new',
      },
      activeMap,
      getConversationDbPath: (id) => `/tmp/${id}.db`,
      resolveDisplayName: (record) => record.displayName,
    })

    expect(result.orphaned.map((r) => r.sessionId)).toEqual([oldId])
    expect(db.getSessionById(oldId)?.currentWindow).toBeNull()
    expect(db.getSessionById(newId)?.currentWindow).toBe('agentboard:@70')
  })

  test('preserves existing agy DB binding while agy is still booting (summary is null)', () => {
    db = initDatabase({ path: ':memory:' })
    const cid = '33333333-3333-3333-3333-333333333333'
    const rec = db.insertSession({
      sessionId: cid,
      logFilePath: `/tmp/${cid}.db`,
      projectPath: '/home/zyh/esaver',
      slug: null,
      agentType: 'agy',
      displayName: 'booting-agy',
      createdAt: '2026-11-30T09:00:00.000Z',
      lastActivityAt: '2026-11-30T09:10:00.000Z',
      lastUserMessage: 'hello',
      currentWindow: 'agentboard:@71',
      isPinned: true,
      lastResumeError: null,
      wakeStartedAt: null,
      lastKnownLogSize: null,
      isCodexExec: false,
      launchCommand: 'agy',
      slot: 's424e3605',
    })

    const activeMap = new Map<string, AgentSessionRecord>([['agentboard:@71', rec]])
    const result = reconcileLiveAgySession({
      db,
      session: makeSession({
        id: 'agentboard:@71',
        tmuxWindow: 'agentboard:@71',
        name: 'booting-agy',
      }),
      agySummary: null,
      activeMap,
      getConversationDbPath: (id) => `/tmp/${id}.db`,
      resolveDisplayName: (record) => record.displayName,
    })

    expect(result.session.agentSessionId).toBe(cid)
    expect(result.session.isPinned).toBe(true)
    expect(db.getSessionById(cid)?.currentWindow).toBe('agentboard:@71')
  })
})

describe('verifyAgyWindowAssociation', () => {
  test('verifies live agy window without requiring JSONL log matching', () => {
    const res = verifyAgyWindowAssociation(
      { displayName: 'old-name' },
      { agentType: 'agy', name: 'renamed-window' }
    )
    expect(res.verification.status).toBe('verified')
    expect(res.nameMatches).toBe(false)
  })

  test('returns inconclusive when window belongs to a different agent and name differs', () => {
    const res = verifyAgyWindowAssociation(
      { displayName: 'old-name' },
      { agentType: 'claude', name: 'different-window' }
    )
    expect(res.verification.status).toBe('inconclusive')
    expect(res.nameMatches).toBe(false)
  })
})

describe('stripAgyResumeFlags', () => {
  test('removes --conversation, -r, --continue, and -c while preserving other flags', () => {
    expect(
      stripAgyResumeFlags("--model gemini --conversation '1ade42d3-b5d1-4763-9005-63dc7c8f6c57'")
    ).toBe('--model gemini')
    expect(
      stripAgyResumeFlags('--conversation=abc-123 --effort high -c')
    ).toBe('--effort high')
    expect(
      stripAgyResumeFlags('-r abc-123 --continue --sandbox')
    ).toBe('--sandbox')
    expect(
      stripAgyResumeFlags("--conversation '1ade42d3-b5d1-4763-9005-63dc7c8f6c57'")
    ).toBe('')
  })
})
