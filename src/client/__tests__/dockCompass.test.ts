import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { COMPASS_CELL, COMPASS_GAP, LAYOUT_EDGE, compassCellAt, createDockCompass, isDesktopFileDrag, layoutEdgeAt } from '../lib/dockCompass'

const globalAny = globalThis as Record<string, unknown>
const originalDocument = globalAny.document

/** Minimal element stand-in: the compass only builds and reads plain DOM properties. */
function fakeElement() {
  return {
    className: '',
    dataset: {} as Record<string, string>,
    style: {} as Record<string, string>,
    parentElement: null,
    classList: { toggle: () => false },
    appendChild: () => {},
    remove: () => {},
  }
}

/** Every element the compass creates, so geometry can be read back from styles. */
const created: Array<ReturnType<typeof fakeElement>> = []

beforeAll(() => {
  globalAny.document = {
    createElement: () => {
      const element = fakeElement()
      created.push(element)
      return element
    },
  }
})

afterAll(() => {
  globalAny.document = originalDocument
})

const WIDTH = 400
const HEIGHT = 300
const CENTER_X = WIDTH / 2
const CENTER_Y = HEIGHT / 2
const PITCH = COMPASS_CELL + COMPASS_GAP

describe('compassCellAt', () => {
  test('the centre of the pane is the center cell', () => {
    expect(compassCellAt(CENTER_X, CENTER_Y, WIDTH, HEIGHT)).toBe('center')
  })

  test('the cell one pitch to the right is right', () => {
    expect(compassCellAt(CENTER_X + PITCH, CENTER_Y, WIDTH, HEIGHT)).toBe('right')
  })

  test('the cell one pitch to the left is left', () => {
    expect(compassCellAt(CENTER_X - PITCH, CENTER_Y, WIDTH, HEIGHT)).toBe('left')
  })

  test('the cell one pitch above is top', () => {
    expect(compassCellAt(CENTER_X, CENTER_Y - PITCH, WIDTH, HEIGHT)).toBe('top')
  })

  test('the cell one pitch below is bottom', () => {
    expect(compassCellAt(CENTER_X, CENTER_Y + PITCH, WIDTH, HEIGHT)).toBe('bottom')
  })

  test('past the half-pitch reach of a cell returns null', () => {
    // Reach is half a cell plus half a gap: 22px at pitch 44.
    const reach = COMPASS_CELL / 2 + COMPASS_GAP / 2
    expect(compassCellAt(CENTER_X + PITCH + reach + 1, CENTER_Y, WIDTH, HEIGHT)).toBeNull()
    expect(compassCellAt(CENTER_X + PITCH + reach, CENTER_Y, WIDTH, HEIGHT)).toBe('right')
  })

  test('a corner between cells returns null', () => {
    expect(compassCellAt(CENTER_X + PITCH, CENTER_Y - PITCH, WIDTH, HEIGHT)).toBeNull()
  })

  test('a point far from the compass returns null', () => {
    expect(compassCellAt(10, 10, WIDTH, HEIGHT)).toBeNull()
  })
})

describe('compass constants and plate geometry', () => {
  test('cells are 40px with a 4px gap, so the pitch is 44px', () => {
    expect(COMPASS_CELL).toBe(40)
    expect(COMPASS_GAP).toBe(4)
    expect(COMPASS_CELL + COMPASS_GAP).toBe(44)
  })

  test('the plate is 3 cells, 2 gaps and 12px padding on each side', () => {
    created.length = 0
    createDockCompass()
    const plate = created[0]!
    expect(plate.className).toBe('ab-compass')
    const size = COMPASS_CELL * 3 + COMPASS_GAP * 2 + 12 * 2
    expect(size).toBe(152)
    expect(plate.style.width).toBe('152px')
    expect(plate.style.height).toBe('152px')
  })

  test('the centre cell sits at the padding plus one pitch', () => {
    created.length = 0
    createDockCompass()
    const centre = created.find((element) => element.dataset.position === 'center')!
    expect(centre.className).toBe('ab-compass-cell')
    expect(centre.style.left).toBe(`${12 + 44}px`)
    expect(centre.style.top).toBe(`${12 + 44}px`)
    expect(centre.style.width).toBe('40px')
    expect(centre.style.height).toBe('40px')
  })

  test('the right cell is offset one pitch right of the centre, from the padding', () => {
    created.length = 0
    createDockCompass()
    const right = created.find((element) => element.dataset.position === 'right')!
    expect(right.style.left).toBe(`${12 + 88}px`)
    expect(right.style.top).toBe(`${12 + 44}px`)
  })
})

describe('layoutEdgeAt', () => {
  test('moves the top zone down by the inset', () => {
    expect(layoutEdgeAt(500, 60, 1000, 800)).toBe(null)
    expect(layoutEdgeAt(500, 60, 1000, 800, 34)).toBe('top')
    expect(layoutEdgeAt(500, 90, 1000, 800, 34)).toBe(null)
  })

  const W = 1000
  const H = 800

  test('LAYOUT_EDGE is 48', () => {
    expect(LAYOUT_EDGE).toBe(48)
  })

  test('near the left edge is left', () => {
    expect(layoutEdgeAt(20, 400, W, H)).toBe('left')
  })

  test('near the right edge is right', () => {
    expect(layoutEdgeAt(980, 400, W, H)).toBe('right')
  })

  test('near the top edge is top', () => {
    expect(layoutEdgeAt(500, 20, W, H)).toBe('top')
  })

  test('near the bottom edge is bottom', () => {
    expect(layoutEdgeAt(500, 780, W, H)).toBe('bottom')
  })

  test('the middle of the layout is not an edge', () => {
    expect(layoutEdgeAt(500, 400, W, H)).toBeNull()
  })
})

describe('createDockCompass resolver without an attached layout', () => {
  const resolveAt = (x: number, y: number, zones: string[]) =>
    createDockCompass().resolver.resolve({
      x,
      y,
      width: WIDTH,
      height: HEIGHT,
      zones: new Set(zones),
      event: {},
    } as never)

  test('the pane centre resolves to the center position when it is a zone', () => {
    expect(resolveAt(CENTER_X, CENTER_Y, ['center', 'left', 'right'])).toEqual({ position: 'center' })
  })

  test('off-cell points resolve to null', () => {
    expect(resolveAt(10, 10, ['center', 'left', 'right', 'top', 'bottom'])).toBeNull()
  })

  test('a cell that is not in the zones resolves to null', () => {
    expect(resolveAt(CENTER_X, CENTER_Y, ['left'])).toBeNull()
  })
})

describe('desktop file drags', () => {
  const drag = (types: string[]) => ({ dataTransfer: { types } }) as unknown as DragEvent

  test('files from the desktop are recognised; tab and session drags are not', () => {
    expect(isDesktopFileDrag(drag(['Files']))).toBe(true)
    expect(isDesktopFileDrag(drag(['text/plain']))).toBe(false)
    expect(isDesktopFileDrag({} as unknown as PointerEvent)).toBe(false)
  })

  test('the compass never offers a dock position for them', () => {
    const result = createDockCompass().resolver.resolve({
      x: CENTER_X,
      y: CENTER_Y,
      width: WIDTH,
      height: HEIGHT,
      zones: new Set(['center', 'left', 'right', 'top', 'bottom']),
      event: drag(['Files']),
    } as never)
    expect(result).toBeNull()
  })
})
