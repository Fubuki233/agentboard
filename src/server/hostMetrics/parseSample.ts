/**
 * parseSample.ts - Parsers for the text a host prints each sampling round:
 * /proc files, `df -kPT` and `nvidia-smi` CSV. All pure, so remote and local
 * hosts share them and tests can feed real captures.
 */
import type { GpuReading } from '../../shared/types'
import type { RawDisk } from '../systemMetrics'

const BYTES_PER_MIB = 1024 * 1024
const BYTES_PER_KIB = 1024
const GPU_FIELD_COUNT = 12
const IGNORED_INTERFACE_PREFIXES = ['docker', 'veth', 'br-', 'virbr', 'cni', 'flannel']

/** The query `REMOTE_SAMPLER_SCRIPT` and the local sampler pass to nvidia-smi. */
export const NVIDIA_SMI_QUERY =
  'index,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,power.limit,clocks.gr,clocks.max.gr,clocks.mem,clocks.max.mem'

function finite(value: string | undefined): number | null {
  if (value === undefined) return null
  const trimmed = value.trim()
  if (trimmed === '' || /n\/a|not supported/i.test(trimmed)) return null
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

function mib(value: string | undefined): number | null {
  const parsed = finite(value)
  return parsed === null ? null : parsed * BYTES_PER_MIB
}

export function parseNvidiaSmiCsv(text: string): GpuReading[] {
  const gpus: GpuReading[] = []
  for (const line of text.split('\n')) {
    const fields = line.split(',').map((field) => field.trim())
    if (fields.length < GPU_FIELD_COUNT) continue
    const index = finite(fields[0])
    if (index === null) continue
    gpus.push({
      index,
      name: fields[1] ?? '',
      utilPercent: finite(fields[2]),
      memUsedBytes: mib(fields[3]),
      memTotalBytes: mib(fields[4]),
      temperatureC: finite(fields[5]),
      powerW: finite(fields[6]),
      powerLimitW: finite(fields[7]),
      coreClockMhz: finite(fields[8]),
      coreClockMaxMhz: finite(fields[9]),
      memClockMhz: finite(fields[10]),
      memClockMaxMhz: finite(fields[11]),
    })
  }
  return gpus
}

const isPhysicalInterface = (name: string) =>
  name !== 'lo' && !IGNORED_INTERFACE_PREFIXES.some((prefix) => name.startsWith(prefix))

/** Totals across real interfaces; container bridges and loopback double count or never leave the host. */
export function parseProcNetDev(text: string): { rxBytes: number; txBytes: number } | null {
  let rxBytes = 0
  let txBytes = 0
  let seen = false
  for (const line of text.split('\n')) {
    const colon = line.indexOf(':')
    if (colon < 0) continue
    const name = line.slice(0, colon).trim()
    if (!name || name.includes(' ') || name.includes('|')) continue
    const numbers = line.slice(colon + 1).trim().split(/\s+/).map(Number)
    if (numbers.length < 9 || numbers.some((value) => !Number.isFinite(value))) continue
    seen = true
    if (!isPhysicalInterface(name)) continue
    rxBytes += numbers[0]
    txBytes += numbers[8]
  }
  return seen ? { rxBytes, txBytes } : null
}

/** Aggregate CPU line. iowait counts as idle, matching `top`. */
export function parseProcStatCpu(line: string): { total: number; idle: number } | null {
  const first = line.split('\n').find((candidate) => candidate.startsWith('cpu '))
  if (!first) return null
  const values = first.trim().split(/\s+/).slice(1, 9).map(Number)
  if (values.length < 4 || values.some((value) => !Number.isFinite(value))) return null
  const total = values.reduce((sum, value) => sum + value, 0)
  return { total, idle: values[3] + (values[4] ?? 0) }
}

export interface MeminfoReading {
  totalKb: number
  availableKb: number
  cachedKb: number
  swapTotalKb: number
  swapFreeKb: number
}

export function parseMeminfo(text: string): MeminfoReading | null {
  const fields = new Map<string, number>()
  for (const line of text.split('\n')) {
    const match = /^(\w+(?:\(\w+\))?):\s+(\d+)/.exec(line)
    if (match) fields.set(match[1], Number(match[2]))
  }
  const totalKb = fields.get('MemTotal')
  if (totalKb === undefined) return null
  const get = (key: string) => fields.get(key) ?? 0
  return {
    totalKb,
    availableKb: fields.get('MemAvailable') ?? get('MemFree'),
    cachedKb: Math.max(0, get('Buffers') + get('Cached') + get('SReclaimable') - get('Shmem')),
    swapTotalKb: get('SwapTotal'),
    swapFreeKb: get('SwapFree'),
  }
}

export function parseLoadavg(text: string): [number, number, number] | null {
  const values = text.trim().split(/\s+/).slice(0, 3).map(Number)
  if (values.length < 3 || values.some((value) => !Number.isFinite(value))) return null
  return [values[0], values[1], values[2]]
}

/** `df -kPT`: Filesystem Type 1024-blocks Used Available Capacity Mounted-on. */
export function parseDfKpt(text: string): RawDisk[] {
  const disks: RawDisk[] = []
  for (const line of text.split('\n').slice(1)) {
    const columns = line.trim().split(/\s+/)
    if (columns.length < 7) continue
    const size = Number(columns[2])
    const used = Number(columns[3])
    if (!Number.isFinite(size) || !Number.isFinite(used)) continue
    disks.push({
      fs: columns[0],
      type: columns[1],
      size: size * BYTES_PER_KIB,
      used: used * BYTES_PER_KIB,
      mount: columns.slice(6).join(' '),
    })
  }
  return disks
}

/** Splits one sampling block on `@name` marker lines. */
export function splitSampleSections(block: string): Record<string, string> {
  const sections: Record<string, string> = {}
  let current: string | null = null
  let lines: string[] = []
  const flush = () => {
    if (current !== null) sections[current] = lines.join('\n')
  }
  for (const line of block.split('\n')) {
    const marker = /^@([a-z]+)\s*$/.exec(line)
    if (marker) {
      flush()
      current = marker[1]
      lines = []
    } else if (current !== null) {
      lines.push(line)
    }
  }
  flush()
  return sections
}
