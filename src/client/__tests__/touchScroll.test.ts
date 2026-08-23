import { describe, expect, test } from 'bun:test'
import {
  consumeTouchScrollDelta,
  normalizeTouchMomentumVelocity,
} from '../utils/touchScroll'

describe('mobile terminal touch scroll', () => {
  test('accumulates small movement until one terminal row is crossed', () => {
    const first = consumeTouchScrollDelta(0, 10, 18)
    expect(first).toEqual({ lines: 0, remainder: 10 })

    const second = consumeTouchScrollDelta(first.remainder, 12, 18)
    expect(second.lines).toBe(1)
    expect(second.remainder).toBeCloseTo(0.4)
  })

  test('caps a large move and drops excess backlog', () => {
    const result = consumeTouchScrollDelta(0, 200, 18)
    expect(result.lines).toBe(2)
    expect(Math.abs(result.remainder)).toBeLessThan(22)
  })

  test('does not add momentum to a light swipe', () => {
    expect(normalizeTouchMomentumVelocity(0.2)).toBe(0)
    expect(normalizeTouchMomentumVelocity(-0.29)).toBe(0)
  })

  test('caps fast-flick momentum in either direction', () => {
    expect(normalizeTouchMomentumVelocity(2)).toBe(0.55)
    expect(normalizeTouchMomentumVelocity(-2)).toBe(-0.55)
  })

  test('does not impose a total-line cap across continuous frames', () => {
    let remainder = 0
    let lines = 0
    for (let frame = 0; frame < 100; frame += 1) {
      const delta = consumeTouchScrollDelta(remainder, 24, 18, 1)
      remainder = delta.remainder
      lines += delta.lines
    }
    expect(lines).toBeGreaterThan(50)
  })
})
