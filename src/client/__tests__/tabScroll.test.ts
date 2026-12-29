import { describe, expect, test } from 'bun:test'
import { tabScrollDelta } from '../lib/tabScroll'

describe('tabScrollDelta', () => {
  const row = { left: 100, right: 400 }
  test('fully visible tab needs no scroll', () => {
    expect(tabScrollDelta(row, { left: 120, right: 200 })).toBe(0)
    expect(tabScrollDelta(row, { left: 100, right: 400 })).toBe(0)
  })
  test('tab hidden on the left scrolls negative to its left edge', () => {
    expect(tabScrollDelta(row, { left: 60, right: 140 })).toBe(-40)
  })
  test('tab hidden on the right scrolls positive to its right edge', () => {
    expect(tabScrollDelta(row, { left: 350, right: 450 })).toBe(50)
  })
  test('a tab wider than the row never scrolls past its left edge', () => {
    expect(tabScrollDelta(row, { left: 150, right: 600 })).toBe(50)
  })
})
