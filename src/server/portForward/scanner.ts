/**
 * scanner.ts - Local TCP listening port discovery with tmux session attribution.
 * Uses /proc/net/tcp(6) on Linux (zero subprocesses for socket enumeration) and
 * falls back to lsof on macOS.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  isValidPort,
  parseLocalhostPortUrl,
  type DetectedPort,
  type PortEntry,
  type PortForwardRule,
  type PortProtocol,
} from '../../shared/portForward'
import type { Session } from '../../shared/types'
import { spawnCapture } from '../spawnCapture'
import type { PortForwardStore } from './store'

export interface RawListeningSocket {
  port: number
  bindAddress: string
  inode: string
}

export interface TmuxPaneOwner {
  panePid: number
  sessionId: string
  sessionName: string
}

export interface TerminalUrlHint {
  port: number
  protocol: PortProtocol
  nextPath: string
  sessionId: string
  sessionName: string
  seenAt: number
}

// Inline SGR style escapes (colors/bold) are removed without adding spaces so
// colored URLs stay intact; cursor-positioning and other control escapes become
// spaces so adjacent TUI columns (e.g. `http://localhost:8765/` + `\x1b[1;40H`
// + `-Agentboard`) never concatenate into bogus paths like `/-Agentboard`.
// eslint-disable-next-line no-control-regex
const ANSI_SGR_REGEX = /\x1b\[[0-9;]*m/g
// eslint-disable-next-line no-control-regex
const ANSI_CONTROL_REGEX = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g
const LOCAL_URL_IN_OUTPUT_REGEX =
  /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d{2,5}(?:\/[A-Za-z0-9\-._~:@!$&'*+,;=%/?#]*)?/gi
const TRAILING_URL_PUNCTUATION = /[.,;:!?]+$/
const URL_HINT_TTL_MS = 10 * 60 * 1000
const TERMINAL_SCAN_DEBOUNCE_MS = 250

/** Extracts sanitized local http(s) URLs printed in a terminal output chunk. */
export function extractLocalUrlsFromTerminalOutput(
  chunk: string
): Array<{ port: number; protocol: PortProtocol; nextPath: string }> {
  if (!chunk || !chunk.includes('://')) return []
  const cleaned = chunk.replace(ANSI_SGR_REGEX, '').replace(ANSI_CONTROL_REGEX, ' ')
  const matches = cleaned.match(LOCAL_URL_IN_OUTPUT_REGEX)
  if (!matches) return []
  const byPort = new Map<number, { port: number; protocol: PortProtocol; nextPath: string }>()
  for (const raw of matches) {
    const trimmed = raw.replace(TRAILING_URL_PUNCTUATION, '')
    const parsed = parseLocalhostPortUrl(trimmed)
    if (!parsed) continue
    const prior = byPort.get(parsed.port)
    if (!prior || (prior.nextPath === '/' && parsed.nextPath !== '/') || parsed.nextPath !== '/') {
      byPort.set(parsed.port, parsed)
    }
  }
  return [...byPort.values()]
}

const IGNORED_SYSTEM_PROCESSES = new Set([
  'sshd',
  'systemd',
  'systemd-resolve',
  'systemd-resolved',
  'rpcbind',
  'cupsd',
  'avahi-daemon',
  'chronyd',
  'master',
  'exim4',
  'dnsmasq',
  'containerd',
  'dockerd',
])

/** Agent/IDE internal RPC processes whose ephemeral sockets clutter the Ports list. */
const IGNORED_AGENT_PROCESSES = new Set([
  'agy',
  'claude',
  'codex',
  'language_server',
])

/** Linux default ip_local_port_range start; unowned ports at or above this are usually internal/ephemeral. */
const EPHEMERAL_PORT_START = 32768

