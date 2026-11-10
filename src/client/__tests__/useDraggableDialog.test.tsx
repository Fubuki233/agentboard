import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import {
  DRAG_KEEP_VISIBLE,
  DRAG_MIN_VIEWPORT,
  clampDragOffset,
  isDragHandleTarget,
} from '../hooks/useDraggableDialog'

const { default: FilePreviewModal } = await import('../components/FilePreviewModal')

const globalAny = globalThis as Record<string, unknown>
const originalWindow = globalAny.window
const originalFetch = globalAny.fetch

type Listener = (event: unknown) => void
let listeners: Map<string, Set<Listener>> = new Map()

function fireWindow(type: string, event: Record<string, unknown>) {
  for (const listener of Array.from(listeners.get(type) ?? [])) listener(event)
}

function listenerCount(type: string): number {
  return listeners.get(type)?.size ?? 0
}

beforeEach(() => {
  listeners = new Map()
  globalAny.window = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener: (type: string, handler: Listener) => {
      const set = listeners.get(type) ?? new Set<Listener>()
      set.add(handler)
      listeners.set(type, set)
    },
    removeEventListener: (type: string, handler: Listener) => {
      listeners.get(type)?.delete(handler)
    },
  }
  // Never resolves, so the modal stays in its loading state for the drag tests.
  globalAny.fetch = () => new Promise(() => {})
})

afterAll(() => {
  globalAny.window = originalWindow
  globalAny.fetch = originalFetch
})

const mounted: TestRenderer.ReactTestRenderer[] = []

afterEach(() => {
  for (const renderer of mounted.splice(0)) {
    try {
      act(() => {
        renderer.unmount()
      })
    } catch {
      // Already unmounted by the test itself.
    }
  }
})

describe('constants', () => {
  test('keep-visible margin and minimum viewport match the spec', () => {
    expect(DRAG_KEEP_VISIBLE).toBe(80)
    expect(DRAG_MIN_VIEWPORT).toBe(640)
  })
})

describe('clampDragOffset', () => {
  const rect = { left: 100, top: 50, width: 800 }
  const viewport = { width: 1200, height: 800 }
  const origin = { x: 0, y: 0 }

  test('a free move inside the bounds is applied unchanged', () => {
    expect(clampDragOffset(origin, 60, 30, rect, viewport)).toEqual({ x: 60, y: 30 })
    expect(clampDragOffset(origin, -100, -20, rect, viewport)).toEqual({ x: -100, y: -20 })
  })

  test('the dialog top cannot go above the viewport', () => {
    // dy >= -rect.top, so the header never rises above y = 0.
    expect(clampDragOffset(origin, 0, -200, rect, viewport)).toEqual({ x: 0, y: -50 })
  })

  test('the dialog cannot leave the left edge beyond the kept-visible width', () => {
    // dx >= 80 - 800 - 100 = -820, leaving 80px of the dialog on screen.
    expect(clampDragOffset(origin, -5000, 0, rect, viewport)).toEqual({ x: -820, y: 0 })
  })

  test('the dialog cannot leave the right edge beyond the kept-visible width', () => {
    // dx <= 1200 - 80 - 100 = 1020.
    expect(clampDragOffset(origin, 5000, 0, rect, viewport)).toEqual({ x: 1020, y: 0 })
  })

  test('the dialog cannot be dragged below the bottom limit', () => {
    // dy <= 800 - 40 - 50 = 710, which keeps the header at least 40px above the bottom.
    expect(clampDragOffset(origin, 0, 5000, rect, viewport)).toEqual({ x: 0, y: 710 })
  })

  test('clamping applies independently on both axes', () => {
    expect(clampDragOffset(origin, -5000, 5000, rect, viewport)).toEqual({ x: -820, y: 710 })
  })

  test('the drag delta is added to a non-zero starting offset', () => {
    expect(clampDragOffset({ x: 10, y: 20 }, 5, 5, rect, viewport)).toEqual({ x: 15, y: 25 })
  })

  test('a non-zero start offset shifts the clamped result by the same amount', () => {
    // The clamp limits the delta, so the start offset is added after clamping.
    expect(clampDragOffset({ x: 10, y: 20 }, -5000, 0, rect, viewport)).toEqual({ x: -810, y: 20 })
    expect(clampDragOffset({ x: 10, y: 20 }, 0, -500, rect, viewport)).toEqual({ x: 10, y: -30 })
  })

  test('a narrow dialog (width < 80) must stay fully inside the left and right edges', () => {
    const narrow = { left: 100, top: 50, width: 50 }
    // keep = min(80, 50) = 50, so dx is limited to [50 - 50 - 100, 1200 - 50 - 100] = [-100, 1050].
    expect(clampDragOffset(origin, -500, 0, narrow, viewport)).toEqual({ x: -100, y: 0 })
    expect(clampDragOffset(origin, 2000, 0, narrow, viewport)).toEqual({ x: 1050, y: 0 })
    expect(clampDragOffset(origin, 20, 0, narrow, viewport)).toEqual({ x: 20, y: 0 })
  })
})

