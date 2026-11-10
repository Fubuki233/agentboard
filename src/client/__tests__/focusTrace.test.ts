import { describe, expect, test } from 'bun:test'
import { GESTURE_WINDOW_MS, focusWasAskedFor } from '../lib/focusTrace'

describe('focusWasAskedFor', () => {
  test('input in the same pane moments ago asked for the focus', () => {
    expect(focusWasAskedFor('a', { at: 1000, pane: 'a' }, 1000 + GESTURE_WINDOW_MS)).toBe(true)
  })

  test('input outside any pane (sidebar, tab) asked for it too', () => {
    expect(focusWasAskedFor('a', { at: 1000, pane: null }, 1200)).toBe(true)
  })

  test('typing in another pane did not ask for this pane', () => {
    expect(focusWasAskedFor('busy', { at: 1000, pane: 'idle' }, 1100)).toBe(false)
  })

  test('input too long ago did not ask for it', () => {
    expect(focusWasAskedFor('a', { at: 1000, pane: 'a' }, 1001 + GESTURE_WINDOW_MS)).toBe(false)
  })

  test('no input yet did not ask for it', () => {
    expect(focusWasAskedFor('a', { at: Number.NEGATIVE_INFINITY, pane: null }, 5)).toBe(false)
  })
})
