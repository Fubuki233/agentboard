/**
 * sampleReducer.ts - Turns one host's parsed sampling blocks into SystemMetrics.
 * CPU and network are rates, so each host keeps the previous counters; disks are
 * read rarely and carried forward between `df` rounds.
 */
import type { DiskUsage, NetworkRate, SystemMetrics } from '../../shared/types'
import { selectDisks } from '../systemMetrics'
import {
  parseDfKpt,
  parseLoadavg,
  parseMeminfo,
  parseNvidiaSmiCsv,
  parseProcNetDev,
  parseProcStatCpu,
} from './parseSample'

const KIB = 1024

export function createSampleReducer() {
  let previousCpu: { total: number; idle: number } | null = null
  let cpuPercent: number | null = null
  let previousNet: { rxBytes: number; txBytes: number; at: number } | null = null
  let disks: DiskUsage[] | null = null

  function readCpu(sections: Record<string, string>): number | null {
    const counters = sections.stat ? parseProcStatCpu(sections.stat) : null
    if (!counters) return cpuPercent
    if (previousCpu) {
      const totalDelta = counters.total - previousCpu.total
      const idleDelta = counters.idle - previousCpu.idle
      if (totalDelta > 0) {
        cpuPercent = Math.min(100, Math.max(0, Math.round(100 * (1 - idleDelta / totalDelta))))
      }
    }
    previousCpu = counters
    return cpuPercent
  }

  function readNetwork(sections: Record<string, string>, at: number): NetworkRate | null {
    const totals = sections.net ? parseProcNetDev(sections.net) : null
    if (!totals) return null
    const previous = previousNet
    previousNet = { ...totals, at }
    if (!previous) return null
    const seconds = (at - previous.at) / 1000
    if (seconds <= 0) return null
    return {
      rxBytesPerSec: Math.max(0, (totals.rxBytes - previous.rxBytes) / seconds),
      txBytesPerSec: Math.max(0, (totals.txBytes - previous.txBytes) / seconds),
    }
  }

  return {
    reduce(sections: Record<string, string>, at: number): SystemMetrics {
      const percent = readCpu(sections)
      const cores = Number.parseInt(sections.cores ?? '', 10)
      const load = sections.load ? parseLoadavg(sections.load) : null
      const memory = sections.mem ? parseMeminfo(sections.mem) : null
      if (sections.df !== undefined) disks = selectDisks(parseDfKpt(sections.df))
      return {
        sampledAt: at,
        cpu: percent === null
          ? null
          : { percent, cores: Number.isFinite(cores) ? cores : 0, load: load ?? [0, 0, 0] },
        memory: memory
          ? {
              totalBytes: memory.totalKb * KIB,
              usedBytes: (memory.totalKb - memory.availableKb) * KIB,
              availableBytes: memory.availableKb * KIB,
              cacheBytes: memory.cachedKb * KIB,
              swapTotalBytes: memory.swapTotalKb * KIB,
              swapUsedBytes: Math.max(0, memory.swapTotalKb - memory.swapFreeKb) * KIB,
            }
          : null,
        disks,
        network: readNetwork(sections, at),
        gpus: sections.gpu !== undefined ? parseNvidiaSmiCsv(sections.gpu) : null,
      }
    },
  }
}
