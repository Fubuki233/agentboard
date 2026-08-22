import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { CodexThreadTitleStore } from '../codexThreadTitles'

const tempDirs: string[] = []
const stores: CodexThreadTitleStore[] = []

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function makeCodexHome(): string {
  const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agentboard-codex-title-'))
  tempDirs.push(codexHome)
  return codexHome
}

describe('CodexThreadTitleStore', () => {
  test('reads the current CLI name and title without mutating its database', () => {
    const codexHome = makeCodexHome()
    const databasePath = path.join(codexHome, 'state_5.sqlite')
    const database = new Database(databasePath)
    database.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT NOT NULL)')
    database
      .prepare('INSERT INTO threads (id, name, title) VALUES (?, ?, ?)')
      .run('thread-1', 'Manual CLI name', 'Generated CLI title')
    database.close()

    const store = new CodexThreadTitleStore(codexHome)
    stores.push(store)
    expect(store.get('thread-1')).toEqual({
      name: 'Manual CLI name',
      title: 'Generated CLI title',
    })
    expect(store.get('missing')).toBeNull()
  })

  test('falls back cleanly when Codex has not created its state database', () => {
    const store = new CodexThreadTitleStore(makeCodexHome())
    stores.push(store)
    expect(store.get('thread-1')).toBeNull()
  })

  test('falls back cleanly when Codex Home is unavailable', () => {
    const store = new CodexThreadTitleStore(undefined)
    stores.push(store)
    expect(store.get('thread-1')).toBeNull()
  })
})
