/**
 * monitorSeries.ts - Turns a host's samples into what the monitor charts draw:
 * a timeline on the real clock, the network scale, and the worst reading tone.
 */
import type { SystemMetrics } from '@shared/types'
import { readMetric, type MetricKey } from './hostMetricKeys'
import { meterTone, percentOf, primaryDisk, type MeterTone } from './systemMetrics'

export const WINDOW_SEC = 600
/** Samples come every two seconds; a longer silence is drawn as a break. */
const GAP_SEC = 15
const KB = 1024
const MIN_RATE_SCALE = 100 * KB

/** One moment on the chart; a null sample breaks the line. */
export interface TimelinePoint {
  /** Seconds since the epoch. */
  at: number
  sample: SystemMetrics | null
}

/** The samples of the last ten minutes, oldest first, with breaks where sampling stopped. */
export function buildTimeline(samples: readonly SystemMetrics[]): TimelinePoint[] {
  const latest = samples[samples.length - 1]
  if (!latest) return []
  const start = latest.sampledAt / 1000 - WINDOW_SEC
  const points: TimelinePoint[] = []
  for (const sample of samples) {
    const at = sample.sampledAt / 1000
    const previous = points[points.length - 1]
    if (at < start || (previous && at <= previous.at)) continue
    if (previous && at - previous.at > GAP_SEC) points.push({ at: previous.at + 1, sample: null })
    points.push({ at, sample })
  }
  return points
}

/** The rate a network chart reaches at its edge: the next round number above the peak. */
export function rateScale(peakBytesPerSec: number): number {
  for (let unit = KB; ; unit *= KB) {
    for (const step of [1, 2, 5, 10, 20, 50, 100, 200, 500]) {
      const scale = step * unit
      if (scale >= MIN_RATE_SCALE && scale >= peakBytesPerSec) return scale
    }
  }
}

export function peakRate(points: readonly TimelinePoint[]): number {
  let peak = 0
  for (const { sample } of points) {
    if (sample?.network) peak = Math.max(peak, sample.network.rxBytesPerSec, sample.network.txBytesPerSec)
  }
  return peak
}

const percentPick = (key: MetricKey) => (metrics: SystemMetrics) => readMetric(metrics, key, 'avg').percent

export const pickCpu = percentPick('cpu')
export const pickMemory = percentPick('ram')
export const pickGpu = percentPick('gpu')
export const pickVram = percentPick('vram')
export const pickReceived = (metrics: SystemMetrics) => metrics.network?.rxBytesPerSec ?? null
/** Sent traffic is drawn below the axis. */
export const pickSent = (metrics: SystemMetrics) => (metrics.network ? -metrics.network.txBytesPerSec : null)

export const pickDisk = (metrics: SystemMetrics) => {
  const disk = primaryDisk(metrics.disks)
  return disk ? percentOf(disk.usedBytes, disk.totalBytes) : null
}

const SEVERITY: MeterTone[] = ['empty', 'normal', 'warn', 'danger']

/** The most serious tone among a host's headline readings. */
export function worstTone(metrics: SystemMetrics | null): MeterTone {
  if (!metrics) return 'empty'
  return [pickCpu, pickMemory, pickGpu, pickVram, pickDisk]
    .map((pick) => meterTone(pick(metrics)))
    .reduce((worst, tone) => (SEVERITY.indexOf(tone) > SEVERITY.indexOf(worst) ? tone : worst), 'empty')
}
