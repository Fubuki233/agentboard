import { describe, expect, test } from 'bun:test'
import type { GpuReading, SystemMetrics } from '@shared/types'
import {
  availableMetrics,
  bucketHistory,
  defaultMetrics,
  metricTone,
  readMetric,
  type GpuMode,
  type MetricKey,
} from '../lib/hostMetricKeys'

const GB = 1024 ** 3
const MIB = 1024 ** 2

const ALL_KEYS: MetricKey[] = ['cpu', 'ram', 'swap', 'disk', 'net', 'load', 'gpu', 'vram', 'gpuTemp', 'gpuPower', 'gpuClock', 'memClock']
const SYSTEM_KEYS: MetricKey[] = ['cpu', 'ram', 'swap', 'disk', 'net', 'load']
const GPU_KEYS: MetricKey[] = ['gpu', 'vram', 'gpuTemp', 'gpuPower', 'gpuClock', 'memClock']
const GPU_MODES: GpuMode[] = ['avg', 'max', 'cards']

function gpu(index: number, overrides: Partial<GpuReading> = {}): GpuReading {
  return {
    index,
    name: `GPU ${index}`,
    utilPercent: 0,
    memUsedBytes: 0,
    memTotalBytes: 8 * GB,
    temperatureC: 50,
    powerW: 100,
    powerLimitW: 200,
    coreClockMhz: 1000,
    coreClockMaxMhz: 2000,
    memClockMhz: 5000,
    memClockMaxMhz: 10000,
    ...overrides,
  }
}

function system(overrides: Partial<SystemMetrics> = {}): SystemMetrics {
  return {
    sampledAt: 1,
    cpu: { percent: 42, cores: 4, load: [2, 1, 1] },
    memory: {
      totalBytes: 16 * GB,
      usedBytes: 8 * GB,
      availableBytes: 8 * GB,
      cacheBytes: GB,
      swapTotalBytes: 4 * GB,
      swapUsedBytes: 1 * GB,
    },
    disks: [
      { mount: '/', totalBytes: 100 * GB, usedBytes: 25 * GB },
      { mount: '/data', totalBytes: 200 * GB, usedBytes: 180 * GB },
    ],
    ...overrides,
  }
}

const withGpus = (gpus: GpuReading[]): SystemMetrics => system({ network: { rxBytesPerSec: 0, txBytesPerSec: 0 }, gpus })

describe('readMetric system keys', () => {
  test('cpu uses the cpu percent and a % label', () => {
    expect(readMetric(system(), 'cpu', 'avg')).toMatchObject({ percent: 42, label: '42%' })
  })

  test('ram is used over total', () => {
    expect(readMetric(system(), 'ram', 'avg').percent).toBe(50)
  })

  test('swap is swap used over swap total', () => {
    expect(readMetric(system(), 'swap', 'avg').percent).toBe(25)
  })

  test('swap with zero total reports percent 0', () => {
    const m = system({ memory: { ...system().memory!, swapTotalBytes: 0, swapUsedBytes: 0 } })
    expect(readMetric(m, 'swap', 'avg').percent).toBe(0)
  })

  test('disk is the highest percent across disks', () => {
    expect(readMetric(system(), 'disk', 'avg').percent).toBe(90)
  })

  test('load is load1 over cores, rounded, with two decimals as the label', () => {
    expect(readMetric(system(), 'load', 'avg')).toMatchObject({ percent: 50, label: '2.00' })
  })

  test('load percent is capped at 100', () => {
    const m = system({ cpu: { percent: 1, cores: 1, load: [7.5, 0, 0] } })
    expect(readMetric(m, 'load', 'avg').percent).toBe(100)
  })

  test('net is rx bytes per second on a 100 Mbit scale, capped at 100', () => {
    const big = system({ network: { rxBytesPerSec: 50_000_000, txBytesPerSec: 0 } })
    expect(readMetric(big, 'net', 'avg').percent).toBe(100)
    const idle = system({ network: { rxBytesPerSec: 0, txBytesPerSec: 0 } })
    expect(readMetric(idle, 'net', 'avg').percent).toBe(0)
  })

  test.each([
    [512, '↓512B'],
    [1023, '↓1023B'],
    [2048, '↓2K'],
    [3 * MIB, '↓3.0M'],
  ])('net label formats %d bytes/s as %s', (rx, label) => {
    const m = system({ network: { rxBytesPerSec: rx, txBytesPerSec: 0 } })
    expect(readMetric(m, 'net', 'avg').label).toBe(label)
  })
})

