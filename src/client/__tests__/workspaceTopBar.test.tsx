import { afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { Session } from '@shared/types'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: WorkspaceTopBar } = await import('../components/WorkspaceTopBar')
const { useWorkspaceStore } = await import('../stores/workspaceStore')
const { useSessionStore } = await import('../stores/sessionStore')

function makeSession(id: string, status: Session['status']): Session {
  return {
    id,
    name: id,
    tmuxWindow: `agentboard:${id}`,
    projectPath: '/tmp/project',
    status,
    lastActivity: '2026-11-09T10:00:00.000Z',
    createdAt: '2026-11-09T09:00:00.000Z',
    source: 'managed',
  }
}

const ATTENTION = makeSession('s1', 'permission')
const WORKING = makeSession('s2', 'working')

const HINT = (count: number) =>
  `${count} open. Click a session to preview it, drag it onto the compass to split.`

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  useWorkspaceStore.setState({
    view: 'terminal',
    panes: [],
    sidebarCollapsed: false,
    filePanelOpen: false,
    mobileBoardOpen: false,
  })
  useSessionStore.setState({ unreadSessionIds: [] })
})

const mounted: TestRenderer.ReactTestRenderer[] = []

afterEach(() => {
  for (const renderer of mounted.splice(0)) {
    act(() => {
      renderer.unmount()
    })
  }
})

function renderBar(sessions: Session[], selectedSessionId: string | null = null) {
  const onOpen = mock((_id: string) => {})
  let renderer: TestRenderer.ReactTestRenderer | undefined
  act(() => {
    renderer = TestRenderer.create(
      <WorkspaceTopBar sessions={sessions} selectedSessionId={selectedSessionId} onOpen={onOpen} />
    )
  })
  mounted.push(renderer!)
  return { root: renderer!.root, onOpen }
}

/** Text children only; composite children such as StatusGlyph are skipped. */
function textOf(node: ReactTestInstance): string {
  return node.children.filter((child): child is string => typeof child === 'string').join('')
}

function countSpans(root: ReactTestInstance): string[] {
  return root.findAllByType('span').map(textOf).filter((text) => /^(Needs you|Running|To review|Idle) /.test(text))
}

function nextButton(root: ReactTestInstance): ReactTestInstance | undefined {
  return root.findAllByType('button').find((button) => textOf(button).startsWith('Next waiting on you'))
}

function hintNode(root: ReactTestInstance): ReactTestInstance | undefined {
  return root.findAllByType('div').find((node) => textOf(node).includes('open. Click a session'))
}

function fileButton(root: ReactTestInstance): ReactTestInstance | undefined {
  return root.findAll((node) => node.type === 'button' && node.props['data-testid'] === 'toggle-file-panel')[0]
}

describe('WorkspaceTopBar', () => {
  test('shows the four status counts', () => {
    const { root } = renderBar([ATTENTION, WORKING, WORKING])
    expect(countSpans(root)).toEqual(['Needs you 1', 'Running 2', 'To review 0', 'Idle 0'])
  })

  test('has no view tabs', () => {
    const { root } = renderBar([ATTENTION])
    expect(root.findAll((node) => typeof node.props['data-testid'] === 'string' && node.props['data-testid'].startsWith('view-tab-'))).toHaveLength(0)
  })

  test('has no grid layout buttons in any view', () => {
    for (const view of ['board', 'terminal'] as const) {
      useWorkspaceStore.setState({ view })
      const { root } = renderBar([ATTENTION])
      expect(root.findAll((node) => node.props['aria-label'] === 'Grid layout')).toHaveLength(0)
    }
  })
})

describe('WorkspaceTopBar in the terminal view', () => {
  test('shows the next-attention control when a session needs you', () => {
    const { root, onOpen } = renderBar([ATTENTION])
    const next = nextButton(root)
    expect(next).toBeDefined()
    expect(textOf(next!)).toBe('Next waiting on you: s1')
    act(() => {
      next!.props.onClick()
    })
    expect(onOpen.mock.calls[0]?.[0]).toBe('s1')
  })

  test('the pane hint is hidden while a next-attention control is shown', () => {
    const { root } = renderBar([ATTENTION])
    expect(hintNode(root)).toBeUndefined()
  })

  test('the selected session is not offered as the next attention session', () => {
    const second = makeSession('s3', 'permission')
    const { root } = renderBar([ATTENTION, second], 's1')
    expect(textOf(nextButton(root)!)).toBe('Next waiting on you: s3')
  })

  test('with nothing needing attention, the pane hint shows the open count', () => {
    useWorkspaceStore.setState({ panes: ['s2'] })
    const { root } = renderBar([WORKING])
    expect(nextButton(root)).toBeUndefined()
    expect(textOf(hintNode(root)!)).toBe(HINT(1))
  })

  test('the pane hint reports the number of open panes', () => {
    useWorkspaceStore.setState({ panes: ['s2', 'x', 'y'] })
    const { root } = renderBar([WORKING])
    expect(textOf(hintNode(root)!)).toBe(HINT(3))
  })

  test('the file panel toggle is shown in the terminal view', () => {
    const { root } = renderBar([WORKING])
    expect(fileButton(root)).toBeDefined()
  })

  test('the file panel toggle flips filePanelOpen', () => {
    const { root } = renderBar([WORKING])
    act(() => {
      fileButton(root)!.props.onClick()
    })
    expect(useWorkspaceStore.getState().filePanelOpen).toBe(true)
  })
})

describe('WorkspaceTopBar in the board view', () => {
  test('shows neither the next-attention control nor the pane hint', () => {
    useWorkspaceStore.setState({ view: 'board' })
    const { root } = renderBar([ATTENTION, WORKING])
    expect(nextButton(root)).toBeUndefined()
    expect(hintNode(root)).toBeUndefined()
  })

  test('the file panel toggle is hidden', () => {
    useWorkspaceStore.setState({ view: 'board' })
    const { root } = renderBar([WORKING])
    expect(fileButton(root)).toBeUndefined()
  })
})
