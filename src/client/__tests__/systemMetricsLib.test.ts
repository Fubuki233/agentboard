import { describe, expect, test } from 'bun:test'
import type { DiskUsage } from '@shared/types'
import { formatGb, meterTone, percentOf, primaryDisk } from '../lib/systemMetrics'

const GB = 1024 ** 3

describe('meterTone', () => {
  test('null is empty', () => {
    expect(meterTone(null)).toBe('empty')
  })

  test('below 80 is normal', () => {
    expect(meterTone(0)).toBe('normal')
    expect(meterTone(79.9)).toBe('normal')
  })

  test('80 up to just below 95 is warn', () => {
    expect(meterTone(80)).toBe('warn')
    expect(meterTone(94.9)).toBe('warn')
  })

  test('95 and above is danger', () => {
    expect(meterTone(95)).toBe('danger')
    expect(meterTone(100)).toBe('danger')
  })
})

describe('percentOf', () => {
  test('rounds to an integer', () => {
    expect(percentOf(1, 3)).toBe(33)
    expect(percentOf(2, 3)).toBe(67)
  })

  test('an exact half is 50', () => {
    expect(percentOf(50, 100)).toBe(50)
  })

  test('a zero or negative total gives null', () => {
    expect(percentOf(5, 0)).toBeNull()
    expect(percentOf(5, -1)).toBeNull()
  })
})

describe('formatGb', () => {
  test('one decimal by default, number only', () => {
    expect(formatGb(11.2 * GB)).toBe('11.2')
  })

  test('zero is shown with one decimal', () => {
    expect(formatGb(0)).toBe('0.0')
  })

  test('digits sets the decimal places', () => {
    expect(formatGb(GB, 0)).toBe('1')
    expect(formatGb(1.25 * GB, 2)).toBe('1.25')
  })
})

describe('primaryDisk', () => {
  const disk = (mount: string): DiskUsage => ({ mount, totalBytes: 10, usedBytes: 5 })

  test('null or empty gives null', () => {
    expect(primaryDisk(null)).toBeNull()
    expect(primaryDisk([])).toBeNull()
  })

  test('prefers the root mount', () => {
    expect(primaryDisk([disk('/data'), disk('/'), disk('/home')])?.mount).toBe('/')
  })

  test('falls back to the first disk when there is no root', () => {
    expect(primaryDisk([disk('/data'), disk('/home')])?.mount).toBe('/data')
  })
})
