import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import {
  enterWorkspaceLayout,
  LAYOUT_KEY_PREFIX,
  resetWorkspaceLayoutScopeForTests,
  workspaceLayoutKey,
} from '../stores/workspaceLayoutScope'
import { MAX_PANES, useWorkspaceStore } from '../stores/workspaceStore'

// Map-backed localStorage so safeStorage (which reads the global at call time)
// sees it. The global is restored in afterAll, deleting it when it was absent,
// so other test files that inspect `localStorage` are not affected.
const globalScope = globalThis as unknown as Record<string, unknown>
const HAD_LOCAL_STORAGE = 'localStorage' in globalScope
const originalLocalStorage = globalScope.localStorage

const data = new Map<string, string>()
const fakeLocalStorage = {
  getItem: (key: string) => data.get(key) ?? null,
  setItem: (key: string, value: string) => {
    data.set(key, value)
  },
  removeItem: (key: string) => {
    data.delete(key)
  },
  clear: () => {
    data.clear()
  },
  key: (index: number) => Array.from(data.keys())[index] ?? null,
  get length() {
    return data.size
  },
}
globalScope.localStorage = fakeLocalStorage

afterAll(() => {
  if (HAD_LOCAL_STORAGE) globalScope.localStorage = originalLocalStorage
  else delete globalScope.localStorage
})

const A = { user: 'alice', slot: 'slot-1' }
const B = { user: 'bob', slot: 'slot-1' }

function savedFor(user: string, slot: string): unknown {
  const raw = data.get(workspaceLayoutKey(user, slot))
  return raw === undefined ? undefined : JSON.parse(raw)
}

function storeLayout() {
  const { panes, dockLayout } = useWorkspaceStore.getState()
  return { panes, dockLayout }
}

beforeEach(() => {
  data.clear()
  resetWorkspaceLayoutScopeForTests()
  useWorkspaceStore.setState({ panes: [], dockLayout: null, view: 'terminal', sidebarCollapsed: false, sidebarView: 'sessions' })
})

describe('workspaceLayoutKey', () => {
  test('starts with the layout prefix and is deterministic', () => {
    const key = workspaceLayoutKey('alice', 'slot-1')
    expect(key.startsWith(LAYOUT_KEY_PREFIX)).toBe(true)
    expect(workspaceLayoutKey('alice', 'slot-1')).toBe(key)
  })

  test('different identities produce different keys', () => {
    expect(workspaceLayoutKey('alice', 'slot-1')).not.toBe(workspaceLayoutKey('bob', 'slot-1'))
    expect(workspaceLayoutKey('alice', 'slot-1')).not.toBe(workspaceLayoutKey('alice', 'slot-2'))
  })

  test('inputs containing the separator do not collide', () => {
    expect(workspaceLayoutKey('a:b', 'c')).not.toBe(workspaceLayoutKey('a', 'b:c'))
  })

  test('encodes characters that would break the key structure', () => {
    const key = workspaceLayoutKey('my user', 'slot/with:colon')
    expect(key).toBe(
      `${LAYOUT_KEY_PREFIX}${encodeURIComponent('my user')}:${encodeURIComponent('slot/with:colon')}`,
    )
  })
})

describe('enterWorkspaceLayout: first identity migrates the current layout', () => {
  test('keeps the store panes and dockLayout and saves them under that identity', () => {
    useWorkspaceStore.setState({ panes: ['s1', 's2'], dockLayout: { grid: 1 } })
    enterWorkspaceLayout(A.user, A.slot)
    expect(storeLayout()).toEqual({ panes: ['s1', 's2'], dockLayout: { grid: 1 } })
    expect(savedFor(A.user, A.slot)).toEqual({ panes: ['s1', 's2'], dockLayout: { grid: 1 } })
  })
})

