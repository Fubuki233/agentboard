/**
 * remoteStream.ts - One long-lived `ssh host sh -s` per remote machine. The
 * remote loop prints a block every round; we parse each block as it arrives,
 * restart with backoff when ssh exits, and kill a stream that goes quiet.
 */
import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { MonitorHost, MonitorHostStatus, SystemMetrics } from '../../shared/types'
import { BLOCK_END, REMOTE_SAMPLER_SCRIPT, SAMPLE_INTERVAL_SEC, buildSshArgs } from './remoteScript'
import { splitSampleSections } from './parseSample'
import { createSampleReducer } from './sampleReducer'

const MIN_BACKOFF_MS = 2_000
const MAX_BACKOFF_MS = 5 * 60_000
/** Several missed rounds (df and nvidia-smi are time-limited to 5 s each). */
const STALL_MS = SAMPLE_INTERVAL_SEC * 1000 + 15_000
const MAX_BUFFER_CHARS = 1_000_000

export interface StreamHandlers {
  onMetrics: (metrics: SystemMetrics) => void
  onStatus: (status: MonitorHostStatus, error?: string) => void
}

export interface HostStream {
  start: () => void
  stop: () => void
}

type Spawn = (cmd: string, args: string[]) => ChildProcessWithoutNullStreams

export interface RemoteStreamOptions {
  spawn?: Spawn
  now?: () => number
  /** Extra ssh options split from AGENTBOARD_REMOTE_SSH_OPTS. */
  sshOptions?: string[]
}

export function createRemoteHostStream(
  host: MonitorHost,
  handlers: StreamHandlers,
  options: RemoteStreamOptions = {}
): HostStream {
  const spawn = options.spawn ?? ((cmd, args) => nodeSpawn(cmd, args, { stdio: 'pipe' }))
  const now = options.now ?? Date.now
  let child: ChildProcessWithoutNullStreams | null = null
  let running = false
  let failures = 0
  let restartTimer: ReturnType<typeof setTimeout> | null = null
  let stallTimer: ReturnType<typeof setTimeout> | null = null

  const clearTimers = () => {
    if (restartTimer) clearTimeout(restartTimer)
    if (stallTimer) clearTimeout(stallTimer)
    restartTimer = null
    stallTimer = null
  }

  const armStall = () => {
    if (stallTimer) clearTimeout(stallTimer)
    stallTimer = setTimeout(() => child?.kill('SIGKILL'), STALL_MS)
  }

  function launch() {
    if (!running) return
    handlers.onStatus('connecting')
    const reducer = createSampleReducer()
    let buffer = ''
    let lastError = ''
    let args: string[]
    try {
      args = [...(options.sshOptions ?? []), ...buildSshArgs(host)]
    } catch (error) {
      handlers.onStatus('error', error instanceof Error ? error.message : String(error))
      return
    }
    const proc = spawn('ssh', args)
    child = proc
    armStall()

    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk: string) => {
      buffer += chunk
      if (buffer.length > MAX_BUFFER_CHARS) buffer = buffer.slice(-MAX_BUFFER_CHARS)
      let end = buffer.indexOf(`${BLOCK_END}\n`)
      while (end >= 0) {
        const block = buffer.slice(0, end)
        buffer = buffer.slice(end + BLOCK_END.length + 1)
        armStall()
        const sections = splitSampleSections(block)
        if (sections.stat !== undefined) {
          failures = 0
          handlers.onMetrics(reducer.reduce(sections, now()))
          handlers.onStatus('ok')
        }
        end = buffer.indexOf(`${BLOCK_END}\n`)
      }
    })
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (chunk: string) => {
      const line = chunk.trim().split('\n').filter(Boolean).pop()
      if (line) lastError = line
    })
    proc.on('error', (error) => {
      lastError = error.message
    })
    proc.on('close', (code) => {
      if (child !== proc) return
      child = null
      if (stallTimer) clearTimeout(stallTimer)
      if (!running) return
      failures += 1
      const delay = Math.min(MAX_BACKOFF_MS, MIN_BACKOFF_MS * 2 ** (failures - 1))
      handlers.onStatus('error', lastError || `ssh exited with code ${code ?? 'unknown'}`)
      restartTimer = setTimeout(launch, delay)
    })
    proc.stdin.on('error', () => {})
    proc.stdin.end(REMOTE_SAMPLER_SCRIPT)
  }

  return {
    start() {
      if (running) return
      running = true
      failures = 0
      launch()
    },
    stop() {
      running = false
      clearTimers()
      const proc = child
      child = null
      proc?.kill('SIGTERM')
      handlers.onStatus('idle')
    },
  }
}
