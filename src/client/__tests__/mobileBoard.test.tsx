import { beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { Session } from '@shared/types'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: MobileBoard } = await import('../components/MobileBoard')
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
    agentType: 'claude',
  }
}

const ATTENTION = makeSession('attn', 'permission')
const RUNNING = makeSession('run', 'working')

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  useSessionStore.setState({ unreadSessionIds: [] })
})

function renderMobile(sessions: Session[]) {
  const onClose = mock(() => {})
  const onOpen = mock((_id: string) => {})
  const onQuickReply = mock((_id: string, _action: 'allow' | 'deny') => {})
  let renderer: TestRenderer.ReactTestRenderer | undefined
  act(() => {
    renderer = TestRenderer.create(
      <MobileBoard sessions={sessions} onClose={onClose} onOpen={onOpen} onQuickReply={onQuickReply} />
    )
  })
  return { root: renderer!.root, onClose }
}

function tabs(root: ReactTestInstance): ReactTestInstance[] {
  return root.findAllByProps({ role: 'tab' }).filter((node) => node.type === 'button')
}

function selectedTabIndex(root: ReactTestInstance): number {
  return tabs(root).findIndex((node) => node.props['aria-selected'] === true)
}

function cardIds(root: ReactTestInstance): string[] {
  return root
    .findAllByProps({ 'data-testid': 'board-card' })
    .filter((node) => node.type === 'div')
    .map((node) => node.props['data-session-id'] as string)
}

function touchStart(root: ReactTestInstance, x: number, y: number) {
  const scroller = root.findByProps({ className: 'mobile-scroll-y flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-4' })
  act(() => {
    scroller.props.onTouchStart({ touches: [{ clientX: x, clientY: y }] })
  })
}

function touchEnd(root: ReactTestInstance, x: number, y: number) {
  const scroller = root.findByProps({ className: 'mobile-scroll-y flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-4' })
  act(() => {
    scroller.props.onTouchEnd({ changedTouches: [{ clientX: x, clientY: y }] })
  })
}

function swipe(root: ReactTestInstance, dx: number, dy = 0) {
  touchStart(root, 200, 300)
  touchEnd(root, 200 + dx, 300 + dy)
}

describe('MobileBoard initial column', () => {
  test('starts on attention when there are attention sessions', () => {
    const { root } = renderMobile([RUNNING, ATTENTION])
    expect(selectedTabIndex(root)).toBe(0)
    expect(cardIds(root)).toEqual(['attn'])
  })

  test('starts on running when there are no attention sessions', () => {
    const { root } = renderMobile([RUNNING])
    expect(selectedTabIndex(root)).toBe(1)
    expect(cardIds(root)).toEqual(['run'])
  })

  test('tabs show the count for each column', () => {
    const { root } = renderMobile([RUNNING, ATTENTION])
    const labels = tabs(root).map((node) => node.children.join(''))
    expect(labels).toEqual(['Needs you 1', 'Running 1', 'To review 0', 'Idle 0'])
  })
})

describe('MobileBoard tabs', () => {
  test('tapping a tab changes the visible column', () => {
    const { root } = renderMobile([RUNNING, ATTENTION])
    act(() => {
      tabs(root)[3]!.props.onClick()
    })
    expect(selectedTabIndex(root)).toBe(3)
    expect(cardIds(root)).toEqual([])
    act(() => {
      tabs(root)[1]!.props.onClick()
    })
    expect(cardIds(root)).toEqual(['run'])
  })
})

describe('MobileBoard swipe', () => {
  test('a left swipe over 50px moves to the next column', () => {
    const { root } = renderMobile([RUNNING, ATTENTION])
    swipe(root, -80)
    expect(selectedTabIndex(root)).toBe(1)
  })

  test('a right swipe over 50px moves to the previous column', () => {
    const { root } = renderMobile([RUNNING, ATTENTION])
    swipe(root, -80)
    swipe(root, 80)
    expect(selectedTabIndex(root)).toBe(0)
  })

  test('a swipe under 50px does nothing', () => {
    const { root } = renderMobile([RUNNING, ATTENTION])
    swipe(root, -40)
    expect(selectedTabIndex(root)).toBe(0)
  })

  test('a mostly-vertical swipe does nothing', () => {
    const { root } = renderMobile([RUNNING, ATTENTION])
    swipe(root, -60, 100)
    expect(selectedTabIndex(root)).toBe(0)
  })

  test('a swipe past either end stays on the last or first column', () => {
    const { root } = renderMobile([RUNNING, ATTENTION])
    swipe(root, 80)
    expect(selectedTabIndex(root)).toBe(0)
    for (let i = 0; i < 5; i++) swipe(root, -80)
    expect(selectedTabIndex(root)).toBe(3)
  })
})

describe('MobileBoard close', () => {
  test('the close button calls onClose', () => {
    const { root, onClose } = renderMobile([ATTENTION])
    const close = root.findAll((node) => node.type === 'button' && node.props['aria-label'] === 'Close board')[0]!
    act(() => {
      close.props.onClick()
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
