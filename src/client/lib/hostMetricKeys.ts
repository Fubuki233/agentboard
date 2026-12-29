/**
 * hostMetricKeys.ts - The metrics the monitor can show and how each one is
 * read from a SystemMetrics sample: a 0-100 percentage plus a short label.
 */
import type { GpuReading, SystemMetrics } from '@shared/types'

export const SYSTEM_METRIC_KEYS = ['cpu', 'ram', 'disk', 'net', 'swap', 'load'] as const
export const GPU_METRIC_KEYS = ['gpu', 'vram', 'gpuTemp', 'gpuPower', 'gpuClock', 'memClock'] as const
export type MetricKey = (typeof SYSTEM_METRIC_KEYS)[number] | (typeof GPU_METRIC_KEYS)[number]
export const ALL_METRIC_KEYS: MetricKey[] = [...SYSTEM_METRIC_KEYS, ...GPU_METRIC_KEYS]
export type GpuMode = 'avg' | 'max'

export interface MetricReading {
  percent: number | null
  label: string
}

const EMPTY: MetricReading = { percent: null, label: '--' }
/** Network load is measured against 100 Mbit/s. */
const NET_FULL_SCALE_BYTES = 12.5 * 1024 * 1024
const TEMP_FULL_SCALE_C = 95

const clamp = (value: number) => Math.max(0, Math.min(100, Math.round(value)))
const ratio = (used: number | null, total: number | null) =>
  used === null || total === null || total <= 0 ? null : clamp((used / total) * 100)

export function formatRate(bytesPerSec: number): string {
  if (bytesPerSec < 1024) return `${Math.round(bytesPerSec)}B`
  if (bytesPerSec < 1024 ** 2) return `${Math.round(bytesPerSec / 1024)}K`
  return `${(bytesPerSec / 1024 ** 2).toFixed(1)}M`
}

/** A rate with its unit written out, for places with room for it. */
export function formatRateWithUnit(bytesPerSec: number): string {
  if (bytesPerSec < 1024) return `${Math.round(bytesPerSec)} B/s`
  if (bytesPerSec < 1024 ** 2) return `${Math.round(bytesPerSec / 1024)} KB/s`
  if (bytesPerSec < 1024 ** 3) return `${Number((bytesPerSec / 1024 ** 2).toFixed(1))} MB/s`
  return `${Number((bytesPerSec / 1024 ** 3).toFixed(1))} GB/s`
}

const ghz = (mhz: number) => `${(mhz / 1000).toFixed(1)}G`

function combine(values: number[], mode: GpuMode): number {
  if (mode === 'max') return Math.max(...values)
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

/** Reads one number per GPU, combines them, and labels the result. */
function readGpus(
  gpus: GpuReading[],
  mode: GpuMode,
  pick: (gpu: GpuReading) => { percent: number | null; raw: number | null },
  label: (raw: number) => string
): MetricReading {
  const picked = gpus.map(pick).filter((entry): entry is { percent: number; raw: number } => entry.percent !== null && entry.raw !== null)
  if (picked.length === 0) return EMPTY
  return {
    percent: clamp(combine(picked.map((entry) => entry.percent), mode)),
    label: label(combine(picked.map((entry) => entry.raw), mode)),
  }
}

export function readMetric(metrics: SystemMetrics | null, key: MetricKey, gpuMode: GpuMode): MetricReading {
  if (!metrics) return EMPTY
  const memory = metrics.memory
  const gpus = metrics.gpus ?? []
  switch (key) {
    case 'cpu':
      return metrics.cpu ? { percent: metrics.cpu.percent, label: `${metrics.cpu.percent}%` } : EMPTY
    case 'ram': {
      const percent = memory ? ratio(memory.usedBytes, memory.totalBytes) : null
      return percent === null ? EMPTY : { percent, label: `${percent}%` }
    }
    case 'swap': {
      if (!memory) return EMPTY
      const percent = memory.swapTotalBytes > 0 ? clamp((memory.swapUsedBytes / memory.swapTotalBytes) * 100) : 0
      return { percent, label: `${percent}%` }
    }
    case 'disk': {
      const disks = metrics.disks ?? []
      if (disks.length === 0) return EMPTY
      const percent = Math.max(...disks.map((disk) => ratio(disk.usedBytes, disk.totalBytes) ?? 0))
      return { percent, label: `${percent}%` }
    }
    case 'load': {
      const cpu = metrics.cpu
      if (!cpu || cpu.cores <= 0) return EMPTY
      return { percent: clamp((cpu.load[0] / cpu.cores) * 100), label: cpu.load[0].toFixed(2) }
    }
    case 'net': {
      const net = metrics.network
      if (!net) return EMPTY
      return { percent: clamp((net.rxBytesPerSec / NET_FULL_SCALE_BYTES) * 100), label: `↓${formatRate(net.rxBytesPerSec)}` }
    }
    case 'gpu':
      return readGpus(gpus, gpuMode, (gpu) => ({ percent: gpu.utilPercent, raw: gpu.utilPercent }), (raw) => `${Math.round(raw)}%`)
    case 'vram':
      return readGpus(gpus, gpuMode, (gpu) => {
        const percent = ratio(gpu.memUsedBytes, gpu.memTotalBytes)
        return { percent, raw: percent }
      }, (raw) => `${Math.round(raw)}%`)
    case 'gpuTemp':
      return readGpus(gpus, gpuMode, (gpu) => ({
        percent: gpu.temperatureC === null ? null : clamp((gpu.temperatureC / TEMP_FULL_SCALE_C) * 100),
        raw: gpu.temperatureC,
      }), (raw) => `${Math.round(raw)}°`)
    case 'gpuPower':
      return readGpus(gpus, gpuMode, (gpu) => ({ percent: ratio(gpu.powerW, gpu.powerLimitW), raw: gpu.powerW }), (raw) => `${Math.round(raw)}W`)
    case 'gpuClock':
      return readGpus(gpus, gpuMode, (gpu) => ({ percent: ratio(gpu.coreClockMhz, gpu.coreClockMaxMhz), raw: gpu.coreClockMhz }), ghz)
    case 'memClock':
      return readGpus(gpus, gpuMode, (gpu) => ({ percent: ratio(gpu.memClockMhz, gpu.memClockMaxMhz), raw: gpu.memClockMhz }), ghz)
  }
}

const hasGpus = (metrics: SystemMetrics | null) => Boolean(metrics?.gpus?.length)

export function availableMetrics(metrics: SystemMetrics | null): MetricKey[] {
  return hasGpus(metrics) ? ALL_METRIC_KEYS : [...SYSTEM_METRIC_KEYS]
}

export function defaultMetrics(): MetricKey[] {
  return ['cpu', 'ram']
}
