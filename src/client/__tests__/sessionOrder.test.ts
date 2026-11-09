import { describe, expect, test } from 'bun:test'
import { moveWithinVisible } from '../lib/sessionOrder'

describe('moveWithinVisible', () => {
  test('moves a session down and up', () => {
    expect(moveWithinVisible(['a', 'b', 'c'], ['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a'])
    expect(moveWithinVisible(['a', 'b', 'c'], ['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b'])
  })

  test('sessions hidden by a filter keep their slots', () => {
    expect(moveWithinVisible(['a', 'x', 'b', 'y', 'c'], ['a', 'b', 'c'], 0, 2)).toEqual(['b', 'x', 'c', 'y', 'a'])
  })

  test('an out-of-range source changes nothing', () => {
    const order = ['a', 'b']
    expect(moveWithinVisible(order, ['a', 'b'], 5, 0)).toBe(order)
  })
})
