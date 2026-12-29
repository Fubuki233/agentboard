import { beforeEach, describe, expect, test } from 'bun:test'
import type { MonitorHostState, SystemMetrics } from '@shared/types'
import { MAX_SAMPLES, useHostMetricsStore } from '../stores/hostMetricsStore'

const GB = 1024 ** 3

function metrics(cpuPercent: number): SystemMetrics {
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
  }
}

beforeEach(() => {
  useHostMetricsStore.setState({ hosts: [], metrics: {}, samples: {} })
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

  test('keeps each host samples separate, oldest first', () => {
    useHostMetricsStore.getState().apply('a', metrics(10))
    useHostMetricsStore.getState().apply('b', metrics(90))
    useHostMetricsStore.getState().apply('a', metrics(20))
    const { samples, metrics: latest } = useHostMetricsStore.getState()
    expect(samples.a?.map((sample) => sample.cpu?.percent)).toEqual([10, 20])
    expect(samples.b?.map((sample) => sample.cpu?.percent)).toEqual([90])
    expect(latest.a?.cpu?.percent).toBe(20)
  })

  test('caps the samples at MAX_SAMPLES, dropping the oldest', () => {
    const { apply } = useHostMetricsStore.getState()
    for (let i = 0; i < MAX_SAMPLES + 50; i++) apply('local', metrics(i))
    const kept = useHostMetricsStore.getState().samples.local ?? []
    expect(kept).toHaveLength(MAX_SAMPLES)
    expect(kept[0]?.sampledAt).toBe(50)
    expect(kept[kept.length - 1]?.sampledAt).toBe(MAX_SAMPLES + 49)
  })
})
