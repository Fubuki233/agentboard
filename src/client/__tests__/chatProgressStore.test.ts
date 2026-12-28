// Contract v1 unit 2: useChatProgressStore (collapsed flag persisted, snapshots not).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { ChatProgressSnapshot } from '@shared/chatProgress'

const globalScope = globalThis as unknown as Record<string, unknown>
const HAD = 'localStorage' in globalScope
const original = globalScope.localStorage
const data = new Map<string, string>()

// The store binds localStorage when it is created, so it is imported after the fake is in place.
let useChatProgressStore: typeof import('../stores/chatProgressStore').useChatProgressStore

beforeAll(async () => {
  globalScope.localStorage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
    key: (i: number) => Array.from(data.keys())[i] ?? null,
    get length() {
      return data.size
    },
  }
  // A unique query gives this file its own copy of the store, created while the fake is in place.
  ;({ useChatProgressStore } = await import(`../stores/chatProgressStore.ts?fresh=${Date.now()}`))
})
afterAll(() => {
  if (HAD) globalScope.localStorage = original
  else delete globalScope.localStorage
})

const KEY = 'agentboard-chat-progress'
const snap = (now: number): ChatProgressSnapshot => ({ jobs: [], now })

describe('useChatProgressStore', () => {
  test('defaults, setCollapsed, and one snapshot per chat id', () => {
    useChatProgressStore.setState({ collapsed: false, snapshots: {} })
    const s = useChatProgressStore.getState()
    expect(s.collapsed).toBe(false)
    expect(s.snapshots).toEqual({})
    s.setCollapsed(true)
    expect(useChatProgressStore.getState().collapsed).toBe(true)
    s.setSnapshot('a', snap(1))
    s.setSnapshot('b', snap(2))
    expect(useChatProgressStore.getState().snapshots).toEqual({ a: snap(1), b: snap(2) })
  })

  test('only collapsed is persisted and it survives a rehydrate', async () => {
    useChatProgressStore.setState({ collapsed: false, snapshots: {} })
    useChatProgressStore.getState().setSnapshot('a', snap(1))
    useChatProgressStore.getState().setCollapsed(true)
    const stored = data.get(KEY)
    expect(stored).toBeDefined()
    const parsed = JSON.parse(stored!)
    expect(parsed.state.collapsed).toBe(true)
    expect(parsed.state.snapshots).toBeUndefined()

    useChatProgressStore.getState().setCollapsed(false)
    data.set(KEY, stored!)
    await useChatProgressStore.persist.rehydrate()
    expect(useChatProgressStore.getState().collapsed).toBe(true)
  })
})