describe('readMetric gpu keys', () => {
  const trio = withGpus([
    gpu(0, { utilPercent: 10, memUsedBytes: 2 * GB, memTotalBytes: 8 * GB, temperatureC: 60 }),
    gpu(1, { utilPercent: 50, memUsedBytes: 6 * GB, memTotalBytes: 8 * GB, temperatureC: 80 }),
    gpu(2, { utilPercent: 90, memUsedBytes: 4 * GB, memTotalBytes: 8 * GB, temperatureC: 70 }),
  ])

  test('gpu avg and max of utilization', () => {
    expect(readMetric(trio, 'gpu', 'avg')).toMatchObject({ percent: 50, label: '50%' })
    expect(readMetric(trio, 'gpu', 'max')).toMatchObject({ percent: 90, label: '90%' })
  })

  test('gpu cards mode reports the average and one value per GPU', () => {
    const cards = readMetric(trio, 'gpu', 'cards')
    expect(cards).toMatchObject({ percent: 50, label: '50%' })
    expect(cards.perGpu).toEqual([10, 50, 90])
  })

  test('null utilization is 0 in perGpu', () => {
    const m = withGpus([gpu(0, { utilPercent: null }), gpu(1, { utilPercent: 40 })])
    expect(readMetric(m, 'gpu', 'cards').perGpu).toEqual([0, 40])
  })

  test('vram avg and max of memory used over total', () => {
    // GPU memory: 25% and 75%
    const m = withGpus([
      gpu(0, { memUsedBytes: 2 * GB, memTotalBytes: 8 * GB }),
      gpu(1, { memUsedBytes: 6 * GB, memTotalBytes: 8 * GB }),
    ])
    expect(readMetric(m, 'vram', 'avg').percent).toBe(50)
    expect(readMetric(m, 'vram', 'max').percent).toBe(75)
  })

  test('gpuTemp percent is temperature over 95 C, capped at 100', () => {
    // avg 70 C, max 80 C
    expect(readMetric(trio, 'gpuTemp', 'max')).toMatchObject({ percent: 84, label: '80°' })
    expect(readMetric(trio, 'gpuTemp', 'avg')).toMatchObject({ percent: 74, label: '70°' })
    const hot = withGpus([gpu(0, { temperatureC: 120 })])
    expect(readMetric(hot, 'gpuTemp', 'max').percent).toBe(100)
  })

  test('gpuTemp cards mode uses the maximum temperature', () => {
    expect(readMetric(trio, 'gpuTemp', 'cards')).toMatchObject({ percent: 84, label: '80°' })
  })

  test('gpuPower is draw over limit with a W label (single GPU)', () => {
    const m = withGpus([gpu(0, { powerW: 150, powerLimitW: 200 })])
    expect(readMetric(m, 'gpuPower', 'avg')).toMatchObject({ percent: 75, label: '150W' })
  })

  test('gpuClock is core clock over max core clock with a G label (single GPU)', () => {
    const m = withGpus([gpu(0, { coreClockMhz: 1500, coreClockMaxMhz: 2000 })])
    expect(readMetric(m, 'gpuClock', 'avg')).toMatchObject({ percent: 75, label: '1.5G' })
  })

  test('memClock is memory clock over max memory clock with a G label (single GPU)', () => {
    const m = withGpus([gpu(0, { memClockMhz: 9000, memClockMaxMhz: 10000 })])
    expect(readMetric(m, 'memClock', 'avg')).toMatchObject({ percent: 90, label: '9.0G' })
  })
})