function decodeIpv4Hex(hex: string): string {
  if (hex.length !== 8) return '0.0.0.0'
  const b0 = Number.parseInt(hex.slice(6, 8), 16)
  const b1 = Number.parseInt(hex.slice(4, 6), 16)
  const b2 = Number.parseInt(hex.slice(2, 4), 16)
  const b3 = Number.parseInt(hex.slice(0, 2), 16)
  if ([b0, b1, b2, b3].some(Number.isNaN)) return '0.0.0.0'
  return `${b0}.${b1}.${b2}.${b3}`
}

function decodeIpv6Hex(hex: string): string {
  if (hex.length !== 32) return '::'
  const upper = hex.toUpperCase()
  if (upper === '00000000000000000000000000000000') return '::'
  if (upper === '00000000000000000000000001000000') return '::1'
  // IPv4-mapped IPv6: ::ffff:a.b.c.d -> 00000000 00000000 FFFF0000 <ipv4-le>
  if (upper.startsWith('0000000000000000FFFF0000')) {
    return decodeIpv4Hex(upper.slice(24, 32))
  }
  const groups: string[] = []
  for (let i = 0; i < 32; i += 8) {
    const word = upper.slice(i, i + 8)
    // Little-endian 32-bit word -> two big-endian 16-bit groups.
    const g1 = `${word.slice(6, 8)}${word.slice(4, 6)}`.replace(/^0+/, '') || '0'
    const g2 = `${word.slice(2, 4)}${word.slice(0, 2)}`.replace(/^0+/, '') || '0'
    groups.push(g1.toLowerCase(), g2.toLowerCase())
  }
  return groups.join(':')
}

/** Parses `/proc/net/tcp` or `/proc/net/tcp6` content for TCP_LISTEN (`0A`) sockets. */
export function parseProcNetTcp(content: string, isIpv6: boolean): RawListeningSocket[] {
  const results: RawListeningSocket[] = []
  const lines = content.split('\n')
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index]?.trim()
    if (!line) continue
    const fields = line.split(/\s+/)
    if (fields.length < 10) continue
    const localAddress = fields[1]
    const state = fields[3]
    const inode = fields[9]
    if (!localAddress || state !== '0A' || !inode || inode === '0') continue
    const colon = localAddress.indexOf(':')
    if (colon < 0) continue
    const ipHex = localAddress.slice(0, colon)
    const portHex = localAddress.slice(colon + 1)
    const port = Number.parseInt(portHex, 16)
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue
    const bindAddress = isIpv6 ? decodeIpv6Hex(ipHex) : decodeIpv4Hex(ipHex)
    results.push({ port, bindAddress, inode })
  }
  return results
}

/** Parses `lsof -iTCP -sTCP:LISTEN -P -n -F pcn` output (macOS fallback). */
export function parseLsofListening(output: string): DetectedPort[] {
  const byPort = new Map<number, DetectedPort>()
  let pid: number | undefined
  let processName: string | undefined

  for (const rawLine of output.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    const tag = line[0]
    const value = line.slice(1)
    if (tag === 'p') {
      const parsed = Number.parseInt(value, 10)
      pid = Number.isInteger(parsed) ? parsed : undefined
      processName = undefined
    } else if (tag === 'c') {
      processName = value || undefined
    } else if (tag === 'n') {
      const cleaned = value.replace(/\s*\(LISTEN\)\s*$/, '')
      const colon = cleaned.lastIndexOf(':')
      if (colon < 0) continue
      const port = Number.parseInt(cleaned.slice(colon + 1), 10)
      if (!Number.isInteger(port) || port < 1 || port > 65535) continue
      const hostPart = cleaned.slice(0, colon).replace(/^\[|\]$/g, '')
      const bindAddress = hostPart === '*' ? '0.0.0.0' : hostPart
      if (!byPort.has(port)) {
        byPort.set(port, { port, bindAddress, pid, processName })
      }
    }
  }
  return [...byPort.values()]
}

