import { beforeAll, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import type { Session } from '@shared/types'
import type { BoardColumn } from '../lib/sessionBoard'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: BoardCard } = await import('../components/BoardCard')

const APPROVAL_SUMMARY = 'Running bash\nDo you want to proceed?\n> 1. Yes\n  2. No'
const OPEN_QUESTION = 'Keep the old API or remove it?'

const baseSession: Session = {
  id: 'session-1',
  name: 'alpha',
  tmuxWindow: 'agentboard:1',
  projectPath: '/tmp/alpha',
  status: 'permission',
  lastActivity: '2026-11-09T10:00:00.000Z',
  createdAt: '2026-11-09T09:00:00.000Z',
  source: 'managed',
  agentType: 'claude',
  activitySummary: APPROVAL_SUMMARY,
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

function render(props: Partial<Parameters<typeof BoardCard>[0]> & { session: Session; column: BoardColumn }) {
  const handlers = {
    onOpen: mock((_id: string) => {}),
    onQuickReply: mock((_id: string, _action: 'allow' | 'deny') => {}),
  }
  let renderer: ReactTestRenderer | undefined
  act(() => {
    renderer = TestRenderer.create(<BoardCard {...handlers} {...props} />)
  })
  return { renderer: renderer!, root: renderer!.root, ...handlers }
}

function card(root: ReactTestInstance): ReactTestInstance {
  return root.findByProps({ 'data-testid': 'board-card' })
}

function buttonLabelled(root: ReactTestInstance, label: string): ReactTestInstance | undefined {
  return root
    .findAllByType('button')
    .find((node) => node.children.join('') === label)
}

function buttonLabels(root: ReactTestInstance): string[] {
  return root.findAllByType('button').map((node) => node.children.join(''))
}

describe('BoardCard', () => {
  test('clicking the card calls onOpen with the session id', () => {
    const { root, onOpen, onQuickReply } = render({ session: baseSession, column: 'running' })
    act(() => {
      card(root).props.onClick()
    })
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onOpen.mock.calls[0]?.[0]).toBe('session-1')
    expect(onQuickReply).not.toHaveBeenCalled()
  })

  test('attention card with a quick-replyable prompt shows Allow and Deny', () => {
    const { root } = render({ session: baseSession, column: 'attention' })
    expect(buttonLabels(root)).toEqual(['Deny', 'Allow'])
    expect(buttonLabelled(root, 'Open')).toBeUndefined()
  })

  test('Allow calls onQuickReply with allow and does not call onOpen', () => {
    const { root, onOpen, onQuickReply } = render({ session: baseSession, column: 'attention' })
    const allow = buttonLabelled(root, 'Allow')!
    act(() => {
      allow.props.onClick({ stopPropagation: () => {} })
    })
    expect(onQuickReply).toHaveBeenCalledTimes(1)
    expect(onQuickReply.mock.calls[0]).toEqual(['session-1', 'allow'])
    expect(onOpen).not.toHaveBeenCalled()
  })

  test('Deny calls onQuickReply with deny and does not call onOpen', () => {
    const { root, onOpen, onQuickReply } = render({ session: baseSession, column: 'attention' })
    const deny = buttonLabelled(root, 'Deny')!
    act(() => {
      deny.props.onClick({ stopPropagation: () => {} })
    })
    expect(onQuickReply.mock.calls[0]).toEqual(['session-1', 'deny'])
    expect(onOpen).not.toHaveBeenCalled()
  })

  test('attention card with an open question shows a single Open button and no Allow/Deny', () => {
    const session = { ...baseSession, activitySummary: OPEN_QUESTION }
    const { root, onOpen, onQuickReply } = render({ session, column: 'attention' })
    expect(buttonLabels(root)).toEqual(['Open'])
    expect(buttonLabelled(root, 'Allow')).toBeUndefined()
    expect(buttonLabelled(root, 'Deny')).toBeUndefined()
    act(() => {
      buttonLabelled(root, 'Open')!.props.onClick({ stopPropagation: () => {} })
    })
    expect(onOpen.mock.calls[0]?.[0]).toBe('session-1')
    expect(onQuickReply).not.toHaveBeenCalled()
  })

  test.each(['running', 'review', 'idle'] as const)('non-attention %s card shows no action buttons', (column) => {
    const { root } = render({ session: { ...baseSession, status: 'working' }, column })
    expect(buttonLabels(root)).toEqual([])
  })

  test('touch=false makes the card draggable', () => {
    const { root } = render({ session: baseSession, column: 'running', touch: false })
    expect(card(root).props.draggable).toBe(true)
  })

  test('default touch (unset) makes the card draggable', () => {
    const { root } = render({ session: baseSession, column: 'running' })
    expect(card(root).props.draggable).toBe(true)
  })

  test('touch=true disables dragging', () => {
    const { root } = render({ session: baseSession, column: 'running', touch: true })
    expect(card(root).props.draggable).toBe(false)
  })

  test('preview shows activitySummary', () => {
    const session = { ...baseSession, activitySummary: 'summary text', lastUserMessage: 'user text' }
    const { renderer } = render({ session, column: 'running' })
    expect(JSON.stringify(renderer.toJSON())).toContain('summary text')
    expect(JSON.stringify(renderer.toJSON())).not.toContain('user text')
  })

  test('preview falls back to lastUserMessage when activitySummary is missing', () => {
    const session: Session = { ...baseSession, activitySummary: undefined, lastUserMessage: 'fix the tests' }
    const { renderer } = render({ session, column: 'review' })
    expect(JSON.stringify(renderer.toJSON())).toContain('fix the tests')
  })
})
