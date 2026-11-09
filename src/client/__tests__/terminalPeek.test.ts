import { describe, expect, test } from 'bun:test'
import { placePeek, visibleLines } from '../components/TerminalPeek'

const PEEK_WIDTH = 560
const PEEK_HEIGHT = 380
const MARGIN = 10

/** Only the fields placePeek reads. */
function rect(left: number, top: number, width: number, height: number) {
  return { left, top, right: left + width, bottom: top + height, width, height } as DOMRect
}

const VIEWPORT = { width: 1200, height: 800 }

describe('placePeek horizontal placement', () => {
  test('sits right of the card, plus the margin, when it fits', () => {
    const card = rect(100, 200, 200, 60)
    expect(placePeek(card, VIEWPORT).left).toBe(card.right + MARGIN)
  })

  test('flips to the left of the card when the right side does not fit', () => {
    const card = rect(800, 200, 200, 60)
    expect(card.right + MARGIN + PEEK_WIDTH).toBeGreaterThan(VIEWPORT.width)
    expect(placePeek(card, VIEWPORT).left).toBe(card.left - MARGIN - PEEK_WIDTH)
  })

  test('never goes left of the margin', () => {
    const narrow = { width: 600, height: 800 }
    const card = rect(20, 200, 200, 60)
    expect(placePeek(card, narrow).left).toBe(MARGIN)
  })

  test('the right-side edge exactly at the viewport still counts as fitting', () => {
    const card = rect(100, 200, 200, 60)
    const exact = { width: card.right + MARGIN + PEEK_WIDTH, height: 800 }
    expect(placePeek(card, exact).left).toBe(card.right + MARGIN)
  })
})

describe('placePeek vertical placement', () => {
  test('top is the card top minus 8 in the normal case', () => {
    const card = rect(100, 200, 200, 60)
    expect(placePeek(card, VIEWPORT).top).toBe(192)
  })

  test('top is clamped to the margin near the top of the viewport', () => {
    const card = rect(100, 5, 200, 60)
    expect(placePeek(card, VIEWPORT).top).toBe(MARGIN)
  })

  test('top is clamped so the peek stays above the bottom margin', () => {
    const card = rect(100, 780, 200, 60)
    expect(placePeek(card, VIEWPORT).top).toBe(VIEWPORT.height - PEEK_HEIGHT - MARGIN)
  })
})

describe('visibleLines', () => {
  test('drops trailing blank and whitespace-only lines', () => {
    expect(visibleLines('a\nb\n\n   \n')).toBe('a\nb')
  })

  test('keeps interior blank lines', () => {
    expect(visibleLines('a\n\nb')).toBe('a\n\nb')
  })

  test('returns an empty string when every line is blank', () => {
    expect(visibleLines('\n \n\t\n')).toBe('')
  })

  test('keeps the last 22 lines by default', () => {
    const text = Array.from({ length: 30 }, (_, i) => `l${i + 1}`).join('\n')
    const lines = visibleLines(text).split('\n')
    expect(lines).toHaveLength(22)
    expect(lines[0]).toBe('l9')
    expect(lines[21]).toBe('l30')
  })

  test('a custom count keeps that many trailing lines', () => {
    expect(visibleLines('a\nb\nc\nd', 2)).toBe('c\nd')
  })

  test('fewer lines than the count are returned whole', () => {
    expect(visibleLines('a\nb', 22)).toBe('a\nb')
  })
})
