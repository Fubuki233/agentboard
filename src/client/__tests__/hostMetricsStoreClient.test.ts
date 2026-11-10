import { beforeEach, describe, expect, test } from 'bun:test'
import type { GpuReading, MonitorHostState, SystemMetrics } from '@shared/types'
import { useHostMetricsStore } from '../stores/hostMetricsStore'

const HISTORY_LENGTH = 300
const GB = 1024 ** 3

function metrics(cpuPercent: number, gpus?: GpuReading[]): SystemMetrics {
  return {
    sampledAt: cpuPercent,
    cpu: { percent: cpuPercent, cores: 4, load: [1, 1, 1] },
    memory: {
      totalBytes: 16 * GB,
      usedBytes: 8 * GB,
      availableBytes: 8 * GB,
      cacheBytes: 0,
      swapTotalBytes: 0,
      swapUsedBytes: 0,
    },
    disks: [{ mount: '/', totalBytes: 100 * GB, usedBytes: 25 * GB }],
    ...(gpus ? { gpus } : {}),
  }
}

const gpu = (utilPercent: number): GpuReading => ({
  index: 0,
  name: 'GPU',
  utilPercent,
  memUsedBytes: 2 * GB,
  memTotalBytes: 8 * GB,
  temperatureC: 60,
  powerW: 100,
  powerLimitW: 200,
  coreClockMhz: 1000,
  coreClockMaxMhz: 2000,
  memClockMhz: 5000,
  memClockMaxMhz: 10000,
})

beforeEach(() => {
  useHostMetricsStore.setState({ hosts: [], metrics: {}, history: {} })
})

describe('hostMetricsStore setHosts', () => {
  test('replaces the host list', () => {
    const hosts: MonitorHostState[] = [
      { id: 'local', name: 'this-box', target: 'localhost', port: 0, source: 'local', status: 'ok' },
    ]
    useHostMetricsStore.getState().setHosts(hosts)
    expect(useHostMetricsStore.getState().hosts).toEqual(hosts)
  })
})

describe('hostMetricsStore apply', () => {
  test('stores the latest metrics for the host', () => {
    const sample = metrics(42)
    useHostMetricsStore.getState().apply('local', sample)
    expect(useHostMetricsStore.getState().metrics.local).toEqual(sample)
  })

  test('appends one history value per metric key', () => {
    useHostMetricsStore.getState().apply('local', metrics(10))
    useHostMetricsStore.getState().apply('local', metrics(20))
    useHostMetricsStore.getState().apply('local', metrics(30))
    const history = useHostMetricsStore.getState().history.local
    expect(history?.cpu).toEqual([10, 20, 30])
    expect(history?.ram).toEqual([50, 50, 50])
    expect(history?.disk).toEqual([25, 25, 25])
  })

  test('skips keys whose percent is null', () => {
    useHostMetricsStore.getState().apply('local', metrics(10))
    const history = useHostMetricsStore.getState().history.local
    expect(history?.gpu).toBeUndefined()
    expect(history?.vram).toBeUndefined()
  })

  test('records GPU keys using the avg mode when gpus are present', () => {
    useHostMetricsStore.getState().apply('gpu-box', metrics(10, [gpu(20)]))
    useHostMetricsStore.getState().apply('gpu-box', metrics(10, [gpu(40)]))
    expect(useHostMetricsStore.getState().history['gpu-box']?.gpu).toEqual([20, 40])
  })

  test('keeps each host history separate', () => {
    useHostMetricsStore.getState().apply('a', metrics(10))
    useHostMetricsStore.getState().apply('b', metrics(90))
    const { history } = useHostMetricsStore.getState()
    expect(history.a?.cpu).toEqual([10])
    expect(history.b?.cpu).toEqual([90])
  })

  test(`caps each key history at ${HISTORY_LENGTH} samples, dropping the oldest`, () => {
    const { apply } = useHostMetricsStore.getState()
    for (let i = 0; i < HISTORY_LENGTH + 50; i++) {
      apply('local', metrics(i % 100))
    }
    const cpu = useHostMetricsStore.getState().history.local?.cpu ?? []
    expect(cpu).toHaveLength(HISTORY_LENGTH)
    // The first 50 samples (0..49) were dropped, so the oldest kept is sample 50.
    expect(cpu[0]).toBe(50)
    expect(cpu[cpu.length - 1]).toBe((HISTORY_LENGTH + 49) % 100)
  })
})