function parsePpidFromStat(statContent: string): number | null {
  const closeParen = statContent.lastIndexOf(')')
  if (closeParen < 0) return null
  const rest = statContent.slice(closeParen + 2).trim().split(/\s+/)
  // Fields after ') ': [0]=state, [1]=ppid
  const ppid = Number.parseInt(rest[1] ?? '', 10)
  return Number.isInteger(ppid) && ppid > 0 ? ppid : null
}

async function readProcProcessTable(
  procRoot: string,
  targetInodes: ReadonlySet<string>
): Promise<{
  inodeToPid: Map<string, number>
  pidInfo: Map<number, { comm: string; ppid: number | null }>
}> {
  const inodeToPid = new Map<string, number>()
  const pidInfo = new Map<number, { comm: string; ppid: number | null }>()

  let entries: string[]
  try {
    entries = await fs.readdir(procRoot)
  } catch {
    return { inodeToPid, pidInfo }
  }

  const pids = entries
    .filter((name) => /^\d+$/.test(name))
    .map((name) => Number.parseInt(name, 10))

  await Promise.all(
    pids.map(async (pid) => {
      const procDir = path.join(procRoot, String(pid))
      try {
        const [statRaw, commRaw] = await Promise.all([
          fs.readFile(path.join(procDir, 'stat'), 'utf8'),
          fs.readFile(path.join(procDir, 'comm'), 'utf8'),
        ])
        pidInfo.set(pid, {
          comm: commRaw.trim(),
          ppid: parsePpidFromStat(statRaw),
        })
      } catch {
        return
      }

      if (targetInodes.size === 0) return
      let fds: string[]
      try {
        fds = await fs.readdir(path.join(procDir, 'fd'))
      } catch {
        return
      }
      for (const fd of fds) {
        try {
          const target = await fs.readlink(path.join(procDir, 'fd', fd))
          if (!target.startsWith('socket:[') || !target.endsWith(']')) continue
          const inode = target.slice(8, -1)
          if (targetInodes.has(inode) && !inodeToPid.has(inode)) {
            inodeToPid.set(inode, pid)
          }
        } catch {
          // Process exited or fd closed mid-scan.
        }
      }
    })
  )

  return { inodeToPid, pidInfo }
}

function resolveTmuxOwner(
  pid: number,
  pidInfo: ReadonlyMap<number, { comm: string; ppid: number | null }>,
  paneOwners: ReadonlyMap<number, TmuxPaneOwner>
): TmuxPaneOwner | undefined {
  let cursor: number | null = pid
  for (let depth = 0; depth < 32 && cursor !== null; depth += 1) {
    const owner = paneOwners.get(cursor)
    if (owner) return owner
    const next: number | null = pidInfo.get(cursor)?.ppid ?? null
    if (next === cursor) break
    cursor = next
  }
  return undefined
}

export function shouldFilterDetectedPort(
  port: number,
  selfPort: number,
  pid: number | undefined,
  selfPid: number,
  processName: string | undefined,
  hasSessionOwner: boolean
): boolean {
  if (port === selfPort) return true
  if (pid !== undefined && pid === selfPid) return true
  if (processName && IGNORED_AGENT_PROCESSES.has(processName)) return true
  if (hasSessionOwner) return false
  if (port < 1024 || port >= EPHEMERAL_PORT_START) return true
  if (processName && IGNORED_SYSTEM_PROCESSES.has(processName)) return true
  return false
}

