import { beforeEach, describe, expect, test } from 'bun:test'
import type { SystemMetrics } from '@shared/types'
import { CPU_HISTORY_LENGTH, useSystemMetricsStore } from '../stores/systemMetricsStore'

function metrics(cpuPercent: number | null): SystemMetrics {
  return {
    sampledAt: 1,
    cpu: cpuPercent === null ? null : { percent: cpuPercent, cores: 4, load: [0, 0, 0] },
    memory: null,
    disks: null,
  }
}

beforeEach(() => {
  useSystemMetricsStore.setState({ metrics: null, cpuHistory: [] })
})

describe('systemMetricsStore', () => {
  test('starts empty', () => {
    const state = useSystemMetricsStore.getState()
    expect(state.metrics).toBeNull()
    expect(state.cpuHistory).toEqual([])
  })

  test('history length is 30', () => {
    expect(CPU_HISTORY_LENGTH).toBe(30)
  })

  test('apply stores the metrics and pushes the cpu percent', () => {
    const sample = metrics(42)
    useSystemMetricsStore.getState().apply(sample)
    expect(useSystemMetricsStore.getState().metrics).toBe(sample)
    expect(useSystemMetricsStore.getState().cpuHistory).toEqual([42])
  })

  test('a null cpu updates metrics but pushes nothing', () => {
    useSystemMetricsStore.getState().apply(metrics(10))
    const sample = metrics(null)
    useSystemMetricsStore.getState().apply(sample)
    expect(useSystemMetricsStore.getState().metrics).toBe(sample)
    expect(useSystemMetricsStore.getState().cpuHistory).toEqual([10])
  })

  test('keeps only the newest 30 samples', () => {
    for (let i = 0; i < 35; i += 1) {
      useSystemMetricsStore.getState().apply(metrics(i))
    }
    const history = useSystemMetricsStore.getState().cpuHistory
    expect(history).toHaveLength(30)
    expect(history[0]).toBe(5)
    expect(history[29]).toBe(34)
  })
})
