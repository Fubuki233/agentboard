import { describe, expect, test } from 'bun:test'
import {
  isValidSessionName,
  normalizeSessionName,
} from '../validators'

describe('session name validation', () => {
  test('accepts Chinese and other Unicode letters', () => {
    expect(isValidSessionName('中文会话-测试_01')).toBe(true)
    expect(isValidSessionName('développeur-01')).toBe(true)
  })

  test('normalizes surrounding whitespace and combining marks', () => {
    expect(normalizeSessionName('  Cafe\u0301-测试  ')).toBe('Café-测试')
  })

  test('rejects whitespace, punctuation, controls, and emoji', () => {
    expect(isValidSessionName('')).toBe(false)
    expect(isValidSessionName('bad name')).toBe(false)
    expect(isValidSessionName('bad!name')).toBe(false)
    expect(isValidSessionName('bad\nname')).toBe(false)
    expect(isValidSessionName('测试🚀')).toBe(false)
  })
})
