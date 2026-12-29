import { describe, expect, test } from 'bun:test'
import type { SystemMetrics } from '@shared/types'
import { buildTimeline, rateScale, worstTone } from '../lib/monitorSeries'

const KB = 1024
const MB = 1024 ** 2

/** A sample taken `sec` seconds after the epoch. */
function at(sec: number, cpuPercent = 10, ramPercent = 10): SystemMetrics {
  return {
    sampledAt: sec * 1000,
    cpu: { percent: cpuPercent, cores: 4, load: [1, 1, 1] },
    memory: {
      totalBytes: 100,
      usedBytes: ramPercent,
      availableBytes: 100 - ramPercent,
      cacheBytes: 0,
      swapTotalBytes: 0,
      swapUsedBytes: 0,
    },
    disks: [],
  }
}

const times = (samples: SystemMetrics[]) =>
  buildTimeline(samples).map((point) => (point.sample ? point.at : null))

describe('buildTimeline', () => {
  test('keeps only the last ten minutes', () => {
    expect(times([at(399), at(400), at(990), at(1000)]).filter((t) => t !== null)).toEqual([400, 990, 1000])
  })

  test('breaks the line after a silence longer than 15 seconds', () => {
    expect(times([at(100), at(115), at(131)])).toEqual([100, 115, null, 131])
  })

  test('ignores a sample whose time does not advance', () => {
    expect(times([at(100), at(102), at(102), at(101), at(104)])).toEqual([100, 102, 104])
  })
})

describe('rateScale', () => {
  test('returns the next round step, never below 100 KB/s', () => {
    expect(rateScale(0)).toBe(100 * KB)
    expect(rateScale(150 * KB)).toBe(200 * KB)
    expect(rateScale(3 * MB)).toBe(5 * MB)
  })
})

describe('worstTone', () => {
  test('returns the most serious tone of the headline readings', () => {
    expect(worstTone(at(1, 10, 10))).toBe('normal')
    expect(worstTone(at(1, 85, 10))).toBe('warn')
    expect(worstTone(at(1, 85, 96))).toBe('danger')
    expect(worstTone(null)).toBe('empty')
  })
})
