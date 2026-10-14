import { afterEach, describe, expect, test } from 'bun:test'
import { clearViewInput, getRecentViewInput, isMouseInput, noteViewInput } from '../viewInput'

afterEach(() => clearViewInput())

describe('isMouseInput', () => {
  test('accepts SGR wheel and click reports, batched or single', () => {
    expect(isMouseInput('\x1b[<65;4;25M')).toBe(true)
    expect(isMouseInput('\x1b[<64;11;25M\x1b[<64;11;25M\x1b[<64;11;25M')).toBe(true)
    expect(isMouseInput('\x1b[<0;10;5M\x1b[<0;10;5m')).toBe(true)
  })

  test('accepts legacy X10 reports', () => {
    expect(isMouseInput('\x1b[Ma!!')).toBe(true)
  })

  test('rejects keystrokes and mixed input', () => {
    expect(isMouseInput('a')).toBe(false)
    expect(isMouseInput('\r')).toBe(false)
    expect(isMouseInput('\x1b[A')).toBe(false)
    expect(isMouseInput('')).toBe(false)
    expect(isMouseInput('x\x1b[<65;4;25M')).toBe(false)
  })
})

describe('getRecentViewInput', () => {
  test('returns recent windows and prunes stale ones', () => {
    noteViewInput('agentboard:@1', 1_000)
    noteViewInput('agentboard:@2', 9_000)
    expect(getRecentViewInput(4_000, 10_000)).toEqual({ 'agentboard:@2': 9_000 })
    // The stale entry is gone even if the window is widened later
    expect(getRecentViewInput(60_000, 10_000)).toEqual({ 'agentboard:@2': 9_000 })
  })
})