describe('isDragHandleTarget', () => {
  test('null is not a drag handle', () => {
    expect(isDragHandleTarget(null)).toBe(false)
  })

  test('an object without closest is not a drag handle', () => {
    expect(isDragHandleTarget({} as unknown as EventTarget)).toBe(false)
    expect(isDragHandleTarget({ closest: 'nope' } as unknown as EventTarget)).toBe(false)
  })

  test('a target inside an interactive ancestor is not a drag handle', () => {
    const target = { closest: () => ({ tagName: 'BUTTON' }) } as unknown as EventTarget
    expect(isDragHandleTarget(target)).toBe(false)
  })

  test('the interactive selector covers buttons, fields, links, labels and editable content', () => {
    const selectors: string[] = []
    const target = {
      closest: (selector: string) => {
        selectors.push(selector)
        return null
      },
    } as unknown as EventTarget
    expect(isDragHandleTarget(target)).toBe(true)
    const selector = selectors[0] ?? ''
    for (const expected of ['button', 'a', 'input', 'textarea', 'select', 'label', '[role="button"]', '[contenteditable="true"]']) {
      expect(selector).toContain(expected)
    }
  })

  test('a plain element with no interactive ancestor is a drag handle', () => {
    const target = { closest: () => null } as unknown as EventTarget
    expect(isDragHandleTarget(target)).toBe(true)
  })
})

function renderModal() {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(
      <FilePreviewModal
        sessionId="s1"
        systemUser=""
        path="/work/project/notes.txt"
        onClose={() => {}}
      />,
      {
        createNodeMock: () => ({
          getBoundingClientRect: () => ({ left: 100, top: 50, width: 800 }),
        }),
      }
    )
  })
  mounted.push(renderer)
  const findDiv = (testId: string): ReactTestInstance =>
    renderer.root.findAll((node) => node.type === 'div' && node.props['data-testid'] === testId)[0]!
  const dialog = () => findDiv('file-preview-dialog')
  const handle = () => findDiv('file-preview-drag-handle')
  const transform = () => dialog().props.style?.transform as string | undefined
  const pointerDown = (overrides: Record<string, unknown> = {}) => {
    const event = {
      button: 0,
      pointerId: 1,
      clientX: 500,
      clientY: 100,
      target: { closest: () => null },
      preventDefault() {},
      ...overrides,
    }
    act(() => {
      handle().props.onPointerDown(event as never)
    })
  }
  const pointerMove = (overrides: Record<string, unknown> = {}) => {
    const event = { pointerId: 1, clientX: 560, clientY: 130, preventDefault() {}, ...overrides }
    act(() => {
      fireWindow('pointermove', event)
    })
  }
  const pointerUp = (overrides: Record<string, unknown> = {}) => {
    act(() => {
      fireWindow('pointerup', { pointerId: 1, clientX: 560, clientY: 130, ...overrides })
    })
  }
  const doubleClick = (target: unknown = { closest: () => null }) => {
    act(() => {
      handle().props.onDoubleClick({ target })
    })
  }
  return { renderer, dialog, handle, transform, pointerDown, pointerMove, pointerUp, doubleClick }
}

