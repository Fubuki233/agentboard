import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Session } from '../../shared/types'
import {
  AgentRuntimeState,
  hasOpenTurn,
  latestLiveStatuses,
  parseClaudeSessionRecord,
} from '../agentRuntimeState'

const started = JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } })
const finished = JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } })
const session = (over: Partial<Session>) => ({ id: 'w', agentSessionId: 'a', agentType: 'claude', ...over }) as Session

const dirs: string[] = []
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-runtime-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('parseClaudeSessionRecord', () => {
  test('reads the fields it needs', () => {
    expect(parseClaudeSessionRecord('{"sessionId":"a","pid":1,"status":"shell","updatedAt":5}')).toEqual({
      sessionId: 'a', pid: 1, status: 'shell', updatedAt: 5,
    })
  })
  test.each(['nope', '{"pid":1,"status":"idle"}', '{"sessionId":"a","status":"idle"}', '{"sessionId":"a","pid":1}'])(
    'rejects %s',
    (text) => expect(parseClaudeSessionRecord(text)).toBeNull()
  )
})

describe('latestLiveStatuses', () => {
  test('keeps the newest record of a live process', () => {
    const records = [
      { sessionId: 'a', pid: 1, status: 'idle', updatedAt: 1 },
      { sessionId: 'a', pid: 2, status: 'shell', updatedAt: 2 },
    ]
    expect(latestLiveStatuses(records, () => true).get('a')).toBe('shell')
  })
  test('ignores files left by dead processes', () => {
    const records = [
      { sessionId: 'a', pid: 1, status: 'idle', updatedAt: 1 },
      { sessionId: 'a', pid: 2, status: 'shell', updatedAt: 2 },
    ]
    expect(latestLiveStatuses(records, (pid) => pid === 1).get('a')).toBe('idle')
    expect(latestLiveStatuses(records, () => false).has('a')).toBe(false)
  })
})

describe('hasOpenTurn', () => {
  test('follows the last marker', () => {
    expect(hasOpenTurn(`${started}\n`)).toBe(true)
    expect(hasOpenTurn(`${started}\n${finished}\n`)).toBe(false)
    expect(hasOpenTurn(`${finished}\n${started}\n{"type":"other"}\n`)).toBe(true)
    expect(hasOpenTurn('')).toBe(false)
  })
})

describe('AgentRuntimeState', () => {
  function claudeState(status: string, pid = 1) {
    const dir = tempDir()
    fs.mkdirSync(path.join(dir, 'sessions'))
    fs.writeFileSync(path.join(dir, 'sessions', `${pid}.json`), JSON.stringify({ sessionId: 'a', pid, status, updatedAt: 1 }))
    return new AgentRuntimeState({ claudeConfigDir: dir, codexHomeDir: tempDir(), isAlive: () => true })
  }

  test('a Claude shell status is background work', async () => {
    const state = claudeState('shell')
    await state.refresh([])
    expect(state.backgroundWork(session({}))).toBe(true)
  })

  test.each(['idle', 'busy'])('Claude status %s is not background work', async (status) => {
    const state = claudeState(status)
    await state.refresh([])
    expect(state.backgroundWork(session({}))).toBe(false)
  })

  test('a Claude waiting status is a dialog waiting on the user', async () => {
    const waiting = claudeState('waiting')
    await waiting.refresh([])
    expect(waiting.awaitingUser(session({}))).toBe(true)
    const busy = claudeState('busy', 2)
    await busy.refresh([])
    expect(busy.awaitingUser(session({}))).toBe(false)
    expect(busy.awaitingUser(session({ agentSessionId: 'other' }))).toBeUndefined()
    expect(busy.awaitingUser(session({ agentType: 'codex' }))).toBeUndefined()
  })

  test('cannot tell for unknown, remote or unmatched sessions', async () => {
    const state = claudeState('shell')
    await state.refresh([])
    expect(state.backgroundWork(session({ agentSessionId: 'other' }))).toBeUndefined()
    expect(state.backgroundWork(session({ remote: true }))).toBeUndefined()
    expect(state.backgroundWork(session({ agentSessionId: undefined }))).toBeUndefined()
    expect(state.backgroundWork(session({ agentType: 'pi' }))).toBeUndefined()
  })

  function codexState(rolloutText: string, modified?: Date) {
    const dir = tempDir()
    const rollout = path.join(dir, 'child.jsonl')
    fs.writeFileSync(rollout, rolloutText)
    if (modified) fs.utimesSync(rollout, modified, modified)
    const database = new Database(path.join(dir, 'state_5.sqlite'))
    database.run('CREATE TABLE threads (id TEXT, rollout_path TEXT, updated_at INTEGER)')
    database.run('CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT, status TEXT)')
    database.run('INSERT INTO threads VALUES (?, ?, 1)', ['child', rollout])
    database.run("INSERT INTO thread_spawn_edges VALUES ('a', 'child', 'open')")
    database.close()
    return new AgentRuntimeState({ claudeConfigDir: tempDir(), codexHomeDir: dir })
  }
  const codex = session({ agentType: 'codex' })

  test('a Codex child with an open turn is background work', async () => {
    const state = codexState(`${started}\n`)
    await state.refresh([codex])
    expect(state.backgroundWork(codex)).toBe(true)
  })

  test('a finished Codex child leaves the footer to decide', async () => {
    const state = codexState(`${started}\n${finished}\n`)
    await state.refresh([codex])
    expect(state.backgroundWork(codex)).toBeUndefined()
  })

  test('a Codex child silent past the stale window does not count', async () => {
    const state = codexState(`${started}\n`, new Date(Date.now() - 31 * 60_000))
    await state.refresh([codex])
    expect(state.backgroundWork(codex)).toBeUndefined()
  })

  test('missing Codex state is harmless', async () => {
    const state = new AgentRuntimeState({ claudeConfigDir: tempDir(), codexHomeDir: tempDir() })
    await state.refresh([codex])
    expect(state.backgroundWork(codex)).toBeUndefined()
  })
})