export async function scanLinuxListeningPorts(options: {
  procRoot?: string
  selfPort: number
  selfPid?: number
  paneOwners?: ReadonlyMap<number, TmuxPaneOwner>
}): Promise<DetectedPort[]> {
  const procRoot = options.procRoot ?? '/proc'
  const selfPid = options.selfPid ?? process.pid
  const paneOwners = options.paneOwners ?? new Map<number, TmuxPaneOwner>()

  const [tcp4, tcp6] = await Promise.all([
    fs.readFile(path.join(procRoot, 'net', 'tcp'), 'utf8').catch(() => ''),
    fs.readFile(path.join(procRoot, 'net', 'tcp6'), 'utf8').catch(() => ''),
  ])

  const sockets = [
    ...parseProcNetTcp(tcp4, false),
    ...parseProcNetTcp(tcp6, true),
  ]
  if (sockets.length === 0) return []

  const targetInodes = new Set(sockets.map((socket) => socket.inode))
  const { inodeToPid, pidInfo } = await readProcProcessTable(procRoot, targetInodes)

  const byPort = new Map<number, DetectedPort>()
  for (const socket of sockets) {
    const pid = inodeToPid.get(socket.inode)
    const processName = pid !== undefined ? pidInfo.get(pid)?.comm : undefined
    const owner = pid !== undefined ? resolveTmuxOwner(pid, pidInfo, paneOwners) : undefined

    if (
      shouldFilterDetectedPort(
        socket.port,
        options.selfPort,
        pid,
        selfPid,
        processName,
        Boolean(owner)
      )
    ) {
      continue
    }

    const existing = byPort.get(socket.port)
    if (!existing || (!existing.sessionId && owner)) {
      byPort.set(socket.port, {
        port: socket.port,
        bindAddress: socket.bindAddress,
        ...(pid !== undefined ? { pid } : {}),
        ...(processName ? { processName } : {}),
        ...(owner ? { sessionId: owner.sessionId, sessionName: owner.sessionName } : {}),
      })
    }
  }

  return [...byPort.values()].sort((a, b) => a.port - b.port)
}

export async function listLocalTmuxPaneOwners(
  sessions: readonly Session[]
): Promise<Map<number, TmuxPaneOwner>> {
  const localSessions = sessions.filter((session) => !session.remote && session.tmuxWindow)
  if (localSessions.length === 0) return new Map()

  const byWindow = new Map<string, Session>()
  for (const session of localSessions) {
    byWindow.set(session.tmuxWindow, session)
  }

  const result = await spawnCapture(
    ['tmux', 'list-panes', '-a', '-F', '#{session_name}:#{window_index}\t#{pane_pid}'],
    { timeoutMs: 2500 }
  )
  if (result.exitCode !== 0 || result.timedOut) return new Map()

  const owners = new Map<number, TmuxPaneOwner>()
  for (const line of result.stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const [windowTarget, pidRaw] = trimmed.split('\t')
    if (!windowTarget || !pidRaw) continue
    const session = byWindow.get(windowTarget)
    const panePid = Number.parseInt(pidRaw, 10)
    if (!session || !Number.isInteger(panePid) || panePid <= 0) continue
    owners.set(panePid, {
      panePid,
      sessionId: session.id,
      sessionName: session.agentSessionName || session.name,
    })
  }
  return owners
}

export async function scanLocalListeningPorts(options: {
  selfPort: number
  sessions: readonly Session[]
}): Promise<DetectedPort[]> {
  if (process.platform === 'linux') {
    const paneOwners = await listLocalTmuxPaneOwners(options.sessions)
    return scanLinuxListeningPorts({
      selfPort: options.selfPort,
      paneOwners,
    })
  }
  if (process.platform === 'darwin') {
    const result = await spawnCapture(['lsof', '-iTCP', '-sTCP:LISTEN', '-P', '-n', '-F', 'pcn'], {
      timeoutMs: 3000,
    })
    if (result.exitCode !== 0 || result.timedOut) return []
    return parseLsofListening(result.stdout).filter(
      (entry) =>
        !shouldFilterDetectedPort(
          entry.port,
          options.selfPort,
          entry.pid,
          process.pid,
          entry.processName,
          false
        )
    )
  }
  return []
}

