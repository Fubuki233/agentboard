// spawnCapture.ts - Run a short-lived command and collect its output without
// streaming it through the JS heap.
//
// Reading child output with `new Response(proc.stdout).text()` allocates large
// zero-filled buffers per pipe and drives frequent main-thread GCs. Profiling
// the live server showed that path costing 6-17ms of main-thread CPU per call,
// versus ~2ms when the child writes into an unlinked temp file that is read
// back once after it exits.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface SpawnCaptureOptions {
  /** Child environment; defaults to inheriting process.env. */
  env?: Record<string, string | undefined>
  /** Kill the child after this many ms; the result then has timedOut=true. */
  timeoutMs?: number
  /** Signal sent on timeout; escalates to SIGKILL if the child outlives it. */
  killSignal?: NodeJS.Signals
  /** 'ignore' discards stderr instead of capturing it. */
  stderr?: 'capture' | 'ignore'
}

export interface SpawnCaptureResult {
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

const KILL_ESCALATION_MS = 1000

let captureDir: string | null = null
let fileSeq = 0

/** Private directory holding the (immediately unlinked) capture files. */
export function getSpawnCaptureDir(): string {
  if (captureDir && fs.existsSync(captureDir)) return captureDir
  const runtimeDir = process.env.XDG_RUNTIME_DIR
  const base = runtimeDir && isWritableDir(runtimeDir) ? runtimeDir : os.tmpdir()
  const created = fs.mkdtempSync(path.join(base, 'agentboard-spawn-'))
  if (captureDir === null) {
    process.once('exit', () => {
      if (captureDir) fs.rmSync(captureDir, { recursive: true, force: true })
    })
  }
  captureDir = created
  return created
}

export async function spawnCapture(
  cmd: string[],
  options: SpawnCaptureOptions = {}
): Promise<SpawnCaptureResult> {
  const captureStderr = options.stderr !== 'ignore'
  const stdoutFd = openUnlinkedFile()
  let stderrFd: number | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let escalation: ReturnType<typeof setTimeout> | null = null
  try {
    if (captureStderr) stderrFd = openUnlinkedFile()
    const proc = Bun.spawn(cmd, {
      stdin: 'ignore',
      stdout: stdoutFd,
      stderr: stderrFd ?? 'ignore',
      ...(options.env ? { env: options.env } : {}),
    })
    let timedOut = false
    if (options.timeoutMs !== undefined) {
      timer = setTimeout(() => {
        timedOut = true
        killQuietly(proc, options.killSignal ?? 'SIGTERM')
        escalation = setTimeout(() => killQuietly(proc, 'SIGKILL'), KILL_ESCALATION_MS)
      }, options.timeoutMs)
    }
    const exitCode = await proc.exited
    return {
      exitCode,
      stdout: readWholeFile(stdoutFd),
      stderr: stderrFd === null ? '' : readWholeFile(stderrFd),
      timedOut,
    }
  } finally {
    if (timer) clearTimeout(timer)
    if (escalation) clearTimeout(escalation)
    fs.closeSync(stdoutFd)
    if (stderrFd !== null) fs.closeSync(stderrFd)
  }
}

function openUnlinkedFile(): number {
  const filePath = path.join(getSpawnCaptureDir(), `${process.pid}-${++fileSeq}`)
  const fd = fs.openSync(filePath, 'wx+', 0o600)
  try {
    fs.unlinkSync(filePath)
  } catch (error) {
    fs.closeSync(fd)
    throw error
  }
  return fd
}

function readWholeFile(fd: number): string {
  const size = fs.fstatSync(fd).size
  if (size === 0) return ''
  const buffer = Buffer.allocUnsafe(size)
  let offset = 0
  while (offset < size) {
    const read = fs.readSync(fd, buffer, offset, size - offset, offset)
    if (read === 0) break
    offset += read
  }
  return buffer.toString('utf8', 0, offset)
}

function killQuietly(proc: { kill: (signal?: NodeJS.Signals) => void }, signal: NodeJS.Signals): void {
  try {
    proc.kill(signal)
  } catch {
    // already exited
  }
}

function isWritableDir(dir: string): boolean {
  try {
    fs.accessSync(dir, fs.constants.W_OK)
    return fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}
