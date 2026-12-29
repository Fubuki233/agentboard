import { beforeEach, describe, expect, test } from 'bun:test'
import { MAX_PANES, useWorkspaceStore } from '../stores/workspaceStore'

const MAX = 9

beforeEach(() => {
  useWorkspaceStore.setState({
    view: 'terminal',
    panes: [],
    sidebarCollapsed: false,
    sidebarView: 'sessions',
    dockLayout: null,
    mobileBoardOpen: false,
    pinRequest: null,
    flashRequest: null,
  })
})

const panes = () => useWorkspaceStore.getState().panes
const fill = (count: number, prefix = 'p') => {
  useWorkspaceStore.setState({ panes: Array.from({ length: count }, (_, i) => `${prefix}${i}`) })
}

describe('workspaceStore defaults', () => {
  test('starts in the terminal view with no panes and the sidebar expanded', () => {
    // getInitialState, not a module-load snapshot: other test files may mutate
    // the shared store before this file's tests run.
    const initial = useWorkspaceStore.getInitialState()
    expect(initial.view).toBe('terminal')
    expect(initial.panes).toEqual([])
    expect(initial.sidebarCollapsed).toBe(false)
    expect(initial.sidebarView).toBe('sessions')
    expect(initial.dockLayout).toBeNull()
    expect(initial.pinRequest).toBeNull()
    expect(initial.flashRequest).toBeNull()
  })

  test('has no layout or slot fields', () => {
    const state = useWorkspaceStore.getState() as unknown as Record<string, unknown>
    expect('layout' in state).toBe(false)
    expect('slots' in state).toBe(false)
  })

  test('MAX_PANES is 9', () => {
    expect(MAX_PANES).toBe(MAX)
  })
})

