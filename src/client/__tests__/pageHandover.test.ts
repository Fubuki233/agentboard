// Contract v1 (pinned prompt) item 4: page handover across a reload.
import { afterEach, describe, expect, test } from 'bun:test'
import { restorePageHandover, savePageHandover, takeReopenChat } from '../lib/pageHandover'
import { composerDrafts, getComposerSeed, newSessionDraft, seedComposer, clearComposerSeed } from '../lib/newSessionDraft'

const KEY = 'agentboard-page-handover'

function fakeStorage() {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  } as unknown as Storage & { data: Map<string, string> }
}

function resetDrafts() {
  for (const id of Object.keys(composerDrafts())) clearComposerSeed(id)
  newSessionDraft.text = ''
}

afterEach(() => {
  resetDrafts()
  // Drain any reopen request left by a test.
  takeReopenChat('slot-a')
  takeReopenChat('slot-b')
  takeReopenChat(null)
})

describe('pageHandover', () => {
  test('saves drafts and the open chat, restores once, drops the old value', () => {
    const storage = fakeStorage()
    seedComposer('chat-1', 'unsent in chat')
    newSessionDraft.text = 'unsent on new page'
    savePageHandover('chat-1', 'slot-a', storage)
    expect(storage.data.has(KEY)).toBe(true)

    resetDrafts()
    restorePageHandover(storage)
    expect(storage.data.has(KEY)).toBe(false)
    expect(getComposerSeed('chat-1')).toBe('unsent in chat')
    expect(newSessionDraft.text).toBe('unsent on new page')
    expect(takeReopenChat('slot-a')).toBe('chat-1')
    expect(takeReopenChat('slot-a')).toBeNull()

    // Nothing left to hand over: the old value is removed, not kept.
    resetDrafts()
    storage.data.set(KEY, 'stale')
    savePageHandover(null, null, storage)
    expect(storage.data.has(KEY)).toBe(false)
  })

  test('bad data counts as nothing, and another slot does not get the open chat', () => {
    const storage = fakeStorage()
    storage.data.set(KEY, '{not json')
    expect(() => restorePageHandover(storage)).not.toThrow()
    expect(takeReopenChat('slot-a')).toBeNull()
    expect(newSessionDraft.text).toBe('')

    savePageHandover('chat-2', 'slot-a', storage)
    restorePageHandover(storage)
    expect(takeReopenChat('slot-b')).toBeNull()
    expect(takeReopenChat(null)).toBeNull()

    // A null slot never stores an open chat.
    const other = fakeStorage()
    seedComposer('chat-3', 'draft')
    savePageHandover('chat-3', null, other)
    resetDrafts()
    restorePageHandover(other)
    expect(takeReopenChat('slot-a')).toBeNull()
    expect(getComposerSeed('chat-3')).toBe('draft')
  })
})
