import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { COMPASS_CELL, COMPASS_GAP, LAYOUT_EDGE, compassCellAt, createDockCompass, layoutEdgeAt } from '../lib/dockCompass'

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

beforeAll(() => {
  globalAny.document = { createElement: () => fakeElement() }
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
    expect(compassCellAt(CENTER_X + PITCH + 20, CENTER_Y, WIDTH, HEIGHT)).toBeNull()
  })

  test('a corner between cells returns null', () => {
    expect(compassCellAt(CENTER_X + PITCH, CENTER_Y - PITCH, WIDTH, HEIGHT)).toBeNull()
  })

  test('a point far from the compass returns null', () => {
    expect(compassCellAt(10, 10, WIDTH, HEIGHT)).toBeNull()
  })
})

describe('layoutEdgeAt', () => {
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
