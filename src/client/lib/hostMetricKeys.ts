/**
 * hostMetricKeys.ts - The metrics a monitor cell can show and how each one is
 * read from a SystemMetrics sample: a 0-100 bar height plus a short label.
 */
import type { GpuReading, SystemMetrics } from '@shared/types'
import { meterTone, primaryDisk, type MeterTone } from './systemMetrics'

export const SYSTEM_METRIC_KEYS = ['cpu', 'ram', 'disk', 'net', 'swap', 'load'] as const
export const GPU_METRIC_KEYS = ['gpu', 'vram', 'gpuTemp', 'gpuPower', 'gpuClock', 'memClock'] as const
export type MetricKey = (typeof SYSTEM_METRIC_KEYS)[number] | (typeof GPU_METRIC_KEYS)[number]
export const ALL_METRIC_KEYS: MetricKey[] = [...SYSTEM_METRIC_KEYS, ...GPU_METRIC_KEYS]
export type GpuMode = 'avg' | 'max' | 'cards'

export interface MetricReading {
  percent: number | null
  label: string
  perGpu?: number[]
}

const EMPTY: MetricReading = { percent: null, label: '--' }
/** Network bars are scaled to 100 Mbit/s. */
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
  label: (raw: number) => string,
  options: { withCards?: boolean; cardsCombine?: 'avg' | 'max' } = {}
): MetricReading {
  const picked = gpus.map(pick).filter((entry): entry is { percent: number; raw: number } => entry.percent !== null && entry.raw !== null)
  if (picked.length === 0) return EMPTY
  // Per-card mode draws each card itself; the summary number is the mean, or the hottest card for temperature.
  const summary = mode === 'cards' ? options.cardsCombine ?? 'avg' : mode
  const percent = clamp(combine(picked.map((entry) => entry.percent), summary))
  const raw = combine(picked.map((entry) => entry.raw), summary)
  return {
    percent,
    label: label(raw),
    ...(options.withCards && mode === 'cards' ? { perGpu: gpus.map((gpu) => clamp(pick(gpu).percent ?? 0)) } : {}),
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
      return readGpus(gpus, gpuMode, (gpu) => ({ percent: gpu.utilPercent, raw: gpu.utilPercent }), (raw) => `${Math.round(raw)}%`, { withCards: true })
    case 'vram':
      return readGpus(gpus, gpuMode, (gpu) => {
        const percent = ratio(gpu.memUsedBytes, gpu.memTotalBytes)
        return { percent, raw: percent }
      }, (raw) => `${Math.round(raw)}%`)
    case 'gpuTemp':
      return readGpus(gpus, gpuMode, (gpu) => ({
        percent: gpu.temperatureC === null ? null : clamp((gpu.temperatureC / TEMP_FULL_SCALE_C) * 100),
        raw: gpu.temperatureC,
      }), (raw) => `${Math.round(raw)}°`, { cardsCombine: 'max' })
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

export function defaultMetrics(metrics: SystemMetrics | null): MetricKey[] {
  return hasGpus(metrics) ? ['gpu', 'vram', 'gpuTemp'] : ['cpu', 'ram', 'disk']
}

export function metricTone(percent: number | null): MeterTone {
  return meterTone(percent)
}

/** Averages the newest `windowSamples` samples into `bars` buckets, oldest first. */
export function bucketHistory(samples: number[], bars: number, windowSamples: number): number[] {
  const recent = samples.slice(-windowSamples)
  if (recent.length <= bars) return recent
  const size = recent.length / bars
  return Array.from({ length: bars }, (_, index) => {
    const bucket = recent.slice(Math.floor(index * size), Math.floor((index + 1) * size))
    return Math.round(bucket.reduce((sum, value) => sum + value, 0) / Math.max(1, bucket.length))
  })
}

export { primaryDisk }
