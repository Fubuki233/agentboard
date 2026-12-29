/**
 * systemMetrics.ts - Thresholds and formatting for the resource gauges.
 */
import type { DiskUsage } from '@shared/types'

export type MeterTone = 'normal' | 'warn' | 'danger' | 'empty'

const WARN_PERCENT = 80
const DANGER_PERCENT = 95
const BYTES_PER_GB = 1024 ** 3

export function meterTone(percent: number | null): MeterTone {
  if (percent === null) return 'empty'
  if (percent >= DANGER_PERCENT) return 'danger'
  return percent >= WARN_PERCENT ? 'warn' : 'normal'
}

export function percentOf(used: number, total: number): number | null {
  return total > 0 ? Math.round((used / total) * 100) : null
}

export function formatGb(bytes: number, digits = 1): string {
  return (bytes / BYTES_PER_GB).toFixed(digits)
}

/** A single disk reading means the system disk, which is what fills up and hurts. */
export function primaryDisk(disks: DiskUsage[] | null): DiskUsage | null {
  if (!disks || disks.length === 0) return null
  return disks.find((disk) => disk.mount === '/') ?? disks[0] ?? null
}