describe('enterWorkspaceLayout: later identities start empty without a saved entry', () => {
  test('a second identity with no saved entry gets empty panes and null dockLayout', () => {
    useWorkspaceStore.setState({ panes: ['s1'], dockLayout: { grid: 1 } })
    enterWorkspaceLayout(A.user, A.slot)
    enterWorkspaceLayout(B.user, B.slot)
    expect(storeLayout()).toEqual({ panes: [], dockLayout: null })
  })
})

describe('enterWorkspaceLayout: loading a saved entry', () => {
  test('a saved entry sets panes and dockLayout in the store', () => {
    data.set(workspaceLayoutKey(A.user, A.slot), JSON.stringify({ panes: ['s1', 's2'], dockLayout: { tabs: [3] } }))
    enterWorkspaceLayout(A.user, A.slot)
    expect(storeLayout()).toEqual({ panes: ['s1', 's2'], dockLayout: { tabs: [3] } })
  })

  test('a missing dockLayout in the saved entry becomes null', () => {
    data.set(workspaceLayoutKey(A.user, A.slot), JSON.stringify({ panes: ['s1'] }))
    enterWorkspaceLayout(A.user, A.slot)
    expect(storeLayout()).toEqual({ panes: ['s1'], dockLayout: null })
  })

  test('non-string panes are dropped', () => {
    data.set(workspaceLayoutKey(A.user, A.slot), JSON.stringify({ panes: ['s1', 7, null, 's2'], dockLayout: null }))
    enterWorkspaceLayout(A.user, A.slot)
    expect(storeLayout().panes).toEqual(['s1', 's2'])
  })

  test('panes are capped at MAX_PANES', () => {
    const panes = Array.from({ length: MAX_PANES + 3 }, (_, index) => `s${index}`)
    data.set(workspaceLayoutKey(A.user, A.slot), JSON.stringify({ panes, dockLayout: null }))
    enterWorkspaceLayout(A.user, A.slot)
    expect(storeLayout().panes).toEqual(panes.slice(0, MAX_PANES))
  })

  test.each([
    ['corrupt JSON', '{not json'],
    ['a JSON array', '[1,2]'],
    ['panes that is not an array', JSON.stringify({ panes: 'x', dockLayout: null })],
    ['a JSON null', 'null'],
  ])('%s is treated as no saved entry', (_label, raw) => {
    enterWorkspaceLayout(A.user, A.slot)
    useWorkspaceStore.setState({ panes: ['kept-from-a'] })
    data.set(workspaceLayoutKey(B.user, B.slot), raw)
    enterWorkspaceLayout(B.user, B.slot)
    expect(storeLayout()).toEqual({ panes: [], dockLayout: null })
  })
})

describe('enterWorkspaceLayout: same identity is a no-op', () => {
  test('entering the active identity again does not reload storage', () => {
    enterWorkspaceLayout(A.user, A.slot)
    useWorkspaceStore.setState({ panes: ['live'], dockLayout: { live: true } })
    data.set(workspaceLayoutKey(A.user, A.slot), JSON.stringify({ panes: ['stale'], dockLayout: null }))
    enterWorkspaceLayout(A.user, A.slot)
    expect(storeLayout()).toEqual({ panes: ['live'], dockLayout: { live: true } })
  })
})

