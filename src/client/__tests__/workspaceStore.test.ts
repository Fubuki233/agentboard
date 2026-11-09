import { beforeEach, describe, expect, test } from 'bun:test'
import { useWorkspaceStore } from '../stores/workspaceStore'

const MAX = 9

beforeEach(() => {
  useWorkspaceStore.setState({
    view: 'single',
    panes: [],
    sidebarCollapsed: false,
    mobileBoardOpen: false,
  })
})

const panes = () => useWorkspaceStore.getState().panes
const fill = (count: number, prefix = 'p') => {
  useWorkspaceStore.setState({ panes: Array.from({ length: count }, (_, i) => `${prefix}${i}`) })
}

describe('workspaceStore defaults', () => {
  test('starts in single view with no panes and the sidebar expanded', () => {
    // getInitialState, not a module-load snapshot: other test files may mutate
    // the shared store before this file's tests run.
    const initial = useWorkspaceStore.getInitialState()
    expect(initial.view).toBe('single')
    expect(initial.panes).toEqual([])
    expect(initial.sidebarCollapsed).toBe(false)
  })

  test('has no layout or slot fields', () => {
    const state = useWorkspaceStore.getState() as unknown as Record<string, unknown>
    expect('layout' in state).toBe(false)
    expect('slots' in state).toBe(false)
  })
})

describe('addSession', () => {
  test('appends a session and returns true', () => {
    expect(useWorkspaceStore.getState().addSession('a')).toBe(true)
    expect(useWorkspaceStore.getState().addSession('b')).toBe(true)
    expect(panes()).toEqual(['a', 'b'])
  })

  test('an already placed session returns true without duplicating', () => {
    useWorkspaceStore.getState().addSession('a')
    useWorkspaceStore.getState().addSession('b')
    expect(useWorkspaceStore.getState().addSession('a')).toBe(true)
    expect(panes()).toEqual(['a', 'b'])
  })

  test('an already placed session returns true even when the grid is full', () => {
    fill(MAX)
    expect(useWorkspaceStore.getState().addSession('p3')).toBe(true)
    expect(panes()).toHaveLength(MAX)
  })

  test('at nine panes returns false and leaves the panes unchanged', () => {
    fill(MAX)
    const before = panes()
    expect(useWorkspaceStore.getState().addSession('extra')).toBe(false)
    expect(panes()).toEqual(before)
  })

  test('the ninth pane is accepted', () => {
    fill(MAX - 1)
    expect(useWorkspaceStore.getState().addSession('last')).toBe(true)
    expect(panes()).toHaveLength(MAX)
  })
})

describe('insertSession', () => {
  test('inserts after the target', () => {
    useWorkspaceStore.setState({ panes: ['a', 'b', 'c'] })
    expect(useWorkspaceStore.getState().insertSession('x', 'a', 'after')).toBe(true)
    expect(panes()).toEqual(['a', 'x', 'b', 'c'])
  })

  test('inserts before the target', () => {
    useWorkspaceStore.setState({ panes: ['a', 'b', 'c'] })
    expect(useWorkspaceStore.getState().insertSession('x', 'b', 'before')).toBe(true)
    expect(panes()).toEqual(['a', 'x', 'b', 'c'])
  })

  test('moves an already placed session next to the target', () => {
    useWorkspaceStore.setState({ panes: ['a', 'b', 'c'] })
    expect(useWorkspaceStore.getState().insertSession('a', 'c', 'after')).toBe(true)
    expect(panes()).toEqual(['b', 'c', 'a'])
  })

  test('moving a placed session works even when the grid is full', () => {
    fill(MAX)
    expect(useWorkspaceStore.getState().insertSession('p0', 'p8', 'after')).toBe(true)
    expect(panes()).toHaveLength(MAX)
    expect(panes()[MAX - 1]).toBe('p0')
  })

  test('returns false when the id equals the target', () => {
    useWorkspaceStore.setState({ panes: ['a', 'b'] })
    expect(useWorkspaceStore.getState().insertSession('a', 'a', 'before')).toBe(false)
    expect(panes()).toEqual(['a', 'b'])
  })

  test('returns false when the target is absent', () => {
    useWorkspaceStore.setState({ panes: ['a', 'b'] })
    expect(useWorkspaceStore.getState().insertSession('x', 'missing', 'after')).toBe(false)
    expect(panes()).toEqual(['a', 'b'])
  })

  test('returns false for a new session when the grid is full', () => {
    fill(MAX)
    const before = panes()
    expect(useWorkspaceStore.getState().insertSession('extra', 'p0', 'before')).toBe(false)
    expect(panes()).toEqual(before)
  })
})