describe('readMetric missing data', () => {
  test.each(ALL_KEYS)('%s with a null metric is { percent: null, label: "--" }', (key) => {
    for (const mode of GPU_MODES) {
      expect(readMetric(null, key, mode)).toEqual({ percent: null, label: '--' })
    }
  })

  test.each(GPU_KEYS)('%s without gpus is { percent: null, label: "--" }', (key) => {
    for (const mode of GPU_MODES) {
      expect(readMetric(system(), key, mode)).toEqual({ percent: null, label: '--' })
    }
  })

  test('cpu without a cpu section is { percent: null, label: "--" }', () => {
    expect(readMetric(system({ cpu: null }), 'cpu', 'avg')).toEqual({ percent: null, label: '--' })
  })

  test('every key and gpu mode yields a percent in range or null', () => {
    const m = withGpus([gpu(0), gpu(1, { utilPercent: 99 })])
    for (const key of ALL_KEYS) {
      for (const mode of GPU_MODES) {
        const result = readMetric(m, key, mode)
        expect(typeof result.label).toBe('string')
        if (result.percent !== null) {
          expect(result.percent).toBeGreaterThanOrEqual(0)
          expect(result.percent).toBeLessThanOrEqual(100)
        }
      }
    }
  })
})

describe('availableMetrics', () => {
  test('system keys only when there are no gpus', () => {
    expect([...availableMetrics(system())].sort()).toEqual([...SYSTEM_KEYS].sort())
  })

  test('system keys only for an empty gpu list', () => {
    expect([...availableMetrics(withGpus([]))].sort()).toEqual([...SYSTEM_KEYS].sort())
  })

  test('system keys plus gpu keys when gpus are present', () => {
    expect([...availableMetrics(withGpus([gpu(0)]))].sort()).toEqual([...ALL_KEYS].sort())
  })

  test('system keys for a null metrics object', () => {
    expect([...availableMetrics(null)].sort()).toEqual([...SYSTEM_KEYS].sort())
  })
})

describe('defaultMetrics', () => {
  test('gpu hosts default to gpu, vram and gpuTemp', () => {
    expect(defaultMetrics(withGpus([gpu(0)]))).toEqual(['gpu', 'vram', 'gpuTemp'])
  })

  test('hosts without gpus default to cpu, ram and disk', () => {
    expect(defaultMetrics(system())).toEqual(['cpu', 'ram', 'disk'])
    expect(defaultMetrics(null)).toEqual(['cpu', 'ram', 'disk'])
  })
})

describe('metricTone', () => {
  test('null is empty', () => {
    expect(metricTone(null)).toBe('empty')
  })

  test('below 80 is normal', () => {
    expect(metricTone(0)).toBe('normal')
    expect(metricTone(79)).toBe('normal')
  })

  test('80 up to 94 is warn', () => {
    expect(metricTone(80)).toBe('warn')
    expect(metricTone(94)).toBe('warn')
  })

  test('95 and above is danger', () => {
    expect(metricTone(95)).toBe('danger')
    expect(metricTone(100)).toBe('danger')
  })
})

describe('bucketHistory', () => {
  // Fixtures use integer bucket means so the assertions do not depend on rounding.
  const even = [2, 4, 6, 8, 10, 12, 14, 16, 18, 20]

  test('averages the samples into equal buckets, oldest first', () => {
    expect(bucketHistory(even, 5, 10)).toEqual([3, 7, 11, 15, 19])
  })

  test('only the last windowSamples samples are used', () => {
    expect(bucketHistory(even, 2, 4)).toEqual([15, 19])
  })

  test('a window larger than the history uses all samples', () => {
    expect(bucketHistory(even, 5, 100)).toEqual([3, 7, 11, 15, 19])
  })

  test('fewer samples than bars returns the samples unchanged', () => {
    expect(bucketHistory([1, 2, 3], 5, 10)).toEqual([1, 2, 3])
  })

  test('empty history returns an empty list', () => {
    expect(bucketHistory([], 5, 10)).toEqual([])
  })
})
