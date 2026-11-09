import { describe, expect, test } from 'bun:test'
import { pathToTerminalInput } from '../lib/sessionDrag'

describe('pathToTerminalInput', () => {
  test('returns the path with one trailing space and no newline', () => {
    const input = pathToTerminalInput('/a/b-c_d.ts')
    expect(input.endsWith(' ')).toBe(true)
    expect(input.endsWith('  ')).toBe(false)
    expect(input).not.toContain('\n')
    expect(input).not.toContain('\r')
  })

  test('a plain path with safe characters is not quoted', () => {
    expect(pathToTerminalInput('/a/b-c_d.ts')).toBe('/a/b-c_d.ts ')
  })

  test('a path with a space is single-quoted', () => {
    expect(pathToTerminalInput('/a/has space.txt')).toBe("'/a/has space.txt' ")
  })

  test('a path with a single quote uses the close-escape-reopen form', () => {
    expect(pathToTerminalInput("/a/it's")).toBe("'/a/it'\\''s' ")
  })

  test('a dollar sign forces quoting', () => {
    expect(pathToTerminalInput('/a/$HOME')).toBe("'/a/$HOME' ")
  })

  test('a semicolon forces quoting', () => {
    expect(pathToTerminalInput('/a/x;rm')).toBe("'/a/x;rm' ")
  })
})