describe('addSession', () => {
  test('appends a session and returns true', () => {
    expect(useWorkspaceStore.getState().addSession('a')).toBe(true)
    expect(useWorkspaceStore.getState().addSession('b')).toBe(true)
    expect(panes()).toEqual(['a', 'b'])
  })

  test('an already included session returns true without duplicating', () => {
    useWorkspaceStore.getState().addSession('a')
    useWorkspaceStore.getState().addSession('b')
    expect(useWorkspaceStore.getState().addSession('a')).toBe(true)
    expect(panes()).toEqual(['a', 'b'])
  })

  test('an already included session returns true even at MAX_PANES', () => {
    fill(MAX)
    expect(useWorkspaceStore.getState().addSession('p3')).toBe(true)
    expect(panes()).toHaveLength(MAX)
  })

  test('at MAX_PANES returns false and leaves the panes unchanged', () => {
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

describe('setPanes', () => {
  test('replaces the whole pane list in the given order', () => {
    useWorkspaceStore.setState({ panes: ['a', 'b'] })
    useWorkspaceStore.getState().setPanes(['c', 'a'])
    expect(panes()).toEqual(['c', 'a'])
  })
})

describe('requestPin', () => {
  test('stores the session id to pin', () => {
    useWorkspaceStore.getState().requestPin('s1')
    expect(useWorkspaceStore.getState().pinRequest).toBe('s1')
  })

  test('null clears the request', () => {
    useWorkspaceStore.getState().requestPin('s1')
    useWorkspaceStore.getState().requestPin(null)
    expect(useWorkspaceStore.getState().pinRequest).toBeNull()
  })
})

describe('requestFlash', () => {
  test('the first request stores the id with nonce 1', () => {
    useWorkspaceStore.getState().requestFlash('a')
    expect(useWorkspaceStore.getState().flashRequest).toEqual({ id: 'a', nonce: 1 })
  })

  test('repeating the same id increments the nonce', () => {
    useWorkspaceStore.getState().requestFlash('a')
    useWorkspaceStore.getState().requestFlash('a')
    expect(useWorkspaceStore.getState().flashRequest).toEqual({ id: 'a', nonce: 2 })
  })

  test('a different id also increments the nonce', () => {
    useWorkspaceStore.getState().requestFlash('a')
    useWorkspaceStore.getState().requestFlash('b')
    expect(useWorkspaceStore.getState().flashRequest).toEqual({ id: 'b', nonce: 2 })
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
  test('setView changes between board and terminal', () => {
    useWorkspaceStore.getState().setView('board')
    expect(useWorkspaceStore.getState().view).toBe('board')
    useWorkspaceStore.getState().setView('terminal')
    expect(useWorkspaceStore.getState().view).toBe('terminal')
  })

  test('selectSidebarView opens another view, collapses the shown one and reopens it', () => {
    const select = (view: 'files') => useWorkspaceStore.getState().selectSidebarView(view)
    select('files')
    expect(useWorkspaceStore.getState()).toMatchObject({ sidebarView: 'files', sidebarCollapsed: false })
    select('files')
    expect(useWorkspaceStore.getState()).toMatchObject({ sidebarView: 'files', sidebarCollapsed: true })
    select('files')
    expect(useWorkspaceStore.getState()).toMatchObject({ sidebarView: 'files', sidebarCollapsed: false })
  })

  test('showFilePanel shows files even when collapsed, and keeps them open', () => {
    useWorkspaceStore.setState({ sidebarCollapsed: true })
    useWorkspaceStore.getState().showFilePanel()
    useWorkspaceStore.getState().showFilePanel()
    expect(useWorkspaceStore.getState()).toMatchObject({ sidebarView: 'files', sidebarCollapsed: false })
  })
})

describe('new session requests', () => {
  test('A9: openNewSession switches to the terminal view and repeats with a new nonce', () => {
    useWorkspaceStore.setState({ view: 'board' })
    useWorkspaceStore.getState().openNewSession('/work/a')
    const first = useWorkspaceStore.getState().newSessionRequest
    expect(useWorkspaceStore.getState().view).toBe('terminal')
    expect(first?.cwd).toBe('/work/a')

    useWorkspaceStore.getState().openNewSession('/work/a')
    expect(useWorkspaceStore.getState().newSessionRequest?.nonce).not.toBe(first?.nonce)
  })

  test('A9: openChat can ask to replace the new session tab', () => {
    useWorkspaceStore.getState().openChat('c1', { replaceNewSession: true })
    expect(useWorkspaceStore.getState().chatRequest).toMatchObject({
      chatId: 'c1',
      replaceNewSession: true,
    })
  })
})

describe('persisted state migration', () => {
  // The persist options are typed loosely; this is the documented migrate hook.
  const persistOptions = useWorkspaceStore.persist.getOptions()
  const migrate = persistOptions.migrate as (
    persisted: unknown,
    version: number
  ) => Record<string, unknown>

  test('persist version is 4', () => {
    expect(persistOptions.version).toBe(4)
  })

  test('version 3 gains the sessions view and keeps the collapse and terminal height', () => {
    const migrated = migrate(
      { view: 'terminal', sidebarCollapsed: true, filePanelOpen: true, bottomTerminalHeight: 420 },
      3
    )
    expect(migrated).toMatchObject({ sidebarView: 'sessions', sidebarCollapsed: true, bottomTerminalHeight: 420 })
  })

  test('version 0 slots become a compact panes list with no dock layout', () => {
    const migrated = migrate({ view: 'board', slots: ['a', null, 'b'] }, 0)
    expect(migrated.panes).toEqual(['a', 'b'])
    expect(migrated.dockLayout).toBeNull()
    expect(migrated.view).toBe('board')
  })

  test('version 0 slots are capped at MAX_PANES', () => {
    const slots = Array.from({ length: MAX + 3 }, (_, i) => `s${i}`)
    const migrated = migrate({ view: 'terminal', slots }, 0)
    expect(migrated.panes).toEqual(slots.slice(0, MAX))
  })

  test('version 0 without slots migrates to no panes', () => {
    const migrated = migrate({ view: 'board' }, 0)
    expect(migrated.panes).toEqual([])
  })

  test('version 0 multi and single views become terminal', () => {
    expect(migrate({ view: 'multi', slots: [] }, 0).view).toBe('terminal')
    expect(migrate({ view: 'single', slots: [] }, 0).view).toBe('terminal')
  })

  test('version 1 keeps panes and dock layout', () => {
    const layout = { panels: ['a'] }
    const migrated = migrate({ view: 'terminal', panes: ['a', 'b'], dockLayout: layout }, 1)
    expect(migrated.panes).toEqual(['a', 'b'])
    expect(migrated.dockLayout).toEqual(layout)
  })

  test('any view other than board becomes terminal', () => {
    expect(migrate({ view: 'multi', panes: [] }, 1).view).toBe('terminal')
    expect(migrate({ view: 'something-else', panes: [] }, 2).view).toBe('terminal')
  })

  test('the board view survives migration', () => {
    expect(migrate({ view: 'board', panes: [] }, 2).view).toBe('board')
  })
})