/** Merges saved manual rules, auto-forwarded ports, terminal URL hints and live detected ports. */
export function mergePortEntries(
  rules: readonly PortForwardRule[],
  detected: readonly DetectedPort[],
  selfPort: number,
  options?: {
    autoForwardedPorts?: ReadonlySet<number>
    urlHints?: ReadonlyMap<number, TerminalUrlHint>
  }
): PortEntry[] {
  const autoForwardedPorts = options?.autoForwardedPorts
  const urlHints = options?.urlHints

  const detectedByPort = new Map<number, DetectedPort>()
  for (const item of detected) {
    if (item.port !== selfPort) detectedByPort.set(item.port, item)
  }

  const ruleByPort = new Map<number, PortForwardRule>()
  for (const rule of rules) {
    if (rule.port !== selfPort) ruleByPort.set(rule.port, rule)
  }

  const allPorts = new Set<number>([...ruleByPort.keys(), ...detectedByPort.keys()])
  const merged: PortEntry[] = []

  for (const port of allPorts) {
    const rule = ruleByPort.get(port)
    const live = detectedByPort.get(port)
    const hint = urlHints?.get(port)
    const isAuto = !rule && Boolean(live) && Boolean(autoForwardedPorts?.has(port))
    const sessionId = live?.sessionId ?? hint?.sessionId
    const sessionName = live?.sessionName ?? hint?.sessionName
    const rulePath = rule?.path && rule.path !== '/' ? rule.path : undefined
    const hintPath = hint?.nextPath && hint.nextPath !== '/' ? hint.nextPath : undefined
    const detectedPath = rulePath ?? hintPath

    merged.push({
      port,
      label: rule?.label ?? '',
      protocol: rule?.protocol ?? hint?.protocol ?? 'http',
      rewriteHost: rule?.rewriteHost ?? true,
      visibility: rule?.visibility ?? 'private',
      forwarded: Boolean(rule) || isAuto,
      ...(isAuto ? { autoForwarded: true } : {}),
      listening: Boolean(live),
      ...(detectedPath ? { detectedPath } : {}),
      ...(live?.bindAddress ? { bindAddress: live.bindAddress } : {}),
      ...(live?.pid !== undefined ? { pid: live.pid } : {}),
      ...(live?.processName ? { processName: live.processName } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(sessionName ? { sessionName } : {}),
    })
  }

  return merged.sort((a, b) => {
    if (a.forwarded !== b.forwarded) return a.forwarded ? -1 : 1
    if (Boolean(a.autoForwarded) !== Boolean(b.autoForwarded)) return a.autoForwarded ? 1 : -1
    const aOwned = Boolean(a.sessionId)
    const bOwned = Boolean(b.sessionId)
    if (aOwned !== bOwned) return aOwned ? -1 : 1
    if (a.listening !== b.listening) return a.listening ? -1 : 1
    return a.port - b.port
  })
}

export interface PortScannerHubDeps {
  store: Pick<PortForwardStore, 'list'>
  selfPort: number
  intervalMs: number
  getSessions: () => Session[]
  onChange: (entries: PortEntry[]) => void
  scanFn?: (options: { selfPort: number; sessions: readonly Session[] }) => Promise<DetectedPort[]>
  now?: () => number
}

export function createPortScannerHub(deps: PortScannerHubDeps) {
  const scanFn = deps.scanFn ?? scanLocalListeningPorts
  const now = deps.now ?? Date.now
  let detected: DetectedPort[] = []
  let baselineInitialized = false
  const baselinePorts = new Set<number>()
  const autoForwardedPorts = new Set<number>()
  const dismissedAutoPorts = new Set<number>()
  const urlHints = new Map<number, TerminalUrlHint>()
  let latestEntries: PortEntry[] = mergePortEntries(deps.store.list(), detected, deps.selfPort)
  let lastSerialized = JSON.stringify(latestEntries)
  let audience = 0
  let timer: ReturnType<typeof setInterval> | null = null
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let scanning = false

  function reconcileAutoForward(live: readonly DetectedPort[]): void {
    const livePorts = new Set(live.map((item) => item.port))
    const currentTime = now()

    if (!baselineInitialized) {
      baselineInitialized = true
      for (const port of livePorts) {
        if (!urlHints.has(port)) baselinePorts.add(port)
      }
    } else {
      for (const port of baselinePorts) {
        if (!livePorts.has(port)) baselinePorts.delete(port)
      }
    }

    for (const port of autoForwardedPorts) {
      if (!livePorts.has(port)) autoForwardedPorts.delete(port)
    }
    for (const port of dismissedAutoPorts) {
      if (!livePorts.has(port)) dismissedAutoPorts.delete(port)
    }
    for (const [port, hint] of urlHints) {
      if (!livePorts.has(port) && currentTime - hint.seenAt > URL_HINT_TTL_MS) {
        urlHints.delete(port)
      }
    }

    for (const port of livePorts) {
      if (port === deps.selfPort || dismissedAutoPorts.has(port)) continue
      if (!baselinePorts.has(port) || urlHints.has(port)) {
        autoForwardedPorts.add(port)
      }
    }
  }

  function publishIfChanged(): void {
    const next = mergePortEntries(deps.store.list(), detected, deps.selfPort, {
      autoForwardedPorts,
      urlHints,
    })
    const serialized = JSON.stringify(next)
    latestEntries = next
    if (serialized !== lastSerialized) {
      lastSerialized = serialized
      deps.onChange(next)
    }
  }

  async function scanNow(): Promise<PortEntry[]> {
    if (scanning) return latestEntries
    scanning = true
    try {
      detected = await scanFn({
        selfPort: deps.selfPort,
        sessions: deps.getSessions(),
      })
      reconcileAutoForward(detected)
      publishIfChanged()
      return latestEntries
    } catch {
      return latestEntries
    } finally {
      scanning = false
    }
  }

  function scheduleImmediateScan(): void {
    if (debounceTimer) return
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      void scanNow()
    }, TERMINAL_SCAN_DEBOUNCE_MS)
  }

  function recordTerminalOutput(sessionId: string, sessionName: string, chunk: string): void {
    const extracted = extractLocalUrlsFromTerminalOutput(chunk)
    if (extracted.length === 0) return
    const currentTime = now()
    let sawRelevant = false
    for (const item of extracted) {
      if (!isValidPort(item.port) || item.port === deps.selfPort) continue
      if (item.port < 1024 || item.port >= EPHEMERAL_PORT_START) continue
      const existing = urlHints.get(item.port)
      const nextPath =
        item.nextPath !== '/'
          ? item.nextPath
          : (existing?.nextPath ?? '/')
      urlHints.set(item.port, {
        port: item.port,
        protocol: item.protocol,
        nextPath,
        sessionId,
        sessionName,
        seenAt: currentTime,
      })
      dismissedAutoPorts.delete(item.port)
      sawRelevant = true
    }
    if (sawRelevant) {
      publishIfChanged()
      scheduleImmediateScan()
    }
  }

  function dismissAutoForward(port: number): boolean {
    const hadAuto = autoForwardedPorts.delete(port)
    urlHints.delete(port)
    if (hadAuto) {
      dismissedAutoPorts.add(port)
      publishIfChanged()
    }
    return hadAuto
  }

  function startTimer(): void {
    if (timer || deps.intervalMs <= 0) return
    void scanNow()
    timer = setInterval(() => {
      void scanNow()
    }, deps.intervalMs)
  }

  function stopTimer(): void {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
  }

  return {
    entries(): PortEntry[] {
      return latestEntries
    },
    refreshRules(): PortEntry[] {
      publishIfChanged()
      return latestEntries
    },
    recordTerminalOutput,
    dismissAutoForward,
    scanNow,
    setAudience(count: number): void {
      const wasActive = audience > 0
      audience = count
      if (wasActive === count > 0) return
      if (count > 0) startTimer()
      else stopTimer()
    },
    stop(): void {
      stopTimer()
    },
  }
}

export type PortScannerHub = ReturnType<typeof createPortScannerHub>
