// Dragging the side panel's edge: the panel follows the pointer, the setting is written once.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'

await import('../i18n/index')
const { default: DesktopSidebar } = await import('../components/DesktopSidebar')
const { useSettingsStore, SIDE_PANEL_MAX_WIDTH, SIDE_PANEL_MIN_WIDTH } = await import('../stores/settingsStore')

const originalRequestFrame = globalThis.requestAnimationFrame
const originalCancelFrame = globalThis.cancelAnimationFrame
const initialWidth = useSettingsStore.getState().sidePanelWidth
let frames = new Map<number, FrameRequestCallback>()
let renderer: TestRenderer.ReactTestRenderer
let writes: number[]
let unsubscribe: () => void

const runFrames = () => {
  const due = [...frames.values()]
  frames.clear()
  for (const callback of due) callback(0)
}

/** The handle and the panel it sits in, as far as the drag touches them. */
function makeHandle(width: number) {
  const listeners = new Map<string, (event: { clientX: number }) => void>()
  const shown: string[] = []
  const style = {
    set width(value: string) {
      shown.push(value)
    },
  }
  return {
    shown,
    captured: [] as number[],
    parentElement: { offsetWidth: width, style },
    addEventListener: (type: string, listener: (event: { clientX: number }) => void) => listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
    setPointerCapture(id: number) {
      this.captured.push(id)
    },
    fire: (type: string, clientX = 0) => listeners.get(type)?.({ clientX }),
  }
}

function press(handle: ReturnType<typeof makeHandle>, clientX: number, button = 0) {
  const node = renderer.root.findByProps({ 'data-testid': 'sidebar-resize' })
  act(() => node.props.onPointerDown({ currentTarget: handle, clientX, button, pointerId: 7 }))
}

beforeEach(() => {
  frames = new Map()
  let nextFrame = 0
  globalThis.requestAnimationFrame = (callback) => {
    frames.set(++nextFrame, callback)
    return nextFrame
  }
  globalThis.cancelAnimationFrame = (id) => void frames.delete(id)
  useSettingsStore.setState({ sidePanelWidth: 300 })
  act(() => {
    renderer = TestRenderer.create(
      <DesktopSidebar
        sessions={[]}
        selectedSessionId={null}
        sessionList={null}
        explorerSession={null}
        systemUser="tester"
        canEmbedPreview={false}
        onSelectSession={() => {}}
        onOpenSettings={() => {}}
        account={{ connectionStatus: 'connected', userName: 'operator', tailscaleIp: null }}
      />
    )
  })
  writes = []
  unsubscribe = useSettingsStore.subscribe((state) => writes.push(state.sidePanelWidth))
})

afterEach(() => {
  unsubscribe()
  act(() => renderer.unmount())
  useSettingsStore.setState({ sidePanelWidth: initialWidth })
  globalThis.requestAnimationFrame = originalRequestFrame
  globalThis.cancelAnimationFrame = originalCancelFrame
})

describe('dragging the side panel edge', () => {
  test('shows one width per frame and saves the setting once, on release', () => {
    const handle = makeHandle(300)
    press(handle, 350)
    expect(handle.captured).toEqual([7])
    for (const x of [352, 356, 360]) handle.fire('pointermove', x)
    runFrames()
    handle.fire('pointermove', 370)
    runFrames()
    expect(handle.shown).toEqual(['310px', '320px'])
    expect(writes).toEqual([])

    // The last move has not been drawn yet when the button is released.
    handle.fire('pointermove', 375)
    act(() => handle.fire('lostpointercapture'))
    expect(handle.shown.at(-1)).toBe('325px')
    expect(writes).toEqual([325])
    handle.fire('pointermove', 390)
    runFrames()
    expect(handle.shown.at(-1)).toBe('325px')
  })

  test('stays within the limits', () => {
    const handle = makeHandle(300)
    press(handle, 350)
    handle.fire('pointermove', 2000)
    runFrames()
    handle.fire('pointermove', 0)
    runFrames()
    expect(handle.shown).toEqual([`${SIDE_PANEL_MAX_WIDTH}px`, `${SIDE_PANEL_MIN_WIDTH}px`])
  })

  test('a click without a move and a right button press save nothing', () => {
    const handle = makeHandle(300)
    press(handle, 350)
    act(() => handle.fire('lostpointercapture'))
    press(handle, 350, 2)
    handle.fire('pointermove', 390)
    runFrames()
    expect(handle.captured).toEqual([7])
    expect(writes).toEqual([])
  })
})
