/**
 * remoteScript.ts - The read-only sampling loop a remote host runs over SSH.
 * The script goes to `sh -s` on stdin, so nothing is shell-quoted; it prints
 * one block per round, each closed by `@@END`.
 */
import type { MonitorHost } from '../../shared/types'
import { NVIDIA_SMI_QUERY } from './parseSample'
import { isValidTarget } from './hostStore'

export const SAMPLE_INTERVAL_SEC = 2
/** `df` can hang on a stale network mount, so it runs rarely and under `timeout` when available. */
export const DISK_EVERY_ROUNDS = 15
export const BLOCK_END = '@@END'

export const REMOTE_SAMPLER_SCRIPT = `
export LC_ALL=C
i=0
if command -v timeout >/dev/null 2>&1; then T="timeout 5"; else T=""; fi
echo "@os"; uname -srm
echo "${BLOCK_END}"
while :; do
  echo "@stat"; head -n 1 /proc/stat
  echo "@mem"; cat /proc/meminfo
  echo "@load"; cat /proc/loadavg
  echo "@cores"; nproc 2>/dev/null || getconf _NPROCESSORS_ONLN
  echo "@net"; cat /proc/net/dev
  if [ $((i % ${DISK_EVERY_ROUNDS})) -eq 0 ]; then echo "@df"; $T df -kPT 2>/dev/null; fi
  if command -v nvidia-smi >/dev/null 2>&1; then
    echo "@gpu"; $T nvidia-smi --query-gpu=${NVIDIA_SMI_QUERY} --format=csv,noheader,nounits 2>/dev/null
  fi
  echo "${BLOCK_END}"
  i=$((i + 1))
  sleep ${SAMPLE_INTERVAL_SEC}
done
`

export function buildSshArgs(host: MonitorHost, opts: { connectTimeoutSec?: number } = {}): string[] {
  if (host.target.startsWith('-') || !isValidTarget(host.target)) {
    throw new Error(`Invalid SSH target: ${host.target}`)
  }
  return [
    '-o', 'BatchMode=yes',
    '-o', `ConnectTimeout=${opts.connectTimeoutSec ?? 5}`,
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=2',
    '-p', String(host.port),
    '--', host.target, 'sh', '-s',
  ]
}
