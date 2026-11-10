/**
 * localExtras.ts - Network rate and NVIDIA GPUs for this server, which the
 * systeminformation-based sampler does not cover. Both are optional: no
 * /proc/net/dev or no nvidia-smi simply leaves the section null.
 */
import fs from 'node:fs/promises'
import type { GpuReading, NetworkRate } from '../../shared/types'
import { spawnCapture } from '../spawnCapture'
import { NVIDIA_SMI_QUERY } from './parseSample'
import { createSampleReducer } from './sampleReducer'

const NVIDIA_SMI_TIMEOUT_MS = 5_000

export interface LocalExtrasSource {
  readNetDev: () => Promise<string | null>
  readGpuCsv: () => Promise<string | null>
}

const defaultSource: LocalExtrasSource = {
  readNetDev: () => fs.readFile('/proc/net/dev', 'utf8').catch(() => null),
  async readGpuCsv() {
    if (!Bun.which('nvidia-smi')) return null
    const result = await spawnCapture(
      ['nvidia-smi', `--query-gpu=${NVIDIA_SMI_QUERY}`, '--format=csv,noheader,nounits'],
      { timeoutMs: NVIDIA_SMI_TIMEOUT_MS, stderr: 'ignore' }
    )
    return result.exitCode === 0 ? result.stdout : null
  },
}

export function createLocalExtras(source: LocalExtrasSource = defaultSource, now: () => number = Date.now) {
  const reducer = createSampleReducer()
  return {
    async sample(): Promise<{ network: NetworkRate | null; gpus: GpuReading[] | null }> {
      const [net, gpu] = await Promise.all([source.readNetDev(), source.readGpuCsv()])
      const sections: Record<string, string> = {}
      if (net !== null) sections.net = net
      if (gpu !== null) sections.gpu = gpu
      const metrics = reducer.reduce(sections, now())
      return { network: metrics.network ?? null, gpus: metrics.gpus?.length ? metrics.gpus : null }
    },
  }
}
