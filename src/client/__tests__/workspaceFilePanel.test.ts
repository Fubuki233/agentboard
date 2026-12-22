import { beforeEach, describe, expect, test } from 'bun:test'
import { MAX_PANES, useWorkspaceStore } from '../stores/workspaceStore'

beforeEach(() => {
  useWorkspaceStore.setState({
    view: 'terminal',
    panes: [],
    sidebarCollapsed: false,
    filePanelOpen: false,
    filePanelFocusRequest: false,
    filePanelCovered: false,
    dockLayout: null,
    mobileBoardOpen: false,
  })
})

describe('file panel state', () => {
  test('filePanelOpen defaults to false', () => {
    expect(useWorkspaceStore.getInitialState().filePanelOpen).toBe(false)
  })

  test('toggleFilePanel flips the flag each time', () => {
    useWorkspaceStore.getState().toggleFilePanel()
    expect(useWorkspaceStore.getState().filePanelOpen).toBe(true)
    useWorkspaceStore.getState().toggleFilePanel()
    expect(useWorkspaceStore.getState().filePanelOpen).toBe(false)
  })

  test('toggleFilePanel brings a covered explorer forward instead of closing it', () => {
    useWorkspaceStore.setState({ filePanelOpen: true, filePanelCovered: true })
    useWorkspaceStore.getState().toggleFilePanel()
    expect(useWorkspaceStore.getState()).toMatchObject({ filePanelOpen: true, filePanelFocusRequest: true })
  })

  test('showFilePanel asks for focus even when the explorer is already open', () => {
    useWorkspaceStore.setState({ filePanelOpen: true })
    useWorkspaceStore.getState().showFilePanel()
    expect(useWorkspaceStore.getState()).toMatchObject({ filePanelOpen: true, filePanelFocusRequest: true })
    useWorkspaceStore.getState().clearFilePanelFocusRequest()
    expect(useWorkspaceStore.getState().filePanelFocusRequest).toBe(false)
  })
})

describe('dock layout state', () => {
  test('dockLayout defaults to null', () => {
    expect(useWorkspaceStore.getInitialState().dockLayout).toBeNull()
  })

  test('setDockLayout stores the given layout', () => {
    const layout = { grid: { root: { type: 'branch' } }, panels: ['a', 'b'] }
    useWorkspaceStore.getState().setDockLayout(layout)
    expect(useWorkspaceStore.getState().dockLayout).toBe(layout)
  })

  test('setDockLayout can clear the stored layout', () => {
    useWorkspaceStore.getState().setDockLayout({ panels: ['a'] })
    useWorkspaceStore.getState().setDockLayout(null)
    expect(useWorkspaceStore.getState().dockLayout).toBeNull()
  })
})

describe('persistence', () => {
  const partialize = useWorkspaceStore.persist.getOptions().partialize as (
    state: ReturnType<typeof useWorkspaceStore.getState>
  ) => Record<string, unknown>

  test('persists view, sidebar and file panel; panes and dock layout are saved per identity', () => {
    const persisted = partialize({
      ...useWorkspaceStore.getInitialState(),
      view: 'board',
      panes: ['a'],
      sidebarCollapsed: true,
      filePanelOpen: true,
      portsPanelOpen: true,
      dockLayout: { panels: ['a'] },
    })
    expect(persisted).toEqual({
      view: 'board',
      sidebarCollapsed: true,
      filePanelOpen: true,
      portsPanelOpen: true,
      bottomTerminalOpen: false,
      bottomTerminalHeight: 280,
    })
  })

  test('does not persist mobileBoardOpen', () => {
    const persisted = partialize({ ...useWorkspaceStore.getInitialState(), mobileBoardOpen: true })
    expect('mobileBoardOpen' in persisted).toBe(false)
  })
})

describe('version 0 migration', () => {
  const migrate = useWorkspaceStore.persist.getOptions().migrate as (
    persisted: unknown,
    version: number
  ) => Record<string, unknown>

  test('slots become panes without nulls, capped at MAX_PANES', () => {
    const slots = Array.from({ length: MAX_PANES + 3 }, (_, i) => (i % 2 === 0 ? null : `s${i}`))
    const migrated = migrate({ view: 'multi', slots }, 0)
    const panes = migrated.panes as string[]
    expect(panes.every((id) => typeof id === 'string')).toBe(true)
    expect(panes.length).toBeLessThanOrEqual(MAX_PANES)
    expect(panes[0]).toBe('s1')
  })

  test('migrated state has no dock layout and the file panel closed', () => {
    const migrated = migrate({ view: 'single', slots: ['a'] }, 0)
    expect(migrated.dockLayout).toBeNull()
    expect(migrated.filePanelOpen).toBe(false)
  })
})

describe('MAX_PANES', () => {
  test('is exported as 9 from the store module', () => {
    expect(MAX_PANES).toBe(9)
  })
})
