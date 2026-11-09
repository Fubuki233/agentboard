import { beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { Session } from '@shared/types'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: BoardView } = await import('../components/BoardView')
const { useSessionStore } = await import('../stores/sessionStore')

const COLUMNS = ['attention', 'running', 'review', 'idle'] as const

function makeSession(id: string, status: Session['status'], lastActivity: string): Session {
  return {
    id,
    name: id,
    tmuxWindow: `agentboard:${id}`,
    projectPath: '/tmp/project',
    status,
    lastActivity,
    createdAt: '2026-11-09T09:00:00.000Z',
    source: 'managed',
    agentType: 'claude',
  }
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  useSessionStore.setState({ unreadSessionIds: [] })
})

function renderBoard(sessions: Session[]) {
  const onOpen = mock((_id: string) => {})
  const onQuickReply = mock((_id: string, _action: 'allow' | 'deny') => {})
  let renderer: TestRenderer.ReactTestRenderer | undefined
  act(() => {
    renderer = TestRenderer.create(<BoardView sessions={sessions} onOpen={onOpen} onQuickReply={onQuickReply} />)
  })
  return { root: renderer!.root, onOpen }
}

function column(root: ReactTestInstance, name: string): ReactTestInstance {
  return root.findByProps({ 'data-testid': `board-column-${name}` })
}

function cardIds(root: ReactTestInstance, name: string): string[] {
  return column(root, name)
    .findAllByProps({ 'data-testid': 'board-card' })
    .map((node) => node.props['data-session-id'] as string)
}

describe('BoardView', () => {
  test('renders the four columns in order', () => {
    const { root } = renderBoard([])
    for (const name of COLUMNS) {
      expect(column(root, name)).toBeDefined()
    }
  })

  test('empty board renders empty columns with zero counts', () => {
    const { root } = renderBoard([])
    for (const name of COLUMNS) {
      expect(cardIds(root, name)).toEqual([])
    }
  })

  test('places each session in the right column and shows matching counts', () => {
    const sessions = [
      makeSession('perm', 'permission', '2026-11-09T10:00:00.000Z'),
      makeSession('work-1', 'working', '2026-11-09T11:00:00.000Z'),
      makeSession('work-2', 'working', '2026-11-09T12:00:00.000Z'),
      makeSession('idle-1', 'waiting', '2026-11-09T08:00:00.000Z'),
    ]
    const { root } = renderBoard(sessions)
    expect(cardIds(root, 'attention')).toEqual(['perm'])
    expect(cardIds(root, 'running')).toEqual(['work-2', 'work-1'])
    expect(cardIds(root, 'review')).toEqual([])
    expect(cardIds(root, 'idle')).toEqual(['idle-1'])

    const counts = COLUMNS.map((name) => column(root, name).findByType('header').findByType('span').children.join(''))
    expect(counts).toEqual(['1', '2', '0', '1'])
  })

  test('a waiting session marked unread lands in review', () => {
    useSessionStore.setState({ unreadSessionIds: ['done'] })
    const sessions = [
      makeSession('done', 'waiting', '2026-11-09T10:00:00.000Z'),
      makeSession('quiet', 'waiting', '2026-11-09T10:00:00.000Z'),
    ]
    const { root } = renderBoard(sessions)
    expect(cardIds(root, 'review')).toEqual(['done'])
    expect(cardIds(root, 'idle')).toEqual(['quiet'])
  })

  test('a permission session stays in attention even when unread', () => {
    useSessionStore.setState({ unreadSessionIds: ['perm'] })
    const { root } = renderBoard([makeSession('perm', 'permission', '2026-11-09T10:00:00.000Z')])
    expect(cardIds(root, 'attention')).toEqual(['perm'])
    expect(cardIds(root, 'review')).toEqual([])
  })
})
