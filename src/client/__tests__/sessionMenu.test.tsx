import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { AcpChatSummary } from '@shared/acp'
import type { Session } from '@shared/types'
import SessionMenu from '../components/SessionMenu'
import {
  buildSessionMenu,
  chatMenuActions,
  terminalMenuActions,
  type SessionMenuActions,
  type TerminalMenuHandlers,
} from '../lib/sessionMenu'

const globalAny = globalThis as typeof globalThis & {
  window?: Window & typeof globalThis
  document?: Document
}
const originalWindow = globalAny.window
const originalDocument = globalAny.document

beforeAll(() => {
  globalAny.window = {
    innerWidth: 1024,
    innerHeight: 768,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
  } as unknown as Window & typeof globalThis
  globalAny.document = {
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Document
})

afterAll(() => {
  globalAny.window = originalWindow
  globalAny.document = originalDocument
})

const mounted: TestRenderer.ReactTestRenderer[] = []

afterEach(() => {
  for (const renderer of mounted.splice(0)) {
    act(() => {
      renderer.unmount()
    })
  }
})

const noop = () => {}
const ids = (actions: SessionMenuActions) =>
  buildSessionMenu(actions).map((group) => group.map((item) => item.id))

const session: Session = {
  id: 'term-1',
  name: 'dev-shell',
  tmuxWindow: 'agentboard:1',
  projectPath: '/work',
  status: 'waiting',
  lastActivity: '2026-12-18T10:00:00.000Z',
  createdAt: '2026-12-18T09:00:00.000Z',
  source: 'managed',
  agentSessionId: '  agent-9  ',
}

const chat = { id: 'chat-1' } as AcpChatSummary

const terminalHandlers = (patch: Partial<TerminalMenuHandlers> = {}): TerminalMenuHandlers => ({
  canControl: true,
  onRename: noop,
  onEnd: noop,
  onSwitchToAcp: noop,
  onDuplicate: noop,
  onHibernate: noop,
  onMoveToSlot: noop,
  ...patch,
})

describe('buildSessionMenu', () => {
  test('keeps the group order whatever the key order, and drops absent actions and empty groups', () => {
    expect(
      ids({
        signOut: noop,
        end: noop,
        fork: noop,
        rename: noop,
        closeTab: noop,
        settings: noop,
        pinTab: noop,
      })
    ).toEqual([['closeTab', 'pinTab'], ['rename', 'fork'], ['end'], ['settings', 'signOut']])

    expect(ids({ end: noop, rename: undefined, closeTab: undefined })).toEqual([['end']])
    expect(ids({})).toEqual([])
  })

  test('switches the pin label with isPinned', () => {
    const label = (isPinned: boolean) => buildSessionMenu({ togglePin: noop }, isPinned)[0]?.[0]?.labelKey
    expect(label(false)).toBe('session.pin')
    expect(label(true)).toBe('session.unpin')
  })
})

describe('terminal and chat parity', () => {
  test('shared items sit in the same relative order in both menus', () => {
    const shared = (actions: SessionMenuActions) =>
      ids(actions)
        .flat()
        .map((id) => (id === 'toAcp' || id === 'toTmux' ? 'switch' : id))
        .filter((id) => ['rename', 'switch', 'end'].includes(id))

    const terminal = shared(terminalMenuActions(session, terminalHandlers()))
    const acp = shared(
      chatMenuActions(chat, {
        onRename: noop,
        onTogglePin: noop,
        onFork: noop,
        onEnd: noop,
        onSwitchToTmux: noop,
      })
    )

    expect(terminal).toHaveLength(3)
    expect(acp).toEqual(terminal)
  })
})

describe('terminalMenuActions', () => {
  test('gives no items without control', () => {
    expect(ids(terminalMenuActions(session, terminalHandlers({ canControl: false })))).toEqual([])
  })

  test('hibernates by the trimmed agent session id, only for managed local sessions that have one', () => {
    const calls: Array<[string, string]> = []
    const record = (name: string) => (id: string) => {
      calls.push([name, id])
    }
    const actions = terminalMenuActions(
      session,
      terminalHandlers({
        onSwitchToAcp: record('toAcp'),
        onDuplicate: record('duplicate'),
        onHibernate: record('hibernate'),
        onMoveToSlot: record('moveToSlot'),
      })
    )
    actions.toAcp?.()
    actions.duplicate?.()
    actions.hibernate?.()
    actions.moveToSlot?.()
    expect(calls).toEqual([
      ['toAcp', 'term-1'],
      ['duplicate', 'term-1'],
      ['hibernate', 'agent-9'],
      ['moveToSlot', 'term-1'],
    ])

    for (const patch of [
      { source: 'external' as const },
      { remote: true },
      { agentSessionId: undefined },
      { agentSessionId: '   ' },
    ]) {
      expect(terminalMenuActions({ ...session, ...patch }, terminalHandlers()).hibernate).toBeUndefined()
    }
  })
})

describe('SessionMenu', () => {
  function render(element: React.ReactElement) {
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(element)
    })
    mounted.push(renderer)
    return renderer.root
  }

  test('closes before running the clicked action once, and renders disabled items', () => {
    const calls: string[] = []
    const onClose = mock(() => {
      calls.push('close')
    })
    const root = render(
      <SessionMenu
        actions={{ rename: () => calls.push('rename'), fork: noop }}
        disabled={['fork']}
        onClose={onClose}
      />
    )

    expect(root.findByProps({ 'data-testid': 'session-menu-fork' }).props.disabled).toBe(true)
    expect(root.findByProps({ 'data-testid': 'session-menu-rename' }).props.disabled).toBeFalsy()
    act(() => {
      root.findByProps({ 'data-testid': 'session-menu-rename' }).props.onClick()
    })
    expect(calls).toEqual(['close', 'rename'])
  })

  test('keeps a menu opened at the bottom-right corner inside the window', () => {
    const root = render(
      <SessionMenu
        actions={{ rename: noop, fork: noop, end: noop }}
        anchor={{ x: 1020, y: 765 }}
        onClose={noop}
      />
    )

    const { left, top } = root.findByProps({ 'data-testid': 'session-menu' }).props.style
    // 192px wide; three 30px rows.
    expect(left).toBeGreaterThanOrEqual(0)
    expect(left + 192).toBeLessThanOrEqual(1024)
    expect(top).toBeGreaterThanOrEqual(0)
    expect(top + 90).toBeLessThanOrEqual(768)
  })
})
