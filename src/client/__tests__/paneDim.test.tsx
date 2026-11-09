import { describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import PaneDim from '../components/PaneDim'

type GroupEvent = { isActive: boolean }
type Listener = (event: GroupEvent) => void

/** Dockview group-focus api as PaneDim reads it. `setActive` simulates focus moving. */
function fakeApi(isGroupActive: boolean) {
  const listeners = new Set<Listener>()
  let disposed = 0
  const api = {
    isGroupActive,
    onDidActiveGroupChange: (listener: Listener) => {
      listeners.add(listener)
      return {
        dispose: () => {
          listeners.delete(listener)
          disposed += 1
        },
      }
    },
  }
  const setActive = (isActive: boolean) => {
    api.isGroupActive = isActive
    for (const listener of listeners) listener({ isActive })
  }
  return { api, setActive, listenerCount: () => listeners.size, disposeCount: () => disposed }
}

function render(api: ReturnType<typeof fakeApi>['api']) {
  let renderer: TestRenderer.ReactTestRenderer | undefined
  act(() => {
    renderer = TestRenderer.create(<PaneDim api={api as never} />)
  })
  return renderer!
}

describe('PaneDim', () => {
  test('renders nothing while the group is active', () => {
    const fake = fakeApi(true)
    const renderer = render(fake.api)
    expect(renderer.root.findAll((node) => node.props['data-testid'] === 'pane-dim')).toHaveLength(0)
    act(() => renderer.unmount())
  })

  test('renders the dim layer when the group is not active', () => {
    const fake = fakeApi(false)
    const renderer = render(fake.api)
    expect(renderer.root.findAll((node) => node.props['data-testid'] === 'pane-dim')).toHaveLength(1)
    act(() => renderer.unmount())
  })

  test('shows and hides as the group focus changes', () => {
    const fake = fakeApi(true)
    const renderer = render(fake.api)
    const dim = () => renderer.root.findAll((node) => node.props['data-testid'] === 'pane-dim')
    expect(dim()).toHaveLength(0)
    act(() => fake.setActive(false))
    expect(dim()).toHaveLength(1)
    act(() => fake.setActive(true))
    expect(dim()).toHaveLength(0)
    act(() => renderer.unmount())
  })

  test('subscribes once and disposes the subscription on unmount', () => {
    const fake = fakeApi(true)
    const renderer = render(fake.api)
    expect(fake.listenerCount()).toBe(1)
    act(() => renderer.unmount())
    expect(fake.listenerCount()).toBe(0)
    expect(fake.disposeCount()).toBe(1)
  })
})
