import { beforeAll, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { Session } from '@shared/types'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: BoardCard } = await import('../components/BoardCard')

const baseSession: Session = {
  id: 'session-1',
  name: 'alpha',
  tmuxWindow: 'agentboard:1',
  projectPath: '/work/alpha-project',
  status: 'working',
  lastActivity: '2026-11-09T10:00:00.000Z',
  createdAt: '2026-11-09T09:00:00.000Z',
  source: 'managed',
  agentType: 'claude',
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

function render(session: Session) {
  let renderer: TestRenderer.ReactTestRenderer | undefined
  act(() => {
    renderer = TestRenderer.create(
      <BoardCard
        session={session}
        column="running"
        onOpen={mock((_id: string) => {})}
        onQuickReply={mock((_id: string, _action: 'allow' | 'deny') => {})}
      />
    )
  })
  return renderer!.root
}

function card(root: ReactTestInstance): ReactTestInstance {
  return root.findByProps({ 'data-testid': 'board-card' })
}

function projectBadge(root: ReactTestInstance): ReactTestInstance[] {
  return root.findAll((node) => node.props['data-testid'] === 'board-card-project' && node.type === 'span')
}

describe('BoardCard project badge', () => {
  test('shows the project folder name when projectPath is set', () => {
    const root = render(baseSession)
    const badges = projectBadge(root)
    expect(badges).toHaveLength(1)
    expect(badges[0]!.children.join('')).toBe('alpha-project')
  })

  test('the badge title is the full project path', () => {
    const root = render(baseSession)
    expect(projectBadge(root)[0]!.props.title).toBe('/work/alpha-project')
  })

  test('the card style carries a left border colour when there is a project', () => {
    const root = render(baseSession)
    const style = card(root).props.style as Record<string, string> | undefined
    expect(style).toBeDefined()
    expect(typeof style!.borderLeftColor).toBe('string')
    expect(style!.borderLeftColor.length).toBeGreaterThan(0)
  })

  test('no badge when the project path has no folder name', () => {
    const root = render({ ...baseSession, projectPath: '' })
    expect(projectBadge(root)).toHaveLength(0)
  })

  test('no project colour style when the project path has no folder name', () => {
    const root = render({ ...baseSession, projectPath: '' })
    expect(card(root).props.style).toBeUndefined()
  })
})
