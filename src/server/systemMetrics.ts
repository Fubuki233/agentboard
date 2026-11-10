/**
 * systemMetrics.ts - Samples CPU, memory and disk use for the workspace top bar.
 * Disks are read rarely and every source is time-limited, because `df` can hang
 * on a stale network mount and must never stall the other readings.
 */
import type { DiskUsage, SystemMetrics } from '../shared/types'

const DISK_INTERVAL_MS = 30_000
const SOURCE_TIMEOUT_MS = 5_000
const IGNORED_TYPES = new Set(['overlay', 'tmpfs', 'devtmpfs', 'squashfs'])
const IGNORED_MOUNTS = ['/usr/lib', '/boot/efi', '/snap', '/run', '/sys', '/proc', '/dev']

export interface RawDisk {
  fs: string
  type: string
  mount: string
  size: number
  used: number
}

interface MetricsSource {
  currentLoad: () => Promise<{ currentLoad: number }>
  mem: () => Promise<{
    total: number
    active: number
    available: number
    buffcache: number
    swaptotal: number
    swapused: number
  }>
  fsSize: () => Promise<RawDisk[]>
  loadavg: () => number[]
  cores: () => number
}

interface SamplerOptions {
  diskIntervalMs?: number
  timeoutMs?: number
  now?: () => number
}

const isIgnoredMount = (mount: string) =>
  IGNORED_MOUNTS.some((prefix) => mount === prefix || mount.startsWith(`${prefix}/`))

/** Real disks only. Bind and network mounts of one filesystem count once. */
export function selectDisks(raw: RawDisk[], limit = 6): DiskUsage[] {
  const unique = new Map<string, RawDisk>()
  for (const disk of raw) {
    if (disk.size <= 0 || IGNORED_TYPES.has(disk.type) || isIgnoredMount(disk.mount)) continue
    const key = `${disk.size}:${disk.used}`
    const existing = unique.get(key)
    if (!existing || disk.mount.length < existing.mount.length) unique.set(key, disk)
  }
  const usage = (disk: RawDisk) => disk.used / disk.size
  return [...unique.values()]
    .sort((a, b) => {
      if (a.mount === '/' || b.mount === '/') return a.mount === '/' ? -1 : 1
      return usage(b) - usage(a)
    })
    .slice(0, limit)
    .map((disk) => ({ mount: disk.mount, totalBytes: disk.size, usedBytes: disk.used }))
}

/** Resolves to null when the source fails or takes too long. */
function attempt<T>(read: () => Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs)
    const finish = (value: T | null) => {
      clearTimeout(timer)
      resolve(value)
    }
    Promise.resolve().then(read).then(finish, () => finish(null))
  })
}

export function createSystemMetricsSampler(source: MetricsSource, options: SamplerOptions = {}) {
  const diskIntervalMs = options.diskIntervalMs ?? DISK_INTERVAL_MS
  const timeoutMs = options.timeoutMs ?? SOURCE_TIMEOUT_MS
  const now = options.now ?? Date.now
  let disks: DiskUsage[] | null = null
  let lastDiskRead = Number.NEGATIVE_INFINITY
  let inFlight: Promise<SystemMetrics> | null = null

  async function collect(): Promise<SystemMetrics> {
    const sampledAt = now()
    const disksDue = sampledAt - lastDiskRead >= diskIntervalMs
    if (disksDue) lastDiskRead = sampledAt
    const [load, memory, rawDisks] = await Promise.all([
      attempt(source.currentLoad, timeoutMs),
      attempt(source.mem, timeoutMs),
      disksDue ? attempt(source.fsSize, timeoutMs) : Promise.resolve(null),
    ])
    if (rawDisks) disks = selectDisks(rawDisks)
    const [one = 0, five = 0, fifteen = 0] = source.loadavg()
    return {
      sampledAt,
      cpu: load ? { percent: Math.round(load.currentLoad), cores: source.cores(), load: [one, five, fifteen] } : null,
      memory: memory
        ? {
            totalBytes: memory.total,
            usedBytes: memory.active,
            availableBytes: memory.available,
            cacheBytes: memory.buffcache,
            swapTotalBytes: memory.swaptotal,
            swapUsedBytes: memory.swapused,
          }
        : null,
      disks,
    }
  }

  return {
    sample(): Promise<SystemMetrics> {
      inFlight ??= collect().finally(() => {
        inFlight = null
      })
      return inFlight
    },
  }
}
