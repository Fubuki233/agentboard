import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { Session } from '@shared/types'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: BoardCard } = await import('../components/BoardCard')
const { default: BoardView } = await import('../components/BoardView')

const globalAny = globalThis as Record<string, unknown>
const originalWindow = globalAny.window

interface Scheduled {
  delay: number
  callback: () => void
}

/** Timers BoardView schedules through window; callbacks are recorded, not run. */
let scheduled: Scheduled[] = []

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  scheduled = []
  globalAny.window = {
    setTimeout: (callback: () => void, delay: number) => {
      scheduled.push({ delay, callback })
      return scheduled.length
    },
    clearTimeout: () => {},
  }
})

afterAll(() => {
  globalAny.window = originalWindow
})

const session: Session = {
  id: 'hover-1',
  name: 'hover',
  tmuxWindow: 'agentboard:hover',
  projectPath: '/tmp/hover',
  status: 'working',
  lastActivity: '2026-11-09T10:00:00.000Z',
  createdAt: '2026-11-09T09:00:00.000Z',
  source: 'managed',
  agentType: 'claude',
  activitySummary: 'running tests',
}

const anchor = { left: 100, top: 200, right: 300, bottom: 260, width: 200, height: 60 } as DOMRect

function enterEvent() {
  return { currentTarget: { getBoundingClientRect: () => anchor } }
}

function cardNode(root: ReactTestInstance): ReactTestInstance {
  return root.findAll((node) => node.type === 'div' && node.props['data-testid'] === 'board-card')[0]!
}

describe('BoardCard hover', () => {
  test('mouse enter reports the session and the card rectangle', () => {
    const onHoverChange = mock((_session: Session, _rect: DOMRect | null) => {})
    let renderer: TestRenderer.ReactTestRenderer | undefined
    act(() => {
      renderer = TestRenderer.create(
        <BoardCard session={session} column="running" onOpen={() => {}} onQuickReply={() => {}} onHoverChange={onHoverChange} />
      )
    })
    act(() => {
      cardNode(renderer!.root).props.onMouseEnter(enterEvent())
    })
    expect(onHoverChange).toHaveBeenCalledTimes(1)
    expect(onHoverChange.mock.calls[0]?.[0]).toBe(session)
    expect(onHoverChange.mock.calls[0]?.[1]).toBe(anchor)
    act(() => {
      renderer!.unmount()
    })
  })

  test('mouse leave reports the session with a null rectangle', () => {
    const onHoverChange = mock((_session: Session, _rect: DOMRect | null) => {})
    let renderer: TestRenderer.ReactTestRenderer | undefined
    act(() => {
      renderer = TestRenderer.create(
        <BoardCard session={session} column="running" onOpen={() => {}} onQuickReply={() => {}} onHoverChange={onHoverChange} />
      )
    })
    act(() => {
      cardNode(renderer!.root).props.onMouseLeave()
    })
    expect(onHoverChange.mock.calls[0]).toEqual([session, null])
    act(() => {
      renderer!.unmount()
    })
  })

  test('mouse enter and leave without the prop do not throw', () => {
    let renderer: TestRenderer.ReactTestRenderer | undefined
    act(() => {
      renderer = TestRenderer.create(
        <BoardCard session={session} column="running" onOpen={() => {}} onQuickReply={() => {}} />
      )
    })
    expect(() => {
      act(() => {
        cardNode(renderer!.root).props.onMouseEnter(enterEvent())
        cardNode(renderer!.root).props.onMouseLeave()
      })
    }).not.toThrow()
    act(() => {
      renderer!.unmount()
    })
  })
})

function renderBoard(withMessaging: boolean) {
  const sendMessage = mock((_message: unknown) => {})
  const subscribe = mock((_listener: unknown) => () => {})
  let renderer: TestRenderer.ReactTestRenderer | undefined
  act(() => {
    renderer = TestRenderer.create(
      <BoardView
        sessions={[session]}
        onOpen={() => {}}
        onQuickReply={() => {}}
        {...(withMessaging ? { sendMessage: sendMessage as never, subscribe: subscribe as never } : {})}
      />
    )
  })
  return { renderer: renderer!, root: renderer!.root }
}

describe('BoardView hover peek scheduling', () => {
  // The peek itself portals into document.body, which the test renderer cannot
  // host, so these tests check the 300ms open timer rather than the rendered peek.
  test('hovering a card schedules the peek to open after 300ms', () => {
    const { renderer, root } = renderBoard(true)
    act(() => {
      cardNode(root).props.onMouseEnter(enterEvent())
    })
    expect(scheduled.map((entry) => entry.delay)).toContain(300)
    act(() => {
      renderer.unmount()
    })
  })

  test('without sendMessage and subscribe, hovering schedules no peek', () => {
    const { renderer, root } = renderBoard(false)
    act(() => {
      cardNode(root).props.onMouseEnter(enterEvent())
    })
    expect(scheduled.map((entry) => entry.delay)).not.toContain(300)
    act(() => {
      renderer.unmount()
    })
  })
})
