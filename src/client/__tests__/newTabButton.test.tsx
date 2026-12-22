import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { IDockviewHeaderActionsProps } from 'dockview-react'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: NewTabButton } = await import('../components/NewTabButton')
const { WorkspaceContext } = await import('../components/workspaceContext')

const actions = {
  selectedSessionId: null,
  systemUser: '',
  explorerSession: null,
  newSessionPage: { onOpenChat: () => {}, onCreateTerminal: () => {}, onOpenAdvancedTerminal: () => {} },
  hibernatingSessions: [],
  onRename: () => {},
  onHibernate: () => {},
  onKill: () => {},
  onResume: () => {},
  onMoveToHistory: () => {},
  onNewSession: () => {},
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

afterAll(async () => {
  await i18n.changeLanguage('en')
})

/** A dockview group whose only used member is `api.setActive`; calls are recorded in order. */
function fakeGroup(calls: string[]) {
  return {
    api: {
      setActive: () => {
        calls.push('setActive')
      },
    },
  } as unknown as IDockviewHeaderActionsProps['group']
}

function render(group: IDockviewHeaderActionsProps['group'], onNewSession: () => boolean | void = () => {}) {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(
      <WorkspaceContext.Provider value={{ ...actions, onNewSession }}>
        <NewTabButton group={group} />
      </WorkspaceContext.Provider>
    )
  })
  const button = (): ReactTestInstance =>
    renderer.root.findByProps({ 'data-testid': 'tab-new-session' })
  return { renderer, button }
}

describe('NewTabButton', () => {
  test('is labelled with the header.newSession string', () => {
    const { renderer, button } = render(fakeGroup([]))
    expect(button().props['aria-label']).toBe('New session')
    expect(button().props.title).toBe('New session')
    expect(button().props.type).toBe('button')
    act(() => {
      renderer.unmount()
    })
  })

  test('clicking activates its group first, then starts a new session, each exactly once', () => {
    const calls: string[] = []
    const { renderer, button } = render(fakeGroup(calls), () => {
      calls.push('onNewSession')
    })
    act(() => {
      button().props.onClick()
    })
    expect(calls).toEqual(['setActive', 'onNewSession'])
    act(() => {
      renderer.unmount()
    })
  })

  test('a second click repeats the pair exactly once more each', () => {
    const calls: string[] = []
    const { renderer, button } = render(fakeGroup(calls), () => {
      calls.push('onNewSession')
    })
    act(() => {
      button().props.onClick()
    })
    act(() => {
      button().props.onClick()
    })
    expect(calls).toEqual(['setActive', 'onNewSession', 'setActive', 'onNewSession'])
    act(() => {
      renderer.unmount()
    })
  })
})