describe('writing layout changes to the active identity only', () => {
  test('a panes change is saved under the active key', () => {
    enterWorkspaceLayout(A.user, A.slot)
    useWorkspaceStore.getState().setPanes(['s9'])
    expect(savedFor(A.user, A.slot)).toMatchObject({ panes: ['s9'] })
  })

  test('a dockLayout change is saved under the active key', () => {
    enterWorkspaceLayout(A.user, A.slot)
    useWorkspaceStore.getState().setDockLayout({ split: 'h' })
    expect(savedFor(A.user, A.slot)).toMatchObject({ dockLayout: { split: 'h' } })
  })

  test('changes after switching do not touch the previous identity key', () => {
    enterWorkspaceLayout(A.user, A.slot)
    useWorkspaceStore.getState().setPanes(['a1'])
    const aBefore = data.get(workspaceLayoutKey(A.user, A.slot))

    enterWorkspaceLayout(B.user, B.slot)
    useWorkspaceStore.getState().setPanes(['b1', 'b2'])

    expect(data.get(workspaceLayoutKey(A.user, A.slot))).toBe(aBefore)
    expect(savedFor(B.user, B.slot)).toMatchObject({ panes: ['b1', 'b2'] })
  })

  test('changes to view and sidebar do not alter the layout keys', () => {
    enterWorkspaceLayout(A.user, A.slot)
    useWorkspaceStore.getState().setPanes(['a1'])
    const before = data.get(workspaceLayoutKey(A.user, A.slot))
    useWorkspaceStore.getState().selectSidebarView('sessions')
    useWorkspaceStore.getState().setView('board')
    expect(data.get(workspaceLayoutKey(A.user, A.slot))).toBe(before)
  })
})

describe('the persisted workspace store keeps no layout', () => {
  test('partialize persists view, sidebar, the open sidebar view and bottom terminal prefs only', () => {
    enterWorkspaceLayout(A.user, A.slot)
    useWorkspaceStore.getState().setPanes(['s1'])
    useWorkspaceStore.getState().setDockLayout({ x: 1 })
    useWorkspaceStore.getState().openBottomTerminal('b1')
    useWorkspaceStore.getState().selectSidebarView('sessions')
    const persisted = data.get('agentboard-workspace')
    if (persisted === undefined) throw new Error('expected the workspace store to persist its UI fields')
    const state = (JSON.parse(persisted) as { state: Record<string, unknown> }).state
    expect(Object.keys(state).sort()).toEqual([
      'bottomTerminalHeight',
      'bottomTerminalOpen',
      'sidebarCollapsed',
      'sidebarView',
      'view',
    ])
  })
})

describe('round trip across identities', () => {
  test('A, then B, then A again restores A and keeps B under its own key', () => {
    enterWorkspaceLayout(A.user, A.slot)
    useWorkspaceStore.getState().setPanes(['a1', 'a2'])
    useWorkspaceStore.getState().setDockLayout({ layout: 'a' })

    enterWorkspaceLayout(B.user, B.slot)
    expect(storeLayout()).toEqual({ panes: [], dockLayout: null })
    useWorkspaceStore.getState().setPanes(['b1'])
    useWorkspaceStore.getState().setDockLayout({ layout: 'b' })

    enterWorkspaceLayout(A.user, A.slot)
    expect(storeLayout()).toEqual({ panes: ['a1', 'a2'], dockLayout: { layout: 'a' } })

    expect(savedFor(B.user, B.slot)).toEqual({ panes: ['b1'], dockLayout: { layout: 'b' } })
  })

  test('the same user on a different slot has its own layout', () => {
    enterWorkspaceLayout(A.user, 'slot-1')
    useWorkspaceStore.getState().setPanes(['one'])

    enterWorkspaceLayout(A.user, 'slot-2')
    expect(storeLayout().panes).toEqual([])
    useWorkspaceStore.getState().setPanes(['two'])

    enterWorkspaceLayout(A.user, 'slot-1')
    expect(storeLayout().panes).toEqual(['one'])
  })
})

describe('resetWorkspaceLayoutScopeForTests', () => {
  test('forgets the active identity, so the next enter of the same identity is not a no-op', () => {
    enterWorkspaceLayout(A.user, A.slot)
    useWorkspaceStore.setState({ panes: ['live'] })
    resetWorkspaceLayoutScopeForTests()
    data.set(workspaceLayoutKey(A.user, A.slot), JSON.stringify({ panes: ['from-storage'], dockLayout: null }))
    enterWorkspaceLayout(A.user, A.slot)
    expect(storeLayout().panes).toEqual(['from-storage'])
  })
})
