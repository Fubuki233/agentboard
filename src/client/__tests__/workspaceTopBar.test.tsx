import { beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { Session } from '@shared/types'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: WorkspaceTopBar } = await import('../components/WorkspaceTopBar')
const { useWorkspaceStore } = await import('../stores/workspaceStore')
const { useSessionStore } = await import('../stores/sessionStore')
const { SESSION_DRAG_TYPE } = await import('../lib/sessionDrag')

const session: Session = {
  id: 's1',
  name: 's1',
  tmuxWindow: 'agentboard:s1',
  projectPath: '/tmp/project',
  status: 'permission',
  lastActivity: '2026-11-09T10:00:00.000Z',
  createdAt: '2026-11-09T09:00:00.000Z',
  source: 'managed',
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  useWorkspaceStore.setState({
    view: 'single',
    layout: '2x2',
    slots: [null, null, null, null],
    mobileBoardOpen: false,
  })
  useSessionStore.setState({ unreadSessionIds: [] })
})

function renderBar(sessions: Session[] = [session]) {
  const onOpen = mock((_id: string) => {})
  let renderer: TestRenderer.ReactTestRenderer | undefined
  act(() => {
    renderer = TestRenderer.create(
      <WorkspaceTopBar sessions={sessions} selectedSessionId={null} shortcutPrefix="Alt+" onOpen={onOpen} />
    )
  })
  return { root: renderer!.root }
}

function tab(root: ReactTestInstance, view: 'board' | 'multi' | 'single'): ReactTestInstance {
  return root.findByProps({ 'data-testid': `view-tab-${view}` })
}

function fakeDropEvent(payload: string | null) {
  return {
    preventDefault: () => {},
    dataTransfer: {
      types: [SESSION_DRAG_TYPE],
      getData: (type: string) => (type === SESSION_DRAG_TYPE && payload ? payload : ''),
    },
  }
}

describe('WorkspaceTopBar view tabs', () => {
  test('board, multi and single tabs are rendered', () => {
    const { root } = renderBar()
    for (const view of ['board', 'multi', 'single'] as const) {
      expect(tab(root, view)).toBeDefined()
    }
  })

  test.each(['board', 'multi', 'single'] as const)('clicking the %s tab sets the workspace view', (view) => {
    const { root } = renderBar()
    act(() => {
      tab(root, view).props.onClick()
    })
    expect(useWorkspaceStore.getState().view).toBe(view)
    expect(tab(root, view).props['aria-selected']).toBe(true)
  })

  test('multi tab shows the placed count when above zero', () => {
    useWorkspaceStore.setState({ slots: ['a', null, 'b', null] })
    const { root } = renderBar()
    expect(tab(root, 'multi').children.join('')).toBe('Multi-terminal 2')
  })

  test('multi tab shows no count when nothing is placed', () => {
    const { root } = renderBar()
    expect(tab(root, 'multi').children.join('')).toBe('Multi-terminal')
  })

  test('dropping a session on the multi tab places it in the first empty slot', () => {
    useWorkspaceStore.setState({ slots: ['existing', null, null, null] })
    const { root } = renderBar()
    act(() => {
      tab(root, 'multi').props.onDrop(fakeDropEvent('s1'))
    })
    expect(useWorkspaceStore.getState().slots).toEqual(['existing', 's1', null, null])
  })

  test('dropping on a non-multi tab does not place the session', () => {
    const { root } = renderBar()
    act(() => {
      tab(root, 'single').props.onDrop(fakeDropEvent('s1'))
    })
    expect(useWorkspaceStore.getState().slots).toEqual([null, null, null, null])
  })

  test('a drop with no session payload places nothing', () => {
    const { root } = renderBar()
    act(() => {
      tab(root, 'multi').props.onDrop(fakeDropEvent(null))
    })
    expect(useWorkspaceStore.getState().slots).toEqual([null, null, null, null])
  })
})

describe('WorkspaceTopBar layout buttons', () => {
  function layoutGroup(root: ReactTestInstance): ReactTestInstance[] {
    return root.findAllByProps({ role: 'group' }).filter((node) => node.props['aria-label'] === 'Grid layout')
  }

  test('layout buttons are shown only in the multi view', () => {
    const { root } = renderBar()
    expect(layoutGroup(root)).toHaveLength(0)
    act(() => {
      tab(root, 'multi').props.onClick()
    })
    expect(layoutGroup(root)).toHaveLength(1)
    act(() => {
      tab(root, 'board').props.onClick()
    })
    expect(layoutGroup(root)).toHaveLength(0)
  })
})
