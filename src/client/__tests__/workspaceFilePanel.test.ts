import { beforeEach, describe, expect, test } from 'bun:test'
import { useWorkspaceStore } from '../stores/workspaceStore'

beforeEach(() => {
  useWorkspaceStore.setState({
    view: 'single',
    panes: [],
    sidebarCollapsed: false,
    filePanelOpen: false,
    maximizedPane: null,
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
})

describe('maximized pane state', () => {
  test('maximizedPane defaults to null', () => {
    expect(useWorkspaceStore.getInitialState().maximizedPane).toBeNull()
  })

  test('toggling a pane maximizes it', () => {
    useWorkspaceStore.getState().toggleMaximizedPane('a')
    expect(useWorkspaceStore.getState().maximizedPane).toBe('a')
  })

  test('toggling the same pane again restores the grid', () => {
    useWorkspaceStore.getState().toggleMaximizedPane('a')
    useWorkspaceStore.getState().toggleMaximizedPane('a')
    expect(useWorkspaceStore.getState().maximizedPane).toBeNull()
  })

  test('toggling a different pane switches the maximized one', () => {
    useWorkspaceStore.getState().toggleMaximizedPane('a')
    useWorkspaceStore.getState().toggleMaximizedPane('b')
    expect(useWorkspaceStore.getState().maximizedPane).toBe('b')
  })

  test('removing the maximized pane clears it', () => {
    useWorkspaceStore.setState({ panes: ['a', 'b'], maximizedPane: 'a' })
    useWorkspaceStore.getState().removeSession('a')
    expect(useWorkspaceStore.getState().maximizedPane).toBeNull()
    expect(useWorkspaceStore.getState().panes).toEqual(['b'])
  })

  test('removing another pane keeps the maximized one', () => {
    useWorkspaceStore.setState({ panes: ['a', 'b'], maximizedPane: 'a' })
    useWorkspaceStore.getState().removeSession('b')
    expect(useWorkspaceStore.getState().maximizedPane).toBe('a')
  })
})

describe('persistence', () => {
  const partialize = useWorkspaceStore.persist.getOptions().partialize as (
    state: ReturnType<typeof useWorkspaceStore.getState>
  ) => Record<string, unknown>

  test('persists filePanelOpen', () => {
    const persisted = partialize({ ...useWorkspaceStore.getInitialState(), filePanelOpen: true })
    expect(persisted.filePanelOpen).toBe(true)
  })

  test('does not persist maximizedPane', () => {
    const persisted = partialize({ ...useWorkspaceStore.getInitialState(), maximizedPane: 'a' })
    expect('maximizedPane' in persisted).toBe(false)
  })
})
