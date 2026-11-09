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

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  useWorkspaceStore.setState({ view: 'single', panes: [], sidebarCollapsed: false, mobileBoardOpen: false })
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
    for (const view of ['board', 'multi', 'single'] as const) {
      useWorkspaceStore.setState({ view })
      const { root } = renderBar([ATTENTION])
      expect(root.findAll((node) => node.props['aria-label'] === 'Grid layout')).toHaveLength(0)
    }
  })

  test('single view offers the next attention session', () => {
    const { root, onOpen } = renderBar([ATTENTION])
    const next = root.findAllByType('button').find((button) => textOf(button).startsWith('Next waiting on you'))
    expect(next).toBeDefined()
    expect(textOf(next!)).toBe('Next waiting on you: s1')
    act(() => {
      next!.props.onClick()
    })
    expect(onOpen.mock.calls[0]?.[0]).toBe('s1')
  })

  test('the selected session is not offered as the next attention session', () => {
    const second = makeSession('s3', 'permission')
    const { root } = renderBar([ATTENTION, second], 's1')
    const next = root.findAllByType('button').find((button) => textOf(button).startsWith('Next waiting on you'))
    expect(textOf(next!)).toBe('Next waiting on you: s3')
  })

  test('no next-attention button when nothing needs attention', () => {
    const { root } = renderBar([WORKING])
    const next = root.findAllByType('button').find((button) => textOf(button).startsWith('Next waiting on you'))
    expect(next).toBeUndefined()
  })

  test('multi view shows the pane count hint instead of the next-attention button', () => {
    useWorkspaceStore.setState({ view: 'multi', panes: ['s2'] })
    const { root } = renderBar([ATTENTION, WORKING])
    expect(root.findAllByType('button').find((button) => textOf(button).startsWith('Next waiting'))).toBeUndefined()
    const hint = root.findAllByType('div').find((node) => textOf(node).includes('open. Drag a tab'))
    expect(hint).toBeDefined()
    expect(textOf(hint!)).toBe('1 open. Drag a tab or session over a pane and aim at the compass.')
  })
})
