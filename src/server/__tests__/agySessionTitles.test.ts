import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import {
  AgySessionTitleStore,
  extractConversationIdsFromFdTargets,
} from '../agySessionTitles'

const tempDirs: string[] = []

function makeAgyHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentboard-agy-titles-'))
  tempDirs.push(dir)
  const db = new Database(path.join(dir, 'conversation_summaries.db'))
  db.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      preview TEXT NOT NULL DEFAULT '',
      parent_conversation_id TEXT NOT NULL DEFAULT '',
      last_modified_time TEXT NOT NULL DEFAULT ''
    );
  `)
  db.run(
    `INSERT INTO conversation_summaries (conversation_id, title, preview, parent_conversation_id, last_modified_time)
     VALUES (?, ?, ?, ?, ?)`,
    [
      '1ade42d3-b5d1-4763-9005-63dc7c8f6c57',
      'Continue Previous Claude Work',
      'Continue Previous Claude Work',
      '',
      '2026-11-30 05:05:29+00:00',
    ]
  )
  db.run(
    `INSERT INTO conversation_summaries (conversation_id, title, preview, parent_conversation_id, last_modified_time)
     VALUES (?, ?, ?, ?, ?)`,
    [
      '19b63d77-810d-48a4-b8e8-f312754216ac',
      'Subagent Task',
      'Subagent Task',
      '1ade42d3-b5d1-4763-9005-63dc7c8f6c57',
      '2026-11-30 05:09:00+00:00',
    ]
  )
  db.run(
    `INSERT INTO conversation_summaries (conversation_id, title, preview, parent_conversation_id, last_modified_time)
     VALUES (?, ?, ?, ?, ?)`,
    [
      '120e82be-4f4b-44df-b482-1908b9f3bde0',
      'Claude中断Pcb模块化布局',
      'Claude中断Pcb模块化布局',
      '',
      '2026-11-30 05:08:30+00:00',
    ]
  )
  db.close()
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('extractConversationIdsFromFdTargets', () => {
  test('extracts presence locks and conversation db uuids without duplicates', () => {
    const result = extractConversationIdsFromFdTargets([
      '/home/zyh/.gemini/antigravity-cli/presence/120e82be-4f4b-44df-b482-1908b9f3bde0.lock',
      '/home/zyh/.gemini/antigravity-cli/conversations/120e82be-4f4b-44df-b482-1908b9f3bde0.db',
      '/home/zyh/.gemini/antigravity-cli/conversations/120e82be-4f4b-44df-b482-1908b9f3bde0.db-wal',
      '/home/zyh/.gemini/antigravity-cli/conversations/19b63d77-810d-48a4-b8e8-f312754216ac.db-shm',
    ])

    expect(result.presenceIds).toEqual(['120e82be-4f4b-44df-b482-1908b9f3bde0'])
    expect(result.conversationIds).toEqual([
      '120e82be-4f4b-44df-b482-1908b9f3bde0',
      '19b63d77-810d-48a4-b8e8-f312754216ac',
    ])
  })
})

describe('AgySessionTitleStore', () => {
  test('ignores subagent conversations and resolves root conversation title stably', () => {
    const agyHome = makeAgyHome()
    let fds = [
      '/home/zyh/.gemini/antigravity-cli/conversations/19b63d77-810d-48a4-b8e8-f312754216ac.db-wal',
      '/home/zyh/.gemini/antigravity-cli/conversations/1ade42d3-b5d1-4763-9005-63dc7c8f6c57.db',
    ]

    const store = new AgySessionTitleStore({
      agyHomeDir: agyHome,
      resolvePanePid: () => 4242,
      readProcessFdTargets: () => fds,
    })

    const first = store.getForWindow('agentboard:@4255', 1000)
    expect(first).toEqual({
      conversationId: '1ade42d3-b5d1-4763-9005-63dc7c8f6c57',
      title: 'Continue Previous Claude Work',
      preview: 'Continue Previous Claude Work',
    })

    // Retains last known title even if FDs momentarily close during compaction/switch
    fds = []
    const cached = store.getForWindow('agentboard:@4255', 2000)
    expect(cached?.title).toBe('Continue Previous Claude Work')

    store.close()
  })

  test('prefers presence lock over other open conversation dbs', () => {
    const agyHome = makeAgyHome()
    const store = new AgySessionTitleStore({
      agyHomeDir: agyHome,
      resolvePanePid: () => 5555,
      readProcessFdTargets: () => [
        '/home/zyh/.gemini/antigravity-cli/conversations/1ade42d3-b5d1-4763-9005-63dc7c8f6c57.db',
        '/home/zyh/.gemini/antigravity-cli/presence/120e82be-4f4b-44df-b482-1908b9f3bde0.lock',
      ],
    })

    const summary = store.getForWindow('agentboard:@4371', 1000)
    expect(summary?.title).toBe('Claude中断Pcb模块化布局')
    store.close()
  })
})
