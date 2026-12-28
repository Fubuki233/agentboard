// Contract v1 unit 5: usePanelVisible follows a dockview panel api.
import { afterEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import { usePanelVisible } from '../components/dockPanelVisibility'

function fakeApi(isVisible: boolean) {
  let listener: ((e: { isVisible: boolean }) => void) | null = null
  let disposed = 0
  return {
    api: {
      isVisible,
      onDidVisibilityChange: (cb: (e: { isVisible: boolean }) => void) => {
        listener = cb
        return { dispose: () => void (disposed += 1) }
      },
    },
    emit: (v: boolean) => listener?.({ isVisible: v }),
    disposed: () => disposed,
  }
}

let seen: boolean[] = []
function Probe({ api }: { api: ReturnType<typeof fakeApi>['api'] }) {
  const v = usePanelVisible(api)
  seen.push(v)
  return null
}

let renderer: TestRenderer.ReactTestRenderer | undefined
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  seen = []
})

describe('usePanelVisible', () => {
  test('starts at api.isVisible and follows visibility events', () => {
    for (const initial of [true, false]) {
      seen = []
      const f = fakeApi(initial)
      act(() => {
        renderer = TestRenderer.create(<Probe api={f.api} />)
      })
      expect(seen.at(-1)).toBe(initial)
      act(() => f.emit(!initial))
      expect(seen.at(-1)).toBe(!initial)
      act(() => f.emit(initial))
      expect(seen.at(-1)).toBe(initial)
      act(() => renderer?.unmount())
      renderer = undefined
    }
  })

  test('disposes the listener once on unmount', () => {
    const f = fakeApi(true)
    act(() => {
      renderer = TestRenderer.create(<Probe api={f.api} />)
    })
    expect(f.disposed()).toBe(0)
    act(() => renderer?.unmount())
    renderer = undefined
    expect(f.disposed()).toBe(1)
  })
})
