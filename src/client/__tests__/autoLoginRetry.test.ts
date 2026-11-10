import { describe, expect, test } from 'bun:test'
import { autoLoginRetryDelayMs } from '../lib/autoLoginRetry'

describe('autoLoginRetryDelayMs', () => {
  test('starts at 2 seconds and doubles per attempt', () => {
    expect(autoLoginRetryDelayMs(1)).toBe(2_000)
    expect(autoLoginRetryDelayMs(2)).toBe(4_000)
    expect(autoLoginRetryDelayMs(3)).toBe(8_000)
    expect(autoLoginRetryDelayMs(4)).toBe(16_000)
  })

  test('is capped at 30 seconds', () => {
    expect(autoLoginRetryDelayMs(5)).toBe(30_000)
    expect(autoLoginRetryDelayMs(6)).toBe(30_000)
    expect(autoLoginRetryDelayMs(20)).toBe(30_000)
  })

  test('stays finite and capped for very large attempt numbers', () => {
    const delay = autoLoginRetryDelayMs(10_000)
    expect(Number.isFinite(delay)).toBe(true)
    expect(delay).toBe(30_000)
  })

  test('never decreases as attempts increase', () => {
    let previous = 0
    for (let attempt = 1; attempt <= 12; attempt += 1) {
      const delay = autoLoginRetryDelayMs(attempt)
      expect(delay).toBeGreaterThanOrEqual(previous)
      previous = delay
    }
  })
})