describe('replaceSession', () => {
  test('a new session takes the target index and the target leaves', () => {
    useWorkspaceStore.setState({ panes: ['a', 'b', 'c'] })
    expect(useWorkspaceStore.getState().replaceSession('x', 'b')).toBe(true)
    expect(panes()).toEqual(['a', 'x', 'c'])
  })

  test('a placed session swaps with the target', () => {
    useWorkspaceStore.setState({ panes: ['a', 'b', 'c'] })
    expect(useWorkspaceStore.getState().replaceSession('c', 'a')).toBe(true)
    expect(panes()).toEqual(['c', 'b', 'a'])
  })

  test('returns false when the id equals the target', () => {
    useWorkspaceStore.setState({ panes: ['a', 'b'] })
    expect(useWorkspaceStore.getState().replaceSession('a', 'a')).toBe(false)
    expect(panes()).toEqual(['a', 'b'])
  })

  test('returns false when the target is absent', () => {
    useWorkspaceStore.setState({ panes: ['a', 'b'] })
    expect(useWorkspaceStore.getState().replaceSession('x', 'missing')).toBe(false)
    expect(panes()).toEqual(['a', 'b'])
  })
})

describe('removeSession', () => {
  test('removes the session and shrinks the array', () => {
    useWorkspaceStore.setState({ panes: ['a', 'b', 'c'] })
    useWorkspaceStore.getState().removeSession('b')
    expect(panes()).toEqual(['a', 'c'])
  })

  test('is a no-op for a session not placed', () => {
    useWorkspaceStore.setState({ panes: ['a', 'b'] })
    useWorkspaceStore.getState().removeSession('zzz')
    expect(panes()).toEqual(['a', 'b'])
  })
})

describe('pruneSessions', () => {
  test('filters out ids that are not in the valid set, keeping order', () => {
    useWorkspaceStore.setState({ panes: ['a', 'b', 'c', 'd'] })
    useWorkspaceStore.getState().pruneSessions(new Set(['a', 'c']))
    expect(panes()).toEqual(['a', 'c'])
  })

  test('an empty valid set clears every pane', () => {
    useWorkspaceStore.setState({ panes: ['a', 'b'] })
    useWorkspaceStore.getState().pruneSessions(new Set())
    expect(panes()).toEqual([])
  })

  test('keeps everything when all ids are valid', () => {
    useWorkspaceStore.setState({ panes: ['a', 'b'] })
    useWorkspaceStore.getState().pruneSessions(new Set(['a', 'b']))
    expect(panes()).toEqual(['a', 'b'])
  })
})

describe('view and sidebar state', () => {
  test('setView changes the view', () => {
    useWorkspaceStore.getState().setView('multi')
    expect(useWorkspaceStore.getState().view).toBe('multi')
  })

  test('toggleSidebar flips the collapsed flag each time', () => {
    useWorkspaceStore.getState().toggleSidebar()
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(true)
    useWorkspaceStore.getState().toggleSidebar()
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(false)
  })
})

describe('persisted state migration', () => {
  // The persist options are typed loosely; this is the documented migrate hook.
  const migrate = useWorkspaceStore.persist.getOptions().migrate as (
    persisted: unknown,
    version: number
  ) => { view: string; panes: string[]; sidebarCollapsed: boolean }

  test('version 0 slots become a compact panes list', () => {
    const migrated = migrate({ view: 'multi', slots: ['a', null, 'b'] }, 0)
    expect(migrated.view).toBe('multi')
    expect(migrated.panes).toEqual(['a', 'b'])
    expect(migrated.sidebarCollapsed).toBe(false)
  })

  test('version 0 without slots migrates to no panes', () => {
    const migrated = migrate({ view: 'board' }, 0)
    expect(migrated.panes).toEqual([])
  })

  test('the current version passes persisted state through unchanged', () => {
    const persisted = { view: 'board', panes: ['x'], sidebarCollapsed: true }
    expect(migrate(persisted, 1)).toEqual(persisted)
  })
})