describe('FilePreviewModal drag', () => {
  test('dragging the header moves the dialog by the pointer delta', () => {
    const { transform, pointerDown, pointerMove } = renderModal()
    expect(transform()).toBeUndefined()
    pointerDown()
    pointerMove()
    expect(transform()).toBe('translate(60px, 30px)')
  })

  test('pointerup ends the drag, so later moves are ignored', () => {
    const { transform, pointerDown, pointerMove, pointerUp } = renderModal()
    pointerDown()
    pointerMove()
    pointerUp()
    pointerMove({ clientX: 700, clientY: 300 })
    expect(transform()).toBe('translate(60px, 30px)')
    expect(listenerCount('pointermove')).toBe(0)
    expect(listenerCount('pointerup')).toBe(0)
  })

  test('pointercancel also ends the drag', () => {
    const { transform, pointerDown, pointerMove } = renderModal()
    pointerDown()
    pointerMove()
    act(() => {
      fireWindow('pointercancel', { pointerId: 1 })
    })
    pointerMove({ clientX: 700, clientY: 300 })
    expect(transform()).toBe('translate(60px, 30px)')
  })

  test('moves from a different pointer are ignored during a drag', () => {
    const { transform, pointerDown, pointerMove } = renderModal()
    pointerDown()
    pointerMove({ pointerId: 2, clientX: 900, clientY: 400 })
    expect(transform()).toBeUndefined()
  })

  test('the window is clamped while dragging, so the header stays reachable', () => {
    const { transform, pointerDown, pointerMove } = renderModal()
    pointerDown()
    pointerMove({ clientX: 500, clientY: -5000 })
    // Top limit is -rect.top = -50 for the mocked rect.
    expect(transform()).toBe('translate(0px, -50px)')
  })

  test('a pointerdown on an interactive descendant does not start a drag', () => {
    const { transform, pointerDown, pointerMove } = renderModal()
    pointerDown({ target: { closest: () => ({ tagName: 'BUTTON' }) } })
    pointerMove()
    expect(transform()).toBeUndefined()
    expect(listenerCount('pointermove')).toBe(0)
  })

  test('a viewport narrower than 640px does not start a drag', () => {
    const { transform, pointerDown, pointerMove } = renderModal()
    globalAny.window = { ...(globalAny.window as object), innerWidth: 500 }
    pointerDown()
    pointerMove()
    expect(transform()).toBeUndefined()
    expect(listenerCount('pointermove')).toBe(0)
  })

  test('a non-primary button does not start a drag', () => {
    const { transform, pointerDown, pointerMove } = renderModal()
    pointerDown({ button: 1 })
    pointerMove()
    expect(transform()).toBeUndefined()
  })

  test('double-clicking the header resets the dialog to the centre', () => {
    const { transform, pointerDown, pointerMove, pointerUp, doubleClick } = renderModal()
    pointerDown()
    pointerMove()
    pointerUp()
    expect(transform()).toBe('translate(60px, 30px)')
    doubleClick()
    expect(transform()).toBeUndefined()
  })

  test('a double-click on an interactive target does not reset the dialog', () => {
    const { transform, pointerDown, pointerMove, pointerUp, doubleClick } = renderModal()
    pointerDown()
    pointerMove()
    pointerUp()
    doubleClick({ closest: () => ({ tagName: 'BUTTON' }) })
    expect(transform()).toBe('translate(60px, 30px)')
  })
})
