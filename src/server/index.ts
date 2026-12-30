import type { Server, ServerWebSocket } from 'bun'
import { isApprovalPromptText, quickReplyKey, type QuickReplyAction } from '../shared/quickReply'
import { createReadStream } from 'node:fs'
import os from 'node:os'
import si from 'systeminformation'
import { createSystemMetricsSampler } from './systemMetrics'
import { channelsOf, closeChannel, isChannelName, openChannel, takeChannels } from './terminalChannels'
import { createHostMetricsHub } from './hostMetrics/hub'
import { createMonitorHostStore } from './hostMetrics/hostStore'
import { createRemoteHostStream } from './hostMetrics/remoteStream'
import { createLocalExtras } from './hostMetrics/localExtras'
import { createSshProbe, registerMonitorHostRoutes } from './hostMetrics/routes'
import { buildPreviewFrameSrc } from './portForward/config'
import { createPortForwardStore } from './portForward/store'
import { createPortScannerHub } from './portForward/scanner'
import {
  createPortForwardProxy,
  isPortProxySocketData,
  type PortProxySocketData,
} from './portForward/proxy'
import { registerPortForwardRoutes } from './portForward/routes'
import path from 'node:path'
import fs from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { Hono, type Context } from 'hono'
import { serveStatic } from 'hono/bun'
import { config, isValidHostname } from './config'
import { AuthManager } from './auth'
import { ensureTmux } from './prerequisites'
import { SessionManager, runTmuxAsync } from './SessionManager'
import { SessionRegistry } from './SessionRegistry'
import {
  initDatabase,
  type AgentSessionRecord,
  type ClaimCurrentWindowPatch,
  type SettingsClientType,
} from './db'
import { LogPoller } from './logPoller'
import { resolveAgentSessionDisplayName, toAgentSession } from './agentSessions'
import { getLogSearchDirs } from './logDiscovery'
import {
  DEFAULT_SCROLLBACK_LINES,
  matchWindowsToLogsByExactRg,
  verifyWindowLogAssociationDetailed,
  verifyWindowLogAssociationDetailedAsync,
  type WindowLogVerificationResult,
} from './logMatcher'
import {
  createTerminalProxy,
  resolveTerminalMode,
  TerminalProxyError,
} from './terminal'
import type { ITerminalProxy } from './terminal'
import { resolveProjectPath } from './paths'
import {
  HISTORY_MAX_AGE_MIN_HOURS,
  HISTORY_MAX_AGE_MAX_HOURS,
  type ClientMessage,
  type ServerMessage,
  type TerminalErrorCode,
  type DirectoryListing,
  type DirectoryErrorResponse,
  type AgentSession,
  type AgentType,
  type HostStatus,
  type SessionKillSource,
  type WakeError,
  type Session,
  type SystemMetrics,
  type ClientEnvelope,
} from '../shared/types'
import { logger, logLevel } from './logger'
import {
  SessionRefreshWorkerClient,
  SessionRefreshWorkerTimeoutError,
} from './sessionRefreshWorkerClient'
import {
  setForceWorkingUntil,
  applyForceWorkingOverrides,
  hasForceWorking,
} from './forceWorkingStatus'
import { VIEW_INPUT_HOLD_MS } from './statusInference'
import { getRecentViewInput, isMouseInput, noteViewInput } from './viewInput'
import { TmuxTimeoutError } from './tmuxTimeout'
import {
  MAX_FIELD_LENGTH,
  isValidSessionId,
  isValidSessionName,
  isValidTmuxTarget,
  normalizeSessionName,
  SESSION_NAME_ERROR,
} from './validators'
import { RemoteSessionPoller, splitSshOptions, buildRemoteSessionId } from './remoteSessions'
import {
  keepShellAfterSessionCommand,
  normalizePaneStartCommand,
  normalizeSessionCreateCommand,
} from './agentDetection'
import { generateSessionName } from './nameGenerator'
import { shellQuote } from './shellQuote'
import { spawnCapture } from './spawnCapture'
import { SshTerminalProxy } from './terminal/SshTerminalProxy'
import { normalizeCapturedHistory } from './terminal/tmuxText'
import {
  buildTmuxFormat,
  splitTmuxFields,
  splitTmuxLines,
  withTmuxUtf8Flag,
} from './tmuxFormat'
import {
  buildSystemUserSshTarget,
  getSessionSystemUser,
  sessionBelongsToSystemUser,
} from './systemUsers'
import {
  buildRemoteDirectoryListScript,
  isPathWithinHome,
  parseResolvedSystemUserPath,
  REMOTE_SYSTEM_USER_PATH_RESOLVE_SCRIPT,
} from './systemUserPaths'
import {
  createLocalDirectory,
  directoryErrorStatus,
  REMOTE_DIRECTORY_CREATE_SCRIPT,
  type DirectoryCreateResult,
} from './directoryCreate'
import { registerFileManagerRoutes } from './fileManager'
import { setResponseHeaders } from './fileResponse'
import { AgySessionTitleStore } from './agySessionTitles'
import {
  reconcileLiveAgySession,
  stripAgyResumeFlags,
  verifyAgyWindowAssociation,
} from './agySessionPersistence'
import { getSubscriptionQuotas } from './subscriptionQuota'
import { createOssStagingStore } from './uploadStaging'
import { registerSlotRoutes } from './slotRoutes'
import { AcpChatService } from './acp/service'
import { AcpChatStore } from './acp/store'
import { createAcpRoutes } from './acp/routes'
import { createAcpProxyRoutes, subscribeAcpDaemonNotifications } from './acp/proxy'
import { createSpeechStream, isSpeechSocketData, registerSpeechRoutes, type SpeechSocketData } from './speechTranscribe'
import {
  createWorkspaceSlotStore,
  SLOT_WINDOW_OPTION,
  slotWindowOptionArgs,
} from './workspaceSlots'
import { selectSessionsKilledByTmuxRestart } from './tmuxRestartRecovery'
import { DEFAULT_SLOT_ID, getSessionSlotId, isValidSlotId, resolveSlotId } from '../shared/slots'
import { WindowsNotificationService } from './windowsNotification'
import { CompletionEventBroker } from './completionEventBroker'
import { TurnCompletionTracker } from './turnCompletionTracker'
import { TurnLogStatus } from './turnLogStatus'
import { AgentRuntimeState } from './agentRuntimeState'
import { parseScrollback, scrollbackCommands } from './terminal/scrollback'
import { extractSessionModel } from './sessionModel'
import { startSeatIdentityService } from './seatIdentityService'

function checkPortAvailable(port: number): void {
  let result: ReturnType<typeof Bun.spawnSync>
  try {
    // Use -sTCP:LISTEN to only match processes actually listening on the port,
    // not stale/closed connections from other processes (e.g. Playwright/Chrome)
    result = Bun.spawnSync(['lsof', '-i', `:${port}`, '-sTCP:LISTEN', '-t'], {
      stdout: 'pipe',
      stderr: 'pipe',
    })
  } catch {
    return
  }
  const pids = result.stdout?.toString().trim() ?? ''
  if (pids) {
    const pidList = pids.split('\n').filter(Boolean)
    const pid = pidList[0]
    // Get process name
    let processName = 'unknown'
    try {
      const nameResult = Bun.spawnSync(['ps', '-p', pid, '-o', 'comm='], {
        stdout: 'pipe',
        stderr: 'pipe',
      })
      processName = nameResult.stdout?.toString().trim() || 'unknown'
    } catch {
    }
    logger.error('port_in_use', { port, pid, processName })
    process.exit(1)
  }
}

interface LogLineWindow {
  totalLines: number | null
  startLine: number
  endLine: number
  hasMoreBefore: boolean
  lines: string[]
  lineKeys?: string[]
  startByte?: number
  endByte?: number
}

// Hibernated session logs are static (the session is no longer writing to them),
// so the parsed line array is cached and re-sliced for pagination instead of
// re-scanning the whole file on every "Load earlier" request. Entries are keyed
// by size+mtime so a rewritten log self-invalidates, and the cache is byte-bounded
// so it can't grow without limit.
interface CachedLogLines {
  size: number
  mtimeMs: number
  lines: string[]
}
const LOG_LINE_CACHE = new Map<string, CachedLogLines>()
// Logs larger than this are streamed with a bounded window instead of cached, so
// a pathologically large file never lands in memory whole.
const MAX_CACHEABLE_LOG_BYTES = 4 * 1024 * 1024
// Total budget across all cached logs; oldest entries are evicted past this.
const MAX_LOG_CACHE_BYTES = 16 * 1024 * 1024
let logLineCacheBytes = 0

function enforceLogCacheBudget(): void {
  // Map preserves insertion order, so the first key is the least-recently-used.
  while (logLineCacheBytes > MAX_LOG_CACHE_BYTES) {
    const oldestKey = LOG_LINE_CACHE.keys().next().value
    if (oldestKey === undefined) break
    const evicted = LOG_LINE_CACHE.get(oldestKey)
    LOG_LINE_CACHE.delete(oldestKey)
    if (evicted) logLineCacheBytes -= evicted.size
  }
}

function selectLineWindow(
  lines: string[],
  limit: number,
  beforeLine: number
): LogLineWindow {
  const totalLines = lines.length
  const requestedEndLine = Number.isFinite(beforeLine)
    ? Math.max(0, Math.trunc(beforeLine))
    : totalLines
  const endLine = Math.min(totalLines, requestedEndLine)
  const startLine = Math.max(0, endLine - limit)
  return {
    totalLines,
    startLine,
    endLine,
    hasMoreBefore: startLine > 0,
    lines: lines.slice(startLine, endLine),
  }
}

async function readAllLogLines(logPath: string): Promise<string[]> {
  const lines: string[] = []
  const fileStream = createReadStream(logPath, { encoding: 'utf8' })
  const reader = createInterface({ input: fileStream, crlfDelay: Infinity })
  try {
    for await (const line of reader) {
      lines.push(line)
    }
  } finally {
    // close() ends the readline interface; destroy() releases the fd even when
    // iteration aborts early (e.g. EIO mid-read), which close() alone won't do.
    reader.close()
    fileStream.destroy()
  }
  return lines
}

// Streaming fallback for compatibility with older beforeLine requests. This still
// scans the whole file, so byte cursors are used for large-log pagination below.
async function streamLogLineWindow(
  logPath: string,
  limit: number,
  beforeLine: number
): Promise<LogLineWindow> {
  const requestedEndLine = Number.isFinite(beforeLine)
    ? Math.max(0, Math.trunc(beforeLine))
    : Number.POSITIVE_INFINITY
  const selectedLines: string[] = []
  let totalLines = 0

  const fileStream = createReadStream(logPath, { encoding: 'utf8' })
  const reader = createInterface({ input: fileStream, crlfDelay: Infinity })

  try {
    for await (const line of reader) {
      if (totalLines < requestedEndLine) {
        selectedLines.push(line)
        if (selectedLines.length > limit) {
          selectedLines.shift()
        }
      }
      totalLines += 1
    }
  } finally {
    reader.close()
    fileStream.destroy()
  }

  const endLine = Math.min(totalLines, requestedEndLine)
  const startLine = Math.max(0, endLine - selectedLines.length)
  return {
    totalLines,
    startLine,
    endLine,
    hasMoreBefore: startLine > 0,
    lines: selectedLines,
  }
}

// Large transcripts should open at the end without counting every preceding
// line. Read backwards in chunks until we have the requested complete lines, then
// return byte cursors so the client can page earlier without a linear scan.
async function readLogLineWindowFromEnd(
  logPath: string,
  stats: { size: number },
  limit: number,
  beforeByte: number
): Promise<LogLineWindow> {
  const endByte = Math.max(0, Math.min(stats.size, Math.trunc(beforeByte)))
  if (endByte === 0) {
    return {
      totalLines: null,
      startLine: 0,
      endLine: 0,
      hasMoreBefore: false,
      lines: [],
      startByte: 0,
      endByte: 0,
    }
  }

  const handle = await fs.open(logPath, 'r')
  const chunkSize = 64 * 1024
  const chunks: Buffer[] = []
  let cursor = endByte
  let newlineCount = 0
  let sawNonEmptyContent = false

  try {
    while (cursor > 0 && newlineCount <= limit) {
      const readSize = Math.min(chunkSize, cursor)
      const start = cursor - readSize
      const buffer = Buffer.allocUnsafe(readSize)
      const { bytesRead } = await handle.read(buffer, 0, readSize, start)
      if (bytesRead <= 0) break
      const chunk = buffer.subarray(0, bytesRead)
      chunks.unshift(chunk)
      for (const byte of chunk) {
        if (byte === 0x0a) newlineCount += 1
        if (byte > 0x20) sawNonEmptyContent = true
      }
      cursor = start
    }
  } finally {
    await handle.close()
  }

  const buffer = Buffer.concat(chunks)
  let contentEnd = buffer.length
  if (contentEnd > 0 && buffer[contentEnd - 1] === 0x0a) {
    contentEnd -= 1
  }

  const lineStarts = [0]
  for (let index = 0; index < contentEnd; index += 1) {
    if (buffer[index] === 0x0a) {
      lineStarts.push(index + 1)
    }
  }

  const selectedStarts = lineStarts.slice(-limit)
  const selectedLines = selectedStarts.map((startOffset, index) => {
    const nextStart = selectedStarts[index + 1]
    let endOffset = nextStart === undefined ? contentEnd : nextStart - 1
    if (endOffset > startOffset && buffer[endOffset - 1] === 0x0d) {
      endOffset -= 1
    }
    return buffer.subarray(startOffset, endOffset).toString('utf8')
  })

  if (contentEnd === 0 && !sawNonEmptyContent) {
    return {
      totalLines: null,
      startLine: 0,
      endLine: 0,
      hasMoreBefore: cursor > 0,
      lines: [],
      startByte: endByte,
      endByte,
    }
  }

  const selectedStartByte = selectedStarts[0] ?? contentEnd
  const startByte = Math.max(0, cursor + selectedStartByte)
  const lineKeys = selectedStarts.map((startOffset) => `b:${cursor + startOffset}`)

  return {
    totalLines: null,
    startLine: 0,
    endLine: selectedLines.length,
    hasMoreBefore: startByte > 0,
    lines: selectedLines,
    lineKeys,
    startByte,
    endByte,
  }
}

async function readLogLineWindow(
  logPath: string,
  stats: { size: number; mtimeMs: number },
  limit: number,
  beforeLine: number,
  beforeByte?: number
): Promise<LogLineWindow> {
  // Don't cache oversized logs; stream a bounded window so memory stays in check.
  if (stats.size > MAX_CACHEABLE_LOG_BYTES) {
    if (beforeByte !== undefined && Number.isFinite(beforeByte)) {
      return readLogLineWindowFromEnd(logPath, stats, limit, beforeByte)
    }
    if (!Number.isFinite(beforeLine)) {
      return readLogLineWindowFromEnd(logPath, stats, limit, stats.size)
    }
    return streamLogLineWindow(logPath, limit, beforeLine)
  }

  const cached = LOG_LINE_CACHE.get(logPath)
  if (cached && cached.size === stats.size && cached.mtimeMs === stats.mtimeMs) {
    // Refresh recency: re-inserting moves the key to the end of the Map.
    LOG_LINE_CACHE.delete(logPath)
    LOG_LINE_CACHE.set(logPath, cached)
    return selectLineWindow(cached.lines, limit, beforeLine)
  }

  const lines = await readAllLogLines(logPath)
  // Reconcile byte accounting against the CURRENT entry (re-read after the await,
  // not the pre-await `cached`) so two concurrent misses for the same path can't
  // double-count and skew the cache budget.
  const prior = LOG_LINE_CACHE.get(logPath)
  if (prior) {
    LOG_LINE_CACHE.delete(logPath)
    logLineCacheBytes -= prior.size
  }
  LOG_LINE_CACHE.set(logPath, { size: stats.size, mtimeMs: stats.mtimeMs, lines })
  logLineCacheBytes += stats.size
  enforceLogCacheBudget()
  return selectLineWindow(lines, limit, beforeLine)
}

function getTailscaleIp(): string | null {
  // Try common Tailscale CLI paths (standalone CLI, then Mac App Store bundle)
  const tailscalePaths = [
    'tailscale',
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  ]

  for (const tsPath of tailscalePaths) {
    try {
      const result = Bun.spawnSync([tsPath, 'ip', '-4'], {
        stdout: 'pipe',
        stderr: 'pipe',
      })
      if (result.exitCode === 0) {
        const ip = result.stdout.toString().trim()
        if (ip) return ip
      }
    } catch {
      // Try next path
    }
  }
  return null
}

function pruneOrphanedWsSessions(): void {
  if (!config.pruneWsSessions) {
    return
  }

  const prefix = `${config.tmuxSession}-ws-`
  if (!prefix) {
    return
  }

  let result: ReturnType<typeof Bun.spawnSync>
  try {
    result = Bun.spawnSync(
      ['tmux', ...withTmuxUtf8Flag([
        'list-sessions',
        '-F',
        buildTmuxFormat(['#{session_name}', '#{session_attached}']),
      ])],
      {
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: config.tmuxTimeoutMs,
      }
    )
    if (result.signalCode === 'SIGTERM' || result.exitCode === null) {
      logger.warn('ws_session_prune_skipped', {
        reason: 'tmux_timeout',
        timeoutMs: config.tmuxTimeoutMs,
      })
      return
    }
  } catch {
    return
  }

  if (result.exitCode !== 0) {
    return
  }

  const output = result.stdout?.toString() ?? ''
  if (!output) {
    return
  }
  const lines = splitTmuxLines(output)
  let pruned = 0

  for (const line of lines) {
    const parts = splitTmuxFields(line, 2)
    if (!parts) continue
    const [name, attachedRaw] = parts
    if (!name || !name.startsWith(prefix)) continue
    const attached = Number.parseInt(attachedRaw ?? '', 10)
    if (Number.isNaN(attached) || attached > 0) continue
    try {
      const killResult = Bun.spawnSync(['tmux', 'kill-session', '-t', `=${name}`], {
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: config.tmuxTimeoutMs,
      })
      if (killResult.signalCode === 'SIGTERM' || killResult.exitCode === null) {
        continue
      }
      if (killResult.exitCode === 0) {
        pruned += 1
      }
    } catch {
      // Ignore kill errors
    }
  }

  if (pruned > 0) {
    logger.info('ws_sessions_pruned', { count: pruned })
  }
}

const MAX_DIRECTORY_ENTRIES = 200

function createConnectionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }

  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

const db = initDatabase()
const auth = new AuthManager({
  username: config.authUsername,
  passwordHash: config.authPasswordHash,
  sessionTtlMs: config.authSessionTtlMs,
  secureCookie: config.authSecureCookie,
  allowedHosts: config.authAllowedHosts,
  allowedOrigins: config.authAllowedOrigins,
  bindHostname: config.hostname,
  sessionStore: db.authSessions,
})
auth.assertSafeDeployment(config.hostname)

checkPortAvailable(config.port)
ensureTmux()
const resolvedTerminalMode = resolveTerminalMode()
logger.info('terminal_mode_resolved', {
  configured: config.terminalMode,
  resolved: resolvedTerminalMode,
})

const portProxyDomains = Array.isArray(config.portProxyDomains) ? config.portProxyDomains : []
const portScanIntervalMs =
  typeof config.portScanIntervalMs === 'number' ? config.portScanIntervalMs : 3000

const previewFrameSrcTargets = [
  "'self'",
  'http://localhost:*',
  'https://localhost:*',
  'http://127.0.0.1:*',
  'https://127.0.0.1:*',
  ...buildPreviewFrameSrc(portProxyDomains),
].join(' ')

const app = new Hono()
const requestClientKeys = new WeakMap<Request, string>()

app.use('*', async (c, next) => {
  await next()
  // A PDF or HTML render preview is shown in an iframe of this page, which a
  // frame ban or strict script/media CSP would block. Both may be framed by
  // this origin only; every other response keeps the strict policy.
  const pathname = new URL(c.req.url).pathname
  const framedPdf = pathname === '/api/files/preview' &&
    c.res.headers.get('content-type')?.startsWith('application/pdf')
  const framedHtmlRender = pathname.startsWith('/api/files/render/')
  const framedOfficeViewer = pathname.startsWith('/office-viewer/')
  setResponseHeaders(c, {
    'Content-Security-Policy': framedHtmlRender
      ? "frame-ancestors 'self'"
      : framedOfficeViewer
        ? "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline' blob:; font-src 'self' data: blob:; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' data: blob:; worker-src 'self' blob:; frame-ancestors 'self'; base-uri 'self'"
        : framedPdf
          ? "frame-ancestors 'self'; base-uri 'none'; form-action 'none'"
          : `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' http: https: ws: wss:; frame-src ${previewFrameSrcTargets}; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self' http: https:`,
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': framedPdf || framedHtmlRender || framedOfficeViewer ? 'SAMEORIGIN' : 'DENY',
    ...(config.tlsCert && config.tlsKey ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
  })
})

app.use('/api/*', async (c, next) => {
  const pathname = new URL(c.req.url).pathname
  const isPublic = pathname === '/api/health' ||
    pathname === '/api/backend-addresses' ||
    pathname === '/api/auth/status' ||
    pathname === '/api/auth/login' ||
    pathname === '/api/auth/logout'

  if (auth.required && !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    const isBackendRedirectLogin = pathname === '/api/auth/login' &&
      c.req.header('content-type')?.toLowerCase().startsWith('application/x-www-form-urlencoded')
    const requestOrigin = c.req.header('origin')
    const isConfiguredBackendOrigin = Boolean(
      isBackendRedirectLogin &&
      requestOrigin &&
      config.backendServerUrls.some((address) => {
        try {
          return new URL(address).origin === new URL(requestOrigin).origin
        } catch {
          return false
        }
      })
    )
    if (!auth.isOriginAllowed(c.req.raw) && !isConfiguredBackendOrigin) {
      return c.json({ error: 'Request origin is not allowed.' }, 403)
    }
  }

  if (!isPublic && !auth.authenticate(c.req.raw).authenticated) {
    c.header('Cache-Control', 'no-store')
    return c.json({ error: 'Authentication required.' }, 401)
  }
  await next()
  if (auth.required) setResponseHeaders(c, { 'Cache-Control': 'no-store' })
})
const slotStore = createWorkspaceSlotStore(db.db)
const seatIdentity = startSeatIdentityService({
  enabled: config.seatIdentity,
  db: db.db,
  slotStore,
  systemUser: config.localSystemUser,
  managedSession: config.tmuxSession,
  runTmux: (args) => runTmuxAsync(['-u', ...args]),
  logger,
})
const windowsNotifications = new WindowsNotificationService()

// Read mouse mode setting from DB (default: true)
const TMUX_MOUSE_MODE_KEY = 'tmux_mouse_mode'
const storedMouseMode = db.getAppSetting(TMUX_MOUSE_MODE_KEY)
const initialMouseMode = storedMouseMode === null ? true : storedMouseMode === 'true'

// Read history max age hours setting from DB (default: 24). Keep the DB key
// stable so existing settings survive the rename from Inactive to History.
const HISTORY_MAX_AGE_HOURS_KEY = 'inactive_max_age_hours'
const storedHistoryMaxAgeHours = db.getAppSetting(HISTORY_MAX_AGE_HOURS_KEY)
let runtimeHistoryMaxAgeHours = storedHistoryMaxAgeHours !== null
  ? Number(storedHistoryMaxAgeHours)
  : config.historySessionMaxAgeHours
if (!Number.isFinite(runtimeHistoryMaxAgeHours) || runtimeHistoryMaxAgeHours < 1) {
  runtimeHistoryMaxAgeHours = 24
}

// Read prefer-window-name setting from DB. The env var
// (AGENTBOARD_PREFER_WINDOW_NAME, already folded into config) is only the
// initial default; once set from the UI the stored value wins.
const PREFER_WINDOW_NAME_KEY = 'prefer_window_name'
const storedPreferWindowName = db.getAppSetting(PREFER_WINDOW_NAME_KEY)
if (storedPreferWindowName !== null) {
  config.preferWindowName = storedPreferWindowName === 'true'
}

// Read the global terminal color setting from DB. Enabled by default so an
// ambient NO_COLOR on the Agentboard process does not flatten every managed
// terminal. Once saved from the UI, the persisted value wins.
const TERMINAL_COLORS_ENABLED_KEY = 'terminal_colors_enabled'
const storedTerminalColorsEnabled = db.getAppSetting(TERMINAL_COLORS_ENABLED_KEY)
if (storedTerminalColorsEnabled !== null) {
  config.terminalColorsEnabled = storedTerminalColorsEnabled === 'true'
}

const sessionManager = new SessionManager(undefined, {
  displayNameExists: (name, excludeSessionId) => db.displayNameExists(name, excludeSessionId),
  mouseMode: initialMouseMode,
  terminalColorsEnabled: config.terminalColorsEnabled,
})
// Ensure the base tmux session exists so listing/orphan logic has a real
// session to read from. SessionManager creates it with a placeholder window
// (filtered out of listings) when missing.
let tmuxServerRestartedAtStartup = false
try {
  const ensureResult = sessionManager.ensureSession()
  tmuxServerRestartedAtStartup = ensureResult.createdBaseSession
  // One-time: if an older agentboard booted the tmux daemon with leaked
  // launch env (NODE_ENV=production etc.), scrub it so new windows are clean.
  // Startup only — never per refresh tick (each unset is a tmux spawn).
  const scrubbedEnvVars = sessionManager.scrubLeakedGlobalEnvironment()
  if (scrubbedEnvVars.length > 0) {
    logger.info('tmux_global_env_scrubbed', { vars: scrubbedEnvVars })
  }
  if (ensureResult.canPruneWsSessions) {
    pruneOrphanedWsSessions()
  } else {
    logger.warn('ws_session_prune_skipped', {
      reason: 'session_group_lookup_unavailable',
    })
  }
} catch (error) {
  logger.warn('startup_ensure_session_failed', {
    message: error instanceof Error ? error.message : String(error),
  })
}

function ensureBaseSessionForRefresh(context: string): boolean {
  try {
    sessionManager.ensureSession()
    return true
  } catch (error) {
    logger.warn('base_session_ensure_failed', {
      context,
      error: error instanceof Error ? error.message : String(error),
    })
    return false
  }
}

// Refresh-tick path: an async probe instead of synchronous tmux spawns, so the
// event loop keeps forwarding terminal input while tmux is slow under load.
async function ensureBaseSessionForRefreshAsync(context: string): Promise<boolean> {
  try {
    await sessionManager.ensureSessionAsync()
    return true
  } catch (error) {
    logger.warn('base_session_ensure_failed', {
      context,
      error: error instanceof Error ? error.message : String(error),
    })
    return false
  }
}
const registry = new SessionRegistry()
const turnCompletions = new TurnCompletionTracker()
const TURN_LOG_POLL_MS = 2000
const AGENT_RUNTIME_POLL_MS = 3000

/** Local agent log whose turn markers drive completion notifications. */
function turnLogPath(session: Session): string | null {
  if (session.remote || !session.logFilePath) return null
  return session.agentType === 'claude' || session.agentType === 'codex'
    ? session.logFilePath
    : null
}

const turnStatus = new TurnLogStatus({
  logPath: turnLogPath,
  turn: (logPath) => turnCompletions.turn(logPath),
  awaitingUser: (session) => agentRuntime.awaitingUser(session),
})

/** Overlays log-based and Enter-forced status on freshly inferred sessions. */
function applyStatusOverrides(sessions: Session[]): Session[] {
  return applyForceWorkingOverrides(turnStatus.apply(sessions.map(withAgentRuntimeState)))
}

const agentRuntime = new AgentRuntimeState({
  claudeConfigDir: config.claudeConfigDir,
  codexHomeDir: config.codexHomeDir,
})

/** Prefers what the agent itself reports over the footer parsed from its pane. */
function withAgentRuntimeState(session: Session): Session {
  const backgroundWork = agentRuntime.backgroundWork(session)
  if (backgroundWork === undefined) return session
  return {
    ...session,
    backgroundWork,
    backgroundOnly: backgroundWork && session.status === 'waiting',
    status: backgroundWork && session.status === 'waiting' ? 'working' : session.status,
  }
}

async function refreshAgentRuntime(): Promise<void> {
  await agentRuntime.refresh(registry.getAll())
  for (const session of registry.getAll()) {
    const backgroundWork = agentRuntime.backgroundWork(session)
    if (backgroundWork !== undefined && backgroundWork !== Boolean(session.backgroundWork)) {
      registry.updateSession(session.id, { backgroundWork })
    }
  }
}

const completionEvents = new CompletionEventBroker({
  logProgress: (session) => {
    const logPath = turnLogPath(session)
    if (!logPath) return null
    // Priming an unseen log only records its end; it never consumes markers.
    if (turnCompletions.offset(logPath) === null) turnCompletions.poll(logPath)
    const offset = turnCompletions.offset(logPath)
    return offset === null ? null : `${logPath}:${offset}`
  },
})

function pollTurnLogs(): void {
  const liveLogs = new Set<string>()
  for (const session of registry.getAll()) {
    const logPath = turnLogPath(session)
    if (!logPath) continue
    liveLogs.add(logPath)
    // The reply is ready when the turn ends, even with background work still
    // running; if that work later wakes the agent, the new turn reports again.
    if (turnCompletions.poll(logPath) > 0) {
      completionEvents.recordCompletion(
        session,
        getSessionSystemUser(session, config.localSystemUser)
      )
    }
    // Push turn starts and ends now instead of on the next pane refresh
    const status = turnStatus.resolve(session)
    const backgroundOnly = turnStatus.backgroundOnly(session)
    if (status !== session.status && !(status !== 'working' && hasForceWorking(session.id))) {
      registry.updateSession(session.id, { status, backgroundOnly })
    } else if (backgroundOnly !== Boolean(session.backgroundOnly)) {
      registry.updateSession(session.id, { backgroundOnly })
    }
  }
  turnCompletions.retain(liveLogs)
}

interface WSData {
  terminal: ITerminalProxy | null
  currentSessionId: string | null
  currentTmuxTarget: string | null
  connectionId: string
  remoteAddress: string | null
  userAgent: string | null
  terminalHost: string | null
  terminalAttachSeq: number
  /**
   * The attach in flight (by its terminalAttachSeq) and the latest size asked
   * for it. Resizes for that session arrive before currentSessionId is set;
   * they are kept here so the attach applies them instead of its own size.
   */
  pendingAttach: PendingAttach | null
  lastAttachKey: string | null
  lastAttachTs: number
  // Server-side keystroke-to-echo timing (input written to the pane until its
  // next output), to split browser-reported echo latency into hops.
  echoPendingAt: number | null
  echoSamples: number[]
  echoLastReportAt: number
  authSessionId: string | null
  systemUser: string
  /** Workspace slot this socket works in; it only sees that slot's sessions. */
  slot: string
}

interface PendingAttach {
  seq: number
  sessionId: string
  size: { cols: number; rows: number } | null
}

const sockets = new Set<ServerWebSocket<WSData>>()

type SocketIdentity = Pick<WSData, 'remoteAddress' | 'userAgent' | 'authSessionId' | 'systemUser' | 'slot'>

/** Fresh terminal state for a browser connection or one of its pane channels. */
function createSocketData(identity: SocketIdentity): WSData {
  return {
    ...identity,
    terminal: null,
    currentSessionId: null,
    currentTmuxTarget: null,
    // Also names the connection's grouped tmux session, so a channel gets its own.
    connectionId: createConnectionId(),
    terminalHost: null,
    terminalAttachSeq: 0,
    pendingAttach: null,
    lastAttachKey: null,
    lastAttachTs: 0,
    echoPendingAt: null,
    echoSamples: [],
    echoLastReportAt: performance.now(),
  }
}

/** The pane channel a message is for, opened on first use; the socket itself without one. */
function terminalTarget(
  ws: ServerWebSocket<WSData>,
  channel: unknown
): ServerWebSocket<WSData> | null {
  if (channel === undefined) return ws
  if (!isChannelName(channel)) return null
  const { remoteAddress, userAgent, authSessionId, systemUser, slot } = ws.data
  return openChannel(ws, channel, () =>
    createSocketData({ remoteAddress, userAgent, authSessionId, systemUser, slot })
  )
}
const SYSTEM_METRICS_POLL_MS = 2_000
const systemMetricsSampler = createSystemMetricsSampler({
  currentLoad: () => si.currentLoad(),
  mem: () => si.mem(),
  fsSize: () => si.fsSize(),
  loadavg: () => os.loadavg(),
  cores: () => os.cpus().length,
})
let latestSystemMetrics: SystemMetrics | null = null
const localMetricsExtras = createLocalExtras()

/** Sampling costs a process spawn now and then, so it only runs for an audience. */
async function publishSystemMetrics() {
  if (sockets.size === 0) return
  const [base, extras] = await Promise.all([systemMetricsSampler.sample(), localMetricsExtras.sample()])
  latestSystemMetrics = { ...base, ...extras }
  broadcast({ type: 'system-metrics', metrics: latestSystemMetrics })
}
// Owner scope (system user + slot) of every broadcast session, so removals
// reach only the sockets that could see the session.
const sessionOwnerById = new Map<string, string>()
const localHostLabel = config.hostLabel

function stampLocalSession(session: Session): Session {
  return {
    ...session,
    host: localHostLabel,
    remote: false,
    systemUser: config.localSystemUser,
  }
}

function stampLocalSessions(sessions: Session[]): Session[] {
  return sessions.map(stampLocalSession)
}

function getSystemUserSshTarget(username: string): string {
  return buildSystemUserSshTarget(username, config.systemUserSshHost)
}

function isSystemUserRoutedSession(session: Session): boolean {
  const username = getSessionSystemUser(session, config.localSystemUser)
  return username !== config.localSystemUser && config.systemUsers.includes(username)
}

function getSessionSshTarget(session: Session): string | null {
  if (isSystemUserRoutedSession(session)) {
    return getSystemUserSshTarget(getSessionSystemUser(session, config.localSystemUser))
  }
  return session.remote && session.host ? session.host : null
}

function canAttachSession(session: Session): boolean {
  return !session.remote || isSystemUserRoutedSession(session) || config.remoteAllowAttach
}

function canControlSession(session: Session): boolean {
  return !session.remote || isSystemUserRoutedSession(session) || config.remoteAllowControl
}

function canSocketAccessSession(ws: ServerWebSocket<WSData>, session: Session): boolean {
  return (
    sessionBelongsToSystemUser(session, ws.data.systemUser, config.localSystemUser) &&
    getSessionSlotId(session) === ws.data.slot
  )
}

function sessionsForSystemUser(username: string, slot?: string): Session[] {
  return registry.getAll().filter((session) =>
    sessionBelongsToSystemUser(session, username, config.localSystemUser) &&
    (slot === undefined || getSessionSlotId(session) === slot)
  )
}

function sessionScopeKey(systemUser: string, slot: string): string {
  return `${systemUser}\u0000${slot}`
}

function sessionOwnerScope(session: Session): string {
  return sessionScopeKey(
    getSessionSystemUser(session, config.localSystemUser),
    getSessionSlotId(session)
  )
}

/** Slot of an agent log: its live window's tag wins over the stored value. */
function agentSessionSlot(record: AgentSessionRecord): string {
  const live = record.currentWindow ? registry.get(record.currentWindow) : undefined
  return live ? getSessionSlotId(live) : resolveSlotId(record.slot)
}

function toSlottedAgentSession(record: AgentSessionRecord): AgentSession {
  const slot = agentSessionSlot(record)
  return { ...toAgentSession(record), slot: slot === DEFAULT_SLOT_ID ? undefined : slot }
}

function socketSeesAgentSession(ws: ServerWebSocket<WSData>, session: AgentSession): boolean {
  return (
    ws.data.systemUser === config.localSystemUser &&
    getSessionSlotId(session) === ws.data.slot
  )
}

function resolveAllowedSystemUser(requested: string | undefined): string | null {
  const username = requested?.trim() || config.systemUsers[0] || config.localSystemUser
  return username !== 'root' && config.systemUsers.includes(username)
    ? username
    : null
}

// Remote session create is optimistic (we broadcast `session-created` immediately),
// but the remote poller snapshot can lag behind. Protect newly-created remote ids
// so refresh cycles don't drop them until the poller catches up.
const PROTECTED_REMOTE_SESSION_TTL_MS = 30_000
const protectedRemoteSessionIds = new Map<string, number>()

// Remote control operations (kill/rename) are also optimistic, but refresh cycles rebuild
// remote sessions from the poller snapshot. Track short-lived overrides so stale snapshots
// don't resurrect killed sessions or revert renames.
const REMOTE_SESSION_MUTATION_TTL_MS = 30_000
const remoteSessionTombstones = new Map<string, number>()
const remoteSessionNameOverrides = new Map<string, { name: string; setAt: number }>()
const remoteSessionSlotOverrides = new Map<string, { slot: string; setAt: number }>()

const wakeInFlight = new Set<string>()

const systemUserSshTargets = new Map(
  config.systemUsers
    .filter((username) => username !== config.localSystemUser)
    .map((username) => [username, getSystemUserSshTarget(username)] as const)
)
const systemUserBySshTarget = new Map(
  Array.from(systemUserSshTargets, ([username, target]) => [target, username] as const)
)

function stampConfiguredRemoteSession(session: Session): Session {
  return {
    ...session,
    systemUser: config.localSystemUser,
  }
}

function stampRoutedSystemUserSession(session: Session): Session | null {
  const username = session.host ? systemUserBySshTarget.get(session.host) : undefined
  if (!username) return null
  return {
    ...session,
    host: localHostLabel,
    remote: true,
    systemUser: username,
  }
}

function mergeRemoteSessions(sessions: Session[]): Session[] {
  const remoteSessions = (remotePoller?.getSessions() ?? []).map(stampConfiguredRemoteSession)
  const routedSystemUserSessions = (systemUserPoller?.getSessions() ?? [])
    .map(stampRoutedSystemUserSession)
    .filter((session): session is Session => session !== null)
  const allRemoteSessions = [...remoteSessions, ...routedSystemUserSessions]
  const needsMerge =
    protectedRemoteSessionIds.size > 0 ||
    remoteSessionTombstones.size > 0 ||
    remoteSessionNameOverrides.size > 0 ||
    remoteSessionSlotOverrides.size > 0
  if (!needsMerge) {
    return [...stampLocalSessions(sessions), ...allRemoteSessions]
  }

  const now = Date.now()
  const remoteIds = new Set(allRemoteSessions.map((session) => session.id))
  const remoteById = new Map(allRemoteSessions.map((session) => [session.id, session]))
  const byId = new Map(registry.getAll().map((session) => [session.id, session]))
  const protectedSessions: Session[] = []

  for (const [id, killedAt] of remoteSessionTombstones) {
    if (now - killedAt > REMOTE_SESSION_MUTATION_TTL_MS) {
      remoteSessionTombstones.delete(id)
      continue
    }
    if (!remoteIds.has(id)) {
      // Poller has confirmed it's gone; no longer needs a tombstone.
      remoteSessionTombstones.delete(id)
    }
  }

  for (const [id, override] of remoteSessionNameOverrides) {
    if (now - override.setAt > REMOTE_SESSION_MUTATION_TTL_MS) {
      remoteSessionNameOverrides.delete(id)
      continue
    }
    const polled = remoteById.get(id)
    if (!polled) {
      // Session disappeared (killed/host stale); stop overriding.
      remoteSessionNameOverrides.delete(id)
      continue
    }
    if (polled.name === override.name) {
      // Poller has picked up the rename.
      remoteSessionNameOverrides.delete(id)
    }
  }

  for (const [id, override] of remoteSessionSlotOverrides) {
    const polled = remoteById.get(id)
    if (
      now - override.setAt > REMOTE_SESSION_MUTATION_TTL_MS ||
      !polled ||
      getSessionSlotId(polled) === override.slot
    ) {
      remoteSessionSlotOverrides.delete(id)
    }
  }

  for (const [id, addedAt] of protectedRemoteSessionIds) {
    if (now - addedAt > PROTECTED_REMOTE_SESSION_TTL_MS) {
      protectedRemoteSessionIds.delete(id)
      continue
    }
    if (remoteIds.has(id)) {
      // Poller has discovered it; no longer needs protection.
      protectedRemoteSessionIds.delete(id)
      continue
    }
    const existing = byId.get(id)
    if (existing?.remote) {
      protectedSessions.push(existing)
    } else {
      // Session disappeared from registry (killed/failed); stop protecting it.
      protectedRemoteSessionIds.delete(id)
    }
  }

  const mergedRemote: Session[] = []
  for (const session of allRemoteSessions) {
    const killedAt = remoteSessionTombstones.get(session.id)
    if (killedAt && now - killedAt <= REMOTE_SESSION_MUTATION_TTL_MS) {
      continue
    }
    let merged = session
    const override = remoteSessionNameOverrides.get(session.id)
    if (override && now - override.setAt <= REMOTE_SESSION_MUTATION_TTL_MS) {
      merged = { ...merged, name: override.name }
    }
    const slotOverride = remoteSessionSlotOverrides.get(session.id)
    if (slotOverride) {
      merged = { ...merged, slot: slotOverrideValue(slotOverride.slot) }
    }
    mergedRemote.push(merged)
  }

  return [...stampLocalSessions(sessions), ...protectedSessions, ...mergedRemote]
}

let hostStatuses: HostStatus[] = []
let hostStatusSnapshot = ''
let systemUserHostStatuses = new Map<string, HostStatus>()

function updateHostStatuses(remoteStatuses: HostStatus[]) {
  const next = [
    {
      host: localHostLabel,
      ok: true,
      lastUpdated: new Date().toISOString(),
    },
    ...remoteStatuses,
  ]
  const snapshot = JSON.stringify(next)
  if (snapshot === hostStatusSnapshot) return
  hostStatusSnapshot = snapshot
  hostStatuses = next
  broadcast({ type: 'host-status', hosts: hostStatuses })
}

function updateSystemUserHostStatuses(statuses: HostStatus[]) {
  systemUserHostStatuses = new Map(
    statuses.flatMap((status) => {
      const username = systemUserBySshTarget.get(status.host)
      return username ? [[username, status] as const] : []
    })
  )
  broadcast({ type: 'host-status', hosts: [] })
}

function hostStatusesForSystemUser(username: string): HostStatus[] {
  if (username === config.localSystemUser) return hostStatuses
  const status = systemUserHostStatuses.get(username)
  return [{
    host: localHostLabel,
    ok: status?.ok ?? false,
    lastUpdated: status?.lastUpdated ?? new Date(0).toISOString(),
    error: status?.error,
  }]
}

const remotePoller = (config.remoteHosts?.length ?? 0) > 0
  ? new RemoteSessionPoller({
      hosts: config.remoteHosts,
      pollIntervalMs: config.remotePollMs,
      timeoutMs: config.remoteTimeoutMs,
      staleAfterMs: config.remoteStaleMs,
      sshOptions: config.remoteSshOpts,
      tmuxSessionPrefix: config.tmuxSession,
      discoverPrefixes: config.discoverPrefixes,
      onUpdate: (statuses) => updateHostStatuses(statuses),
    })
  : null

const systemUserPoller = systemUserSshTargets.size > 0
  ? new RemoteSessionPoller({
      hosts: Array.from(systemUserSshTargets.values()),
      pollIntervalMs: config.remotePollMs,
      timeoutMs: config.remoteTimeoutMs,
      staleAfterMs: config.remoteStaleMs,
      sshOptions: `-p ${config.systemUserSshPort} ${config.systemUserSshOpts}`.trim(),
      tmuxSessionPrefix: config.tmuxSession,
      discoverPrefixes: config.discoverPrefixes,
      missingTmuxServerIsEmpty: true,
      onUpdate: updateSystemUserHostStatuses,
    })
  : null

if (remotePoller) {
  remotePoller.start()
  updateHostStatuses(remotePoller.getHostStatuses())
} else {
  updateHostStatuses([])
}

if (systemUserPoller) {
  systemUserPoller.start()
  updateSystemUserHostStatuses(systemUserPoller.getHostStatuses())
}

// Lock map for Enter-key lastUserMessage capture: tmuxWindow -> expiry timestamp
// Prevents stale log data from overwriting fresh terminal captures
const lastUserMessageLocks = new Map<string, number>()
const LAST_USER_MESSAGE_LOCK_MS = 60_000 // 60 seconds

const logPoller = new LogPoller(db, registry, {
  onSessionOrphaned: (sessionId, supersededBy) => {
    updateDormantAgentSessions()
    const session = db.getSessionById(sessionId)
    if (session) {
      broadcast({ type: 'session-orphaned', session: toSlottedAgentSession(session), supersededBy })
    }
  },
  onSessionActivated: (sessionId, window) => {
    updateDormantAgentSessions()
    const session = db.getSessionById(sessionId)
    if (session) {
      broadcast({
        type: 'session-activated',
        session: toSlottedAgentSession(session),
        window,
      })
    }
  },
  onOrphanSessionsDiscovered: () => {
    updateDormantAgentSessions()
  },
  isLastUserMessageLocked: (tmuxWindow) =>
    (lastUserMessageLocks.get(tmuxWindow) ?? 0) > Date.now(),
  maxLogsPerPoll: config.logPollMax,
  rgThreads: config.rgThreads,
  matchProfile: config.logMatchProfile,
  matchWorker: config.logMatchWorker,
})
const sessionRefreshWorker = new SessionRefreshWorkerClient()
const lastUserMessageWorker = new SessionRefreshWorkerClient()

// Active sessions update on every refresh — cheap (few rows).
// History sessions query is expensive — only run on actual mutations.
function filterExcludedAgentSessions(sessions: AgentSession[]): AgentSession[] {
  const excludedProjects = config.excludeProjects ?? []
  if (excludedProjects.length === 0) {
    return sessions
  }

  return sessions.filter((session) => {
    const projectPath = session.projectPath || ''
    return !excludedProjects.some((excluded) => {
      if (excluded === '<empty>') return projectPath === ''
      return projectPath.startsWith(excluded)
    })
  })
}

function updateActiveAgentSessions() {
  const active = hasConfirmedLocalSessionSnapshot
    ? db.getActiveSessions().map(toSlottedAgentSession)
    : []
  const current = registry.getAgentSessions()
  registry.setAgentSessions(
    active,
    current.hibernating,
    current.history
  )
}

function updateDormantAgentSessions() {
  const hibernating = filterExcludedAgentSessions(
    db.getHibernatingSessions().map(toSlottedAgentSession)
  )
  const history = filterExcludedAgentSessions(
    db.getHistorySessions({ maxAgeHours: runtimeHistoryMaxAgeHours }).map(
      toSlottedAgentSession
    )
  )
  const active = hasConfirmedLocalSessionSnapshot
    ? db.getActiveSessions().map(toSlottedAgentSession)
    : []
  registry.setAgentSessions(active, hibernating, history)
}

interface VerificationDecision {
  verification: WindowLogVerificationResult
  nameMatches: boolean
  windowExists: boolean
}

interface HydrateSessionsOptions {
  verifyAssociations?: boolean
  precomputedVerifications?: Map<string, VerificationDecision>
}

async function verifyAllSessions(
  activeSessions: AgentSessionRecord[],
  sessions: Session[],
  logDirs: string[]
): Promise<Map<string, VerificationDecision>> {
  const windowSet = new Set(sessions.map((session) => session.tmuxWindow))
  const windowByTarget = new Map(sessions.map((session) => [session.tmuxWindow, session]))
  const allLogPaths = activeSessions
    .filter((session) => session.currentWindow)
    .map((session) => ({ sessionId: session.sessionId, logPath: session.logFilePath }))

  const entries: Array<[string, VerificationDecision]> = await Promise.all(
    activeSessions.map(async (agentSession): Promise<[string, VerificationDecision]> => {
      const currentWindow = agentSession.currentWindow
      if (!currentWindow || !windowSet.has(currentWindow)) {
        const decision: VerificationDecision = {
          verification: {
            status: 'inconclusive',
            bestMatch: null,
            reason: 'no_match',
          },
          nameMatches: false,
          windowExists: false,
        }
        return [agentSession.sessionId, decision]
      }

      if (agentSession.agentType === 'agy') {
        const { verification, nameMatches } = verifyAgyWindowAssociation(
          agentSession,
          windowByTarget.get(currentWindow)
        )
        const decision: VerificationDecision = {
          verification,
          nameMatches,
          windowExists: true,
        }
        return [agentSession.sessionId, decision]
      }

      const excludeLogPaths = allLogPaths
        .filter((entry) => entry.sessionId !== agentSession.sessionId)
        .map((entry) => entry.logPath)

      try {
        const verification = await verifyWindowLogAssociationDetailedAsync(
          currentWindow,
          agentSession.logFilePath,
          logDirs,
          {
            context: {
              agentType: agentSession.agentType,
              projectPath: agentSession.projectPath,
            },
            excludeLogPaths,
          }
        )
        const window = windowByTarget.get(currentWindow)
        const nameMatches = Boolean(window && window.name === agentSession.displayName)
        const decision: VerificationDecision = {
          verification,
          nameMatches,
          windowExists: true,
        }
        return [agentSession.sessionId, decision]
      } catch (error) {
        logger.warn('session_verification_error', {
          sessionId: agentSession.sessionId,
          error: String(error),
        })
        const decision: VerificationDecision = {
          verification: { status: 'verified', bestMatch: null },
          nameMatches: true,
          windowExists: true,
        }
        return [agentSession.sessionId, decision]
      }
    })
  )

  return new Map(entries)
}

const agySessionTitles = new AgySessionTitleStore()

export function hydrateSessionsWithAgentSessions(
  sessions: Session[],
  { verifyAssociations = false, precomputedVerifications }: HydrateSessionsOptions = {}
): Session[] {
  const activeSessions = db.getActiveSessions()
  // Sanity guard: callers ultimately source `sessions` from a tmux query (e.g.
  // sessionRefreshWorker.refresh or listWindowsSyncOrNull). When that query
  // transiently returns an empty array — but the DB still tracks live
  // sessions — every active session would fail the windowSet membership check
  // below and be treated as orphaned, which then triggers
  // sessionManager.killWindow() for each. That mass-kills the user's working
  // tmux windows in one pass. Skip this cycle and let the next refresh
  // observe a real state. completeStartupVerification() already applies an
  // equivalent guard before hydrating.
  if (activeSessions.length > 0 && sessions.length === 0) {
    logger.warn('hydrate_sessions_skipped_empty_input', {
      activeSessionCount: activeSessions.length,
    })
    return sessions
  }
  const windowSet = new Set(sessions.map((session) => session.tmuxWindow))
  const activeMap = new Map<string, typeof activeSessions[number]>()
  const orphaned: AgentSession[] = []
  const logDirs = verifyAssociations && !precomputedVerifications
    ? getLogSearchDirs()
    : []

  for (const agentSession of activeSessions) {
    const precomputed = precomputedVerifications?.get(agentSession.sessionId)
    const currentWindow = agentSession.currentWindow
    const windowExists = precomputed
      ? precomputed.windowExists
      : Boolean(currentWindow && windowSet.has(currentWindow))

    if (!windowExists || !currentWindow) {
      logger.info('session_orphaned', {
        sessionId: agentSession.sessionId,
        displayName: agentSession.displayName,
        currentWindow: agentSession.currentWindow,
        windowSetSize: windowSet.size,
        windowSetSample: Array.from(windowSet).slice(0, 5),
      })
      // Absence from a refresh snapshot is evidence for orphaning the DB
      // association, never authority to mutate tmux. In particular, stale
      // `session:@id` targets can be resolved by tmux to a different current
      // window after a server restart. Killing here previously deleted newly
      // recovered sessions while reconciling old database rows.
      const orphanedSession = db.orphanSession(agentSession.sessionId)
      if (orphanedSession) {
        orphaned.push(toSlottedAgentSession(orphanedSession))
      }
      continue
    }

    let verification: WindowLogVerificationResult | null = null
    let nameMatches = false

    if (precomputed) {
      verification = precomputed.verification
      nameMatches = precomputed.nameMatches
    } else if (verifyAssociations) {
      const window = sessions.find((s) => s.tmuxWindow === currentWindow)
      if (agentSession.agentType === 'agy') {
        const result = verifyAgyWindowAssociation(agentSession, window)
        verification = result.verification
        nameMatches = result.nameMatches
      } else {
        const otherSessionLogPaths = activeSessions
          .filter((s) => s.sessionId !== agentSession.sessionId && s.currentWindow)
          .map((s) => s.logFilePath)

        verification = verifyWindowLogAssociationDetailed(
          currentWindow,
          agentSession.logFilePath,
          logDirs,
          {
            context: {
              agentType: agentSession.agentType,
              projectPath: agentSession.projectPath,
            },
            excludeLogPaths: otherSessionLogPaths,
          }
        )

        nameMatches = Boolean(window && window.name === agentSession.displayName)
      }
    }

    if (verification) {
      let shouldOrphan = false
      let fallbackUsed = false

      if (verification.status === 'verified') {
        shouldOrphan = false
      } else if (nameMatches) {
        shouldOrphan = false
        fallbackUsed = true
      } else {
        shouldOrphan = true
      }

      if (shouldOrphan) {
        logger.info('session_verification_failed', {
          sessionId: agentSession.sessionId,
          displayName: agentSession.displayName,
          currentWindow,
          logFilePath: agentSession.logFilePath,
          verificationStatus: verification.status,
          verificationReason: verification.reason ?? null,
          nameMatches,
          bestMatchLog: verification.bestMatch?.logPath ?? null,
        })
        const orphanedSession = db.orphanSession(agentSession.sessionId, {
          hibernate: false,
        })
        if (orphanedSession) {
          orphaned.push(toSlottedAgentSession(orphanedSession))
        }
        continue
      }

      if (fallbackUsed) {
        logger.info('session_verification_name_fallback', {
          sessionId: agentSession.sessionId,
          displayName: agentSession.displayName,
          currentWindow,
          verificationStatus: verification.status,
        })
      }
    }

    activeMap.set(currentWindow, agentSession)
  }

  let dormantChanged = false
  const hydrated = sessions.map((session) => {
    if (session.agentType === 'agy') {
      if (session.remote) {
        return session
      }
      const agySummary = agySessionTitles.getForWindow(session.tmuxWindow)
      const reconciled = reconcileLiveAgySession({
        db,
        session,
        agySummary,
        activeMap,
        getConversationDbPath: (conversationId) =>
          agySessionTitles.getConversationDbPath(conversationId),
        resolveDisplayName: resolveAgentSessionDisplayName,
      })
      if (reconciled.dormantChanged) {
        dormantChanged = true
      }
      for (const orphanedRecord of reconciled.orphaned) {
        orphaned.push(toSlottedAgentSession(orphanedRecord))
      }
      return reconciled.session
    }

    const agentSession = activeMap.get(session.tmuxWindow)
    if (!agentSession) {
      return session
    }
    if (agentSession.displayName !== session.name) {
      db.updateSession(agentSession.sessionId, { displayName: session.name })
      agentSession.displayName = session.name
    }
    // Remember the window's slot so the log stays in that slot's history.
    const windowSlot = session.slot ?? null
    if (agentSession.slot !== windowSlot) {
      db.updateSession(agentSession.sessionId, { slot: windowSlot })
      agentSession.slot = windowSlot
    }
    const agentType = session.agentType ?? agentSession.agentType
    return {
      ...session,
      // Use log-based agentType if command-based detection failed
      agentType,
      model: extractSessionModel(agentSession.logFilePath, agentType) ?? session.model,
      agentSessionId: agentSession.sessionId,
      agentSessionName: resolveAgentSessionDisplayName(agentSession),
      logFilePath: agentSession.logFilePath,
      lastUserMessage: agentSession.lastUserMessage ?? session.lastUserMessage,
      // Use persisted log times (survives server restarts, works when tmux lacks creation time)
      lastActivity: agentSession.lastActivityAt,
      createdAt: agentSession.createdAt,
      isPinned: agentSession.isPinned,
    }
  })

  if (orphaned.length > 0) {
    for (const session of orphaned) {
      broadcast({ type: 'session-orphaned', session })
    }
    updateDormantAgentSessions()
  } else if (dormantChanged) {
    updateDormantAgentSessions()
  } else {
    updateActiveAgentSessions()
  }
  agySessionTitles.pruneWindows(new Set(sessions.map((session) => session.tmuxWindow)))
  return hydrated
}

let refreshInFlight = false
// Bumped on optimistic registry mutations (kill, create, resume) so
// in-flight refreshes that started before the mutation discard their stale
// window list instead of reverting the optimistic update.
let refreshGeneration = 0
let hasConfirmedLocalSessionSnapshot = false
let lastSuccessfulRefreshWindowCount = 1
let refreshWindowCountFloor = 0
let startupExpectedWindowCount = 1

function normalizeWindowCount(windowCount: number): number {
  return Math.max(
    1,
    Number.isFinite(windowCount) ? Math.floor(windowCount) : 0
  )
}

function countLocalSessions(sessions: Session[]): number {
  return sessions.filter((session) => !session.remote).length
}

function seedRefreshWindowCountEstimate(localSessionCount: number): void {
  startupExpectedWindowCount = normalizeWindowCount(localSessionCount)
}

function recordSuccessfulRefreshWindowCount(localSessionCount: number): void {
  hasConfirmedLocalSessionSnapshot = true
  lastSuccessfulRefreshWindowCount = normalizeWindowCount(localSessionCount)
  refreshWindowCountFloor = 0
  startupExpectedWindowCount = 1
}

function shouldSkipSyncRefreshFallback(error: unknown): boolean {
  return error instanceof SessionRefreshWorkerTimeoutError
}

function estimateRefreshWindowCount(): number {
  const localSessionCount = registry.getAll().filter((session) => !session.remote).length
  return Math.max(
    1,
    localSessionCount,
    lastSuccessfulRefreshWindowCount,
    refreshWindowCountFloor,
    startupExpectedWindowCount
  )
}

function noteRefreshTimeout(): number {
  const currentEstimate = estimateRefreshWindowCount()
  const nextEstimate = Math.max(currentEstimate + 4, currentEstimate * 2)
  refreshWindowCountFloor = nextEstimate
  return nextEstimate
}

async function refreshSessionsAsync(): Promise<void> {
  if (refreshInFlight) return
  refreshInFlight = true
  try {
    if (!(await ensureBaseSessionForRefreshAsync('async_refresh'))) {
      return
    }
    // Loop: retry once if an optimistic mutation invalidated our snapshot.
    // At most one retry — if another mutation lands during the retry,
    // the next scheduled refresh will pick it up.
    for (let attempt = 0; attempt < 2; attempt++) {
      const gen = refreshGeneration
      try {
        const sessions = await sessionRefreshWorker.refresh(
          config.tmuxSession,
          config.discoverPrefixes,
          {
            expectedWindowCount: estimateRefreshWindowCount(),
            preferWindowName: config.preferWindowName,
            viewInputAt: getRecentViewInput(VIEW_INPUT_HOLD_MS),
          }
        )
        // Mutation happened while we were listing windows — discard and retry
        if (gen !== refreshGeneration) continue
        // Yield before blocking SQLite work so pending WebSocket buffers flush
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
        if (gen !== refreshGeneration) continue
        const tHydrate = performance.now()
        recordSuccessfulRefreshWindowCount(countLocalSessions(sessions))
        const hydrated = hydrateSessionsWithAgentSessions(sessions)
        const withOverrides = applyStatusOverrides(hydrated)
        registry.replaceSessions(mergeRemoteSessions(withOverrides))
        const hydrateMs = Math.round(performance.now() - tHydrate)
        if (hydrateMs > 50) {
          logger.debug('session_refresh_hydrate_slow', { hydrateMs, sessionCount: sessions.length })
        }
        return
      } catch (error) {
        // Fallback to sync on worker failure — sync listWindows sees
        // post-mutation state so no generation check needed here.
        logger.warn('session_refresh_worker_error', {
          message: error instanceof Error ? error.message : String(error),
        })
        if (shouldSkipSyncRefreshFallback(error)) {
          const nextExpectedWindowCount = noteRefreshTimeout()
          logger.warn('session_refresh_sync_fallback_skipped', {
            reason: 'worker_timeout',
            nextExpectedWindowCount,
          })
          return
        }
        const sessions = listWindowsSyncOrNull('worker_fallback')
        if (!sessions) {
          return
        }
        recordSuccessfulRefreshWindowCount(countLocalSessions(sessions))
        const hydrated = hydrateSessionsWithAgentSessions(sessions)
        const withOverrides = applyStatusOverrides(hydrated)
        registry.replaceSessions(mergeRemoteSessions(withOverrides))
        return
      }
    }
  } finally {
    refreshInFlight = false
  }
}

function refreshSessions() {
  void refreshSessionsAsync()
}

function listWindowsSyncOrNull(context: string): Session[] | null {
  try {
    if (!ensureBaseSessionForRefresh(context)) {
      return null
    }
    return sessionManager.listWindows()
  } catch (error) {
    if (error instanceof TmuxTimeoutError) {
      logger.warn('session_refresh_sync_skipped', {
        context,
        reason: 'tmux_timeout',
        timeoutMs: config.tmuxTimeoutMs,
        message: error.message,
      })
      return null
    }
    throw error
  }
}

// Sync version for startup - ensures sessions are ready before server starts
function refreshSessionsSync({ verifyAssociations = false } = {}) {
  const sessions = listWindowsSyncOrNull('sync_refresh')
  if (!sessions) {
    return
  }
  recordSuccessfulRefreshWindowCount(countLocalSessions(sessions))
  const hydrated = hydrateSessionsWithAgentSessions(sessions, { verifyAssociations })
  registry.replaceSessions(mergeRemoteSessions(turnStatus.apply(hydrated)))
}

// Debounced refresh triggered by Enter key in terminal input
let enterRefreshTimer: Timer | null = null
const lastUserMessageTimers = new Map<string, Timer>()

function setForceWorking(sessionId: string, input: string) {
  logger.info('session_force_working', { sessionId, input: JSON.stringify(input.slice(0, 40)) })
  setForceWorkingUntil(sessionId, Date.now() + config.workingGracePeriodMs)
  // Immediately update registry so UI shows "working" right away
  registry.updateSession(sessionId, { status: 'working' })
}

function scheduleEnterRefresh() {
  if (enterRefreshTimer) {
    clearTimeout(enterRefreshTimer)
  }
  enterRefreshTimer = setTimeout(() => {
    enterRefreshTimer = null
    refreshSessions()
  }, config.enterRefreshDelayMs)
}

function scheduleLastUserMessageCapture(sessionId: string) {
  const session = registry.get(sessionId)
  if (!session) return
  const tmuxWindow = session.tmuxWindow

  // Set lock immediately to prevent log poller from overwriting with stale data
  // during the debounce delay (before capture completes)
  lastUserMessageLocks.set(tmuxWindow, Date.now() + LAST_USER_MESSAGE_LOCK_MS)

  const existing = lastUserMessageTimers.get(tmuxWindow)
  if (existing) {
    clearTimeout(existing)
  }
  const timer = setTimeout(() => {
    lastUserMessageTimers.delete(tmuxWindow)
    void captureLastUserMessage(tmuxWindow)
  }, config.enterRefreshDelayMs)
  lastUserMessageTimers.set(tmuxWindow, timer)
}

async function captureLastUserMessage(tmuxWindow: string) {
  try {
    const message = await lastUserMessageWorker.getLastUserMessage(tmuxWindow)
    if (!message || !message.trim()) return
    const record = db.getSessionByWindow(tmuxWindow)
    if (!record) return
    if (record.lastUserMessage === message) return
    const updated = db.updateSession(record.sessionId, { lastUserMessage: message })
    if (!updated) return
    registry.updateSession(tmuxWindow, { lastUserMessage: message })
    updateActiveAgentSessions()
  } catch (error) {
    logger.warn('last_user_message_capture_error', {
      tmuxWindow,
      message: error instanceof Error ? error.message : String(error),
    })
  }
}


// Log startup state for debugging orphan issues
const startupActiveSessions = db.getActiveSessions()
seedRefreshWindowCountEstimate(startupActiveSessions.length)
const startupWindowsOrNull = listWindowsSyncOrNull('startup_state')
const startupWindows = startupWindowsOrNull ?? []
logger.info('startup_state', {
  activeSessionCount: startupActiveSessions.length,
  windowCount: startupWindows.length,
  activeWindows: startupActiveSessions.map((s) => ({
    sessionId: s.sessionId.slice(0, 8),
    name: s.displayName,
    window: s.currentWindow,
  })),
  tmuxWindows: startupWindows.map((w) => ({
    tmuxWindow: w.tmuxWindow,
    name: w.name,
  })),
})

refreshSessionsSync() // hydrate from persisted associations without verification
// Deferred so every module-level binding the wake path touches is initialized.
setTimeout(resumeSessionsKilledByTmuxRestart, 0)
setInterval(refreshSessions, config.refreshIntervalMs) // Async for periodic
setInterval(pollTurnLogs, TURN_LOG_POLL_MS)
setInterval(() => void refreshAgentRuntime(), AGENT_RUNTIME_POLL_MS)
setInterval(() => void publishSystemMetrics(), SYSTEM_METRICS_POLL_MS)

// Event loop lag monitor — detects when spawnSync or other blocking work
// starves the event loop, causing typing lag and slow WebSocket delivery.
// Event-loop lag delays terminal input forwarding, so stalls > 250ms are
// surfaced at info level (rate-limited); debug keeps the finer 100ms threshold.
{
  const EL_CHECK_MS = 500
  const EL_INFO_LAG_MS = 250
  const EL_INFO_MIN_INTERVAL_MS = 10_000
  let elLastTick = performance.now()
  let elLastInfoAt = 0
  setInterval(() => {
    const now = performance.now()
    const lagMs = Math.round(now - elLastTick - EL_CHECK_MS)
    elLastTick = now
    const logInfo = lagMs > EL_INFO_LAG_MS && now - elLastInfoAt >= EL_INFO_MIN_INTERVAL_MS
    if (!logInfo && !(logLevel === 'debug' && lagMs > 100)) return
    const [load1, load5, load15] = os.loadavg()
    const fields = {
      lagMs,
      load1: Math.round(load1 * 100) / 100,
      load5: Math.round(load5 * 100) / 100,
      load15: Math.round(load15 * 100) / 100,
    }
    if (logInfo) {
      elLastInfoAt = now
      logger.info('event_loop_lag', fields)
    } else {
      logger.debug('event_loop_lag', fields)
    }
  }, EL_CHECK_MS)
}

async function completeStartupVerification(): Promise<void> {
  const activeSessions = db.getActiveSessions()
  // Use local-only sessions for verification to prevent remote sessions
  // (whose tmuxWindow values aren't host-namespaced) from causing false
  // "window exists" decisions or incorrect hydration with local DB overlays.
  const localSessions = registry.getAll().filter((s) => !s.remote)
  try {
    if (activeSessions.length > 0 && localSessions.length > 0) {
      const verifications = await verifyAllSessions(
        activeSessions,
        localSessions,
        getLogSearchDirs()
      )
      const hydrated = hydrateSessionsWithAgentSessions(localSessions, {
        verifyAssociations: true,
        precomputedVerifications: verifications,
      })
      const withOverrides = applyStatusOverrides(hydrated)
      registry.replaceSessions(mergeRemoteSessions(withOverrides))
    }
  } catch (error) {
    logger.warn('startup_verification_error', {
      message: error instanceof Error ? error.message : String(error),
    })
  }

  // Load dormant sessions after startup verification so the list reflects the
  // final active/hibernating/history split without auto-waking anything.
  updateDormantAgentSessions()
}

registry.on('session-update', (session) => {
  completionEvents.observeSession(
    session,
    getSessionSystemUser(session, config.localSystemUser)
  )
  broadcast({ type: 'session-update', session })
})

registry.on('sessions', (sessions) => {
  completionEvents.observeSessions(
    sessions,
    (session) => getSessionSystemUser(session, config.localSystemUser)
  )
  broadcast({ type: 'sessions', sessions })
})

registry.on('session-removed', (sessionId) => {
  broadcast({ type: 'session-removed', sessionId })
})

registry.on('agent-sessions', ({ active, hibernating, history }) => {
  broadcast({ type: 'agent-sessions', active, hibernating, history })
})

registry.on('agent-sessions-active', (active) => {
  broadcast({ type: 'agent-sessions-active', active })
})

completionEvents.observeSessions(
  registry.getAll(),
  (session) => getSessionSystemUser(session, config.localSystemUser)
)

completionEvents.onEvent(({ kind, sessionId, systemUser, slot, title, body }) => {
  broadcast({ type: 'agent-notification', kind, sessionId, systemUser, slot, title, body })
})

app.get('/api/auth/status', (c) => {
  const identity = auth.authenticate(c.req.raw)
  c.header('Cache-Control', 'no-store')
  c.header('Vary', 'Cookie')
  return c.json({
    required: auth.required,
    authenticated: identity.authenticated,
    systemUsers: config.systemUsers,
    defaultSystemUser: config.systemUsers[0] ?? config.localSystemUser,
    ...(identity.authenticated && identity.username
      ? { username: identity.username }
      : {}),
  })
})

app.post('/api/auth/login', async (c) => {
  c.header('Cache-Control', 'no-store')
  const isRedirectLogin = c.req.header('content-type')
    ?.toLowerCase()
    .startsWith('application/x-www-form-urlencoded') === true
  const contentLength = Number(c.req.header('content-length') ?? '0')
  if (Number.isFinite(contentLength) && contentLength > 4096) {
    return c.json({ error: 'Request body is too large.' }, 413)
  }

  let body: { username?: unknown; password?: unknown }
  try {
    const rawBody = await c.req.text()
    if (rawBody.length > 4096) {
      return c.json({ error: 'Request body is too large.' }, 413)
    }
    body = isRedirectLogin
      ? Object.fromEntries(new URLSearchParams(rawBody))
      : JSON.parse(rawBody) as { username?: unknown; password?: unknown }
  } catch {
    if (isRedirectLogin) return c.redirect('/?loginError=invalid', 303)
    return c.json({ error: 'Invalid request body.' }, 400)
  }

  if (
    typeof body.username !== 'string' ||
    typeof body.password !== 'string' ||
    body.username.length > 128 ||
    body.password.length > 1024
  ) {
    if (isRedirectLogin) return c.redirect('/?loginError=invalid', 303)
    return c.json({ error: 'Username and password are required.' }, 400)
  }

  const clientKey = requestClientKeys.get(c.req.raw) ?? 'unknown'
  const result = await auth.login(body.username, body.password, clientKey)
  if (!result.ok) {
    if (isRedirectLogin) {
      return c.redirect(
        result.status === 429 ? '/?loginError=rate-limited' : '/?loginError=invalid',
        303,
      )
    }
    if (result.status === 429) {
      c.header('Retry-After', String(result.retryAfterSeconds))
      return c.json({
        error: result.error,
        retryAfterSeconds: result.retryAfterSeconds,
      }, 429)
    }
    return c.json({ error: result.error }, 401)
  }

  if (auth.required) c.header('Set-Cookie', auth.sessionCookie(result.token))
  if (isRedirectLogin) return c.redirect('/', 303)
  return c.json({
    required: auth.required,
    authenticated: true,
    username: result.username,
    systemUsers: config.systemUsers,
    defaultSystemUser: config.systemUsers[0] ?? config.localSystemUser,
  })
})

app.post('/api/auth/logout', (c) => {
  const sessionId = auth.logout(c.req.raw)
  if (sessionId) {
    for (const socket of sockets) {
      if (socket.data.authSessionId === sessionId) {
        socket.close(4401, 'Signed out')
      }
    }
  }
  c.header('Cache-Control', 'no-store')
  c.header('Set-Cookie', auth.clearSessionCookie())
  return c.json({ ok: true })
})

app.post('/api/client-log', async (c) => {
  try {
    const body = await c.req.json() as { level?: string; event: string; data?: Record<string, unknown> }
    const level = body.level === 'warn' || body.level === 'error' || body.level === 'info' ? body.level : 'debug'
    logger[level]('client_' + body.event, body.data)
  } catch {
    // ignore malformed
  }
  return c.json({ ok: true })
})

app.get('/api/backend-addresses', (c) => {
  const currentOrigin = new URL(c.req.url).origin
  return c.json({
    addresses: config.backendServerUrls.length > 0
      ? config.backendServerUrls
      : [currentOrigin],
  })
})

const MAX_USER_SETTINGS_BYTES = 128 * 1024

function resolveSettingsClientType(value: unknown): SettingsClientType | null {
  return value === 'mobile' || value === 'web' ? value : null
}

app.get('/api/user-settings', (c) => {
  const identity = auth.authenticate(c.req.raw)
  const authUsername = identity.username
  const requestedSystemUser = c.req.query('systemUser')?.trim()
  const systemUser = requestedSystemUser
    ? resolveAllowedSystemUser(requestedSystemUser)
    : null
  const clientType = resolveSettingsClientType(c.req.query('clientType'))
  if (!authUsername || !systemUser || !clientType) {
    return c.json({ error: 'A valid systemUser and clientType are required.' }, 400)
  }

  const record = db.getUserSettings(authUsername, systemUser, clientType)
  if (!record) {
    return c.json({ settings: null, updatedAt: null })
  }

  try {
    return c.json({
      settings: JSON.parse(record.settingsJson) as unknown,
      updatedAt: record.updatedAt,
    })
  } catch (error) {
    logger.warn('user_settings_parse_failed', {
      authUsername,
      systemUser,
      clientType,
      message: error instanceof Error ? error.message : String(error),
    })
    return c.json({ error: 'Stored settings are invalid.' }, 500)
  }
})

app.put('/api/user-settings', async (c) => {
  const identity = auth.authenticate(c.req.raw)
  const authUsername = identity.username
  let rawBody: string
  try {
    rawBody = await c.req.text()
  } catch {
    return c.json({ error: 'Invalid request body.' }, 400)
  }
  if (new TextEncoder().encode(rawBody).byteLength > MAX_USER_SETTINGS_BYTES) {
    return c.json({ error: 'Settings payload is too large.' }, 413)
  }

  let body: {
    systemUser?: unknown
    clientType?: unknown
    settings?: unknown
  }
  try {
    body = JSON.parse(rawBody) as typeof body
  } catch {
    return c.json({ error: 'Invalid request body.' }, 400)
  }

  const requestedSystemUser = typeof body.systemUser === 'string'
    ? body.systemUser.trim()
    : ''
  const systemUser = requestedSystemUser
    ? resolveAllowedSystemUser(requestedSystemUser)
    : null
  const clientType = resolveSettingsClientType(body.clientType)
  if (
    !authUsername ||
    !systemUser ||
    !clientType ||
    !body.settings ||
    typeof body.settings !== 'object' ||
    Array.isArray(body.settings)
  ) {
    return c.json({ error: 'A valid systemUser, clientType, and settings object are required.' }, 400)
  }

  const record = db.setUserSettings(
    authUsername,
    systemUser,
    clientType,
    JSON.stringify(body.settings)
  )
  return c.json({ settings: body.settings, updatedAt: record.updatedAt })
})

app.get('/api/health', (c) => {
  c.header('Access-Control-Allow-Origin', '*')
  c.header('Timing-Allow-Origin', '*')
  return c.json({ ok: true })
})
app.get('/api/notifications/windows/status', (c) => c.json(
  windowsNotifications.status()
))

app.get('/api/notifications/completion/events', async (c) => {
  const systemUser = resolveAllowedSystemUser(c.req.query('systemUser'))
  if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)

  c.header('Cache-Control', 'no-store')
  const afterValue = c.req.query('after')
  const slotQuery = c.req.query('slot')
  const slot = slotQuery === undefined ? undefined : resolveSlotId(slotQuery)
  if (afterValue === undefined) {
    return c.json(completionEvents.read(systemUser, undefined, slot))
  }
  if (!/^\d+$/.test(afterValue)) {
    return c.json({ error: 'Invalid completion cursor.' }, 400)
  }
  const after = Number(afterValue)
  if (!Number.isSafeInteger(after)) {
    return c.json({ error: 'Invalid completion cursor.' }, 400)
  }

  return c.json(
    await completionEvents.wait(systemUser, after, c.req.raw.signal, undefined, slot)
  )
})

app.post('/api/notifications/completion', async (c) => {
  let body: { sessionId?: unknown; systemUser?: unknown }
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Invalid request body.' }, 400)
  }
  if (typeof body.sessionId !== 'string' || !isValidSessionId(body.sessionId)) {
    return c.json({ error: 'Invalid session id.' }, 400)
  }
  const session = registry.get(body.sessionId)
  if (!session) return c.json({ error: 'Session not found.' }, 404)
  const owner = getSessionSystemUser(session, config.localSystemUser)
  if (typeof body.systemUser !== 'string' || body.systemUser !== owner) {
    return c.json({ error: 'System user does not own this session.' }, 403)
  }
  const title = session.agentSessionName?.trim() || session.name.trim() || 'Agentboard'
  const summary = session.activitySummary?.trim() || 'The agent finished its current work cycle.'
  const notificationResult = await windowsNotifications.send(
    `completion:${session.id}`,
    title,
    summary
  )
  return c.json({
    channel: 'windows-native',
    ...notificationResult,
  })
})

app.post('/api/notifications/windows/test', async (c) => {
  let language = 'en'
  try {
    const body = await c.req.json<{ language?: unknown }>()
    if (body.language === 'zh-CN') language = 'zh-CN'
  } catch {
    // The test notification has no required request fields.
  }
  const summary = language === 'zh-CN'
    ? 'Windows 原生通知工作正常。'
    : 'Windows native notifications are working.'
  const notificationResult = await windowsNotifications.send('test', 'Agentboard', summary)
  return c.json({
    channel: 'windows-native',
    ...notificationResult,
  })
})

const monitorSshOptions = config.remoteSshOpts.split(/\s+/).filter(Boolean)
const monitorHostStore = createMonitorHostStore({
  getAppSetting: (key) => db.getAppSetting(key),
  setAppSetting: (key, value) => db.setAppSetting(key, value),
  envHosts: config.remoteHosts,
  localName: config.hostLabel,
})
const hostMetricsHub = createHostMetricsHub({
  store: monitorHostStore,
  createStream: (host, handlers) => createRemoteHostStream(host, handlers, { sshOptions: monitorSshOptions }),
  onMetrics: (hostId, metrics) => broadcast({ type: 'host-metrics', hostId, metrics }),
  onHosts: (hosts) => broadcast({ type: 'monitor-hosts', hosts }),
})
hostMetricsHub.refresh()
registerMonitorHostRoutes(app, {
  store: monitorHostStore,
  states: () => hostMetricsHub.states(),
  onChange: () => hostMetricsHub.refresh(),
  probe: createSshProbe(monitorSshOptions),
})

const portProxyAuthRequired = config.portProxyAuth === true && auth.required
const portForwardConfig = {
  domainMappings: portProxyDomains,
  selfPort: config.port,
  authRequired: portProxyAuthRequired,
}
const portForwardStore = createPortForwardStore({
  getAppSetting: (key) => db.getAppSetting(key),
  setAppSetting: (key, value) => db.setAppSetting(key, value),
  selfPort: config.port,
})
const portScannerHub = createPortScannerHub({
  store: portForwardStore,
  selfPort: config.port,
  intervalMs: portScanIntervalMs,
  getSessions: () => registry.getAll(),
  onChange: (ports) => broadcast({ type: 'port-forwards', ports, config: portForwardConfig }),
})
const portForwardProxy = createPortForwardProxy({
  authRequired: portProxyAuthRequired,
  isMainSessionValid: (sessionId) => auth.isSessionValid(sessionId),
  store: portForwardStore,
  getEntries: () => portScannerHub.entries(),
  refreshEntries: () => portScannerHub.scanNow(),
  selfPort: config.port,
  mappings: portProxyDomains,
  secureCookie: config.authSecureCookie,
})
registerPortForwardRoutes(app, {
  store: portForwardStore,
  scanner: portScannerHub,
  proxy: portForwardProxy,
  config: portForwardConfig,
  authenticate: (req) => auth.authenticate(req),
  tlsEnabled: Boolean(config.tlsCert && config.tlsKey),
})
// Establish initial baseline of pre-existing listening ports so newly started
// dev servers are auto-forwarded (VS Code style) while old background daemons stay quiet.
if (portScanIntervalMs > 0) {
  void portScannerHub.scanNow()
}

registerSpeechRoutes(app)
const speechStream = createSpeechStream()

registerSlotRoutes(app, {
  store: slotStore,
  profileStore: seatIdentity.profileStore,
  onProfileChanged: seatIdentity.profileChanged,
  resolveSystemUser: resolveAllowedSystemUser,
  sessionsForSystemUser: (systemUser) => sessionsForSystemUser(systemUser),
  onSlotRemoved: (systemUser, slotId) => {
    // History only exists for the local user; hand it to the default slot so
    // it stays reachable instead of disappearing with the slot.
    if (systemUser !== config.localSystemUser) return
    db.clearSlot(slotId)
    updateDormantAgentSessions()
  },
})

const acpSocketPath = process.env.AGENTBOARD_ACP_SOCKET?.trim() || ''
const acpGenerationsPath = process.env.AGENTBOARD_ACP_GENERATIONS_FILE?.trim() || undefined
const acpChatStore = new AcpChatStore(db.db)
const broadcastAcpNotification = ({
  kind,
  chatId,
  systemUser,
  slot,
  title,
  body,
}: {
  kind: 'completion' | 'permission'
  chatId: string
  systemUser: string
  slot: string | null
  title: string
  body: string
}) => {
  broadcast({
    type: 'agent-notification',
    kind,
    sessionId: `chat:${chatId}`,
    systemUser,
    slot: slot ?? DEFAULT_SLOT_ID,
    title,
    body,
  })
}

const broadcastAcpChatStatus = ({
  chatId,
  systemUser,
  slot,
  liveStatus,
  activeBackgroundTaskCount,
  updatedAt,
}: {
  chatId: string
  systemUser: string
  slot: string | null
  liveStatus: 'idle' | 'running' | 'waiting'
  activeBackgroundTaskCount?: number
  updatedAt?: string
}) => {
  broadcast({
    type: 'chat-status',
    chatId,
    systemUser,
    slot: slot ?? DEFAULT_SLOT_ID,
    liveStatus,
    activeBackgroundTaskCount,
    updatedAt,
  })
}

let acpChatService: AcpChatService | null = null
let unsubscribeAcpDaemon: (() => void) | null = null

if (acpSocketPath) {
  logger.info('acp_proxy_mode_enabled', {
    socketPath: acpSocketPath,
    generationsPath: acpGenerationsPath,
  })
  unsubscribeAcpDaemon = subscribeAcpDaemonNotifications({
    socketPath: acpSocketPath,
    generationsPath: acpGenerationsPath,
    onNotify: broadcastAcpNotification,
    onChatStatusChange: broadcastAcpChatStatus,
  })
} else {
  acpChatService = new AcpChatService(db.db, {
    onNotify: broadcastAcpNotification,
    onChatStatusChange: broadcastAcpChatStatus,
  })
}

function getSyntheticChatSession(sessionId: string): Session | undefined {
  if (!sessionId.startsWith('chat:')) return undefined
  const chatId = sessionId.slice('chat:'.length)
  const chat = acpChatStore.getChat(chatId)
  if (!chat) return undefined
  const isRemoteUser = chat.systemUser !== config.localSystemUser
  return {
    id: sessionId,
    name: chat.title,
    tmuxWindow: '',
    projectPath: chat.cwd,
    status: 'waiting',
    lastActivity: chat.updatedAt,
    createdAt: chat.createdAt,
    source: 'managed',
    systemUser: chat.systemUser,
    host: isRemoteUser ? getSystemUserSshTarget(chat.systemUser) : undefined,
    remote: isRemoteUser,
    slot: chat.slot ?? undefined,
  }
}

app.route(
  '/api',
  acpSocketPath
    ? createAcpProxyRoutes({
        socketPath: acpSocketPath,
        generationsPath: acpGenerationsPath,
        resolveSystemUser: resolveAllowedSystemUser,
      })
    : createAcpRoutes({
        chatService: acpChatService!,
        resolveSystemUser: resolveAllowedSystemUser,
        defaultCwd: (systemUser) =>
          systemUser === config.localSystemUser ? process.cwd() : path.posix.join('/home', systemUser),
      })
)

app.get('/api/sessions', (c) => {
  const systemUser = resolveAllowedSystemUser(c.req.query('systemUser'))
  if (!systemUser) return c.json({ error: 'System user is not allowed' }, 403)
  return c.json(sessionsForSystemUser(systemUser, resolveSlotId(c.req.query('slot'))))
})

app.get('/api/session-preview/:sessionId', async (c) => {
  const sessionId = c.req.param('sessionId')
  if (!isValidSessionId(sessionId)) {
    return c.json({ error: 'Invalid session id' }, 400)
  }

  const DEFAULT_LIMIT = 200
  const MAX_LIMIT = 500
  // Treat a missing OR empty `?limit=` as absent — `'' ?? DEFAULT` keeps '', and
  // Number('') is 0, which would otherwise collapse the window to a single line.
  const limitQuery = c.req.query('limit')
  const rawLimit = limitQuery === undefined || limitQuery === ''
    ? DEFAULT_LIMIT
    : Number(limitQuery)
  const limit = Number.isFinite(rawLimit)
    ? Math.min(MAX_LIMIT, Math.max(1, Math.trunc(rawLimit)))
    : DEFAULT_LIMIT

  const record = db.getSessionById(sessionId)
  if (!record) {
    return c.json({ error: 'Session not found' }, 404)
  }

  const logPath = record.logFilePath
  if (!logPath) {
    return c.json({ error: 'No log file for session' }, 404)
  }

  try {
    const stats = await fs.stat(logPath)
    if (!stats.isFile()) {
      return c.json({ error: 'Log file not found' }, 404)
    }

    const beforeLineQuery = c.req.query('beforeLine')
    // Missing or empty means "latest window"; a non-numeric value falls back to
    // the same (selectLineWindow treats a non-finite cursor as the end).
    const rawBeforeLine = beforeLineQuery === undefined || beforeLineQuery === ''
      ? Number.POSITIVE_INFINITY
      : Number(beforeLineQuery)
    const beforeByteQuery = c.req.query('beforeByte')
    const rawBeforeByte = beforeByteQuery === undefined || beforeByteQuery === ''
      ? undefined
      : Number(beforeByteQuery)
    const beforeByte = rawBeforeByte !== undefined && Number.isFinite(rawBeforeByte)
      ? Math.max(0, Math.trunc(rawBeforeByte))
      : undefined
    const lineWindow = await readLogLineWindow(
      logPath,
      stats,
      limit,
      rawBeforeLine,
      beforeByte
    )

    return c.json({
      sessionId,
      displayName: resolveAgentSessionDisplayName(record),
      projectPath: record.projectPath,
      agentType: record.agentType,
      lastActivityAt: record.lastActivityAt,
      ...lineWindow,
    })
  } catch (error) {
    const err = error as NodeJS.ErrnoException
    if (err.code === 'ENOENT') {
      return c.json({ error: 'Log file not found' }, 404)
    }
    return c.json({ error: 'Unable to read log file' }, 500)
  }
})
const REMOTE_DIRECTORY_LIST_SCRIPT = buildRemoteDirectoryListScript(
  MAX_DIRECTORY_ENTRIES
)

async function listDirectoriesForSystemUser(
  username: string,
  requestedPath: string
): Promise<DirectoryListing | DirectoryErrorResponse> {
  const sshTarget = getSystemUserSshTarget(username)
  const result = await runRemoteSsh(
    sshTarget,
    `python3 -c ${shellQuote(REMOTE_DIRECTORY_LIST_SCRIPT)} ${shellQuote(requestedPath)}`,
    username
  )
  if (result.exitCode !== 0) {
    return {
      error: 'internal_error',
      message: result.stderr.trim() || 'Unable to list directory',
    }
  }
  try {
    return JSON.parse(result.stdout) as DirectoryListing | DirectoryErrorResponse
  } catch {
    return { error: 'internal_error', message: 'Invalid directory response' }
  }
}

app.get('/api/directories', async (c) => {
  const requestedPath = c.req.query('path') ?? '~'
  const systemUser = resolveAllowedSystemUser(c.req.query('systemUser'))

  if (!systemUser) {
    const payload: DirectoryErrorResponse = {
      error: 'forbidden',
      message: 'System user is not allowed',
    }
    return c.json(payload, 403)
  }

  if (requestedPath.length > MAX_FIELD_LENGTH) {
    const payload: DirectoryErrorResponse = {
      error: 'invalid_path',
      message: 'Path too long',
    }
    return c.json(payload, 400)
  }

  const trimmedPath = requestedPath.trim()
  if (!trimmedPath) {
    const payload: DirectoryErrorResponse = {
      error: 'invalid_path',
      message: 'Path is required',
    }
    return c.json(payload, 400)
  }

  if (systemUser !== config.localSystemUser) {
    const payload = await listDirectoriesForSystemUser(systemUser, trimmedPath)
    if ('error' in payload) {
      const status = payload.error === 'forbidden'
        ? 403
        : payload.error === 'not_found'
          ? 404
          : 500
      return c.json(payload, status)
    }
    return c.json(payload)
  }

  const start = Date.now()
  const resolved = resolveProjectPath(trimmedPath)

  let stats: Awaited<ReturnType<typeof fs.stat>>
  try {
    stats = await fs.stat(resolved)
  } catch (error) {
    const err = error as NodeJS.ErrnoException
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
      const payload: DirectoryErrorResponse = {
        error: 'not_found',
        message: 'Path does not exist',
      }
      return c.json(payload, 404)
    }
    if (err.code === 'EACCES' || err.code === 'EPERM') {
      const payload: DirectoryErrorResponse = {
        error: 'forbidden',
        message: 'Permission denied',
      }
      return c.json(payload, 403)
    }
    const payload: DirectoryErrorResponse = {
      error: 'internal_error',
      message: 'Unable to read directory',
    }
    return c.json(payload, 500)
  }

  if (!stats.isDirectory()) {
    const payload: DirectoryErrorResponse = {
      error: 'not_found',
      message: 'Path is not a directory',
    }
    return c.json(payload, 404)
  }

  let directories: DirectoryListing['directories'] = []
  try {
    const entries = await fs.readdir(resolved, {
      withFileTypes: true,
      encoding: 'utf8',
    })
    directories = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => {
        const name = entry.name.toString()
        return {
          name,
          path: path.join(resolved, name),
        }
      })
      .toSorted((a, b) => {
        const aDot = a.name.startsWith('.')
        const bDot = b.name.startsWith('.')
        if (aDot !== bDot) {
          return aDot ? -1 : 1
        }
        const aLower = a.name.toLowerCase()
        const bLower = b.name.toLowerCase()
        if (aLower < bLower) {
          return -1
        }
        if (aLower > bLower) {
          return 1
        }
        return a.name.localeCompare(b.name)
      })
  } catch (error) {
    const err = error as NodeJS.ErrnoException
    if (err.code === 'EACCES' || err.code === 'EPERM') {
      const payload: DirectoryErrorResponse = {
        error: 'forbidden',
        message: 'Permission denied',
      }
      return c.json(payload, 403)
    }
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
      const payload: DirectoryErrorResponse = {
        error: 'not_found',
        message: 'Path does not exist',
      }
      return c.json(payload, 404)
    }
    const payload: DirectoryErrorResponse = {
      error: 'internal_error',
      message: 'Unable to list directory',
    }
    return c.json(payload, 500)
  }

  const truncated = directories.length > MAX_DIRECTORY_ENTRIES
  const limitedDirectories = truncated
    ? directories.slice(0, MAX_DIRECTORY_ENTRIES)
    : directories

  const root = path.parse(resolved).root
  const parent = resolved === root ? null : path.dirname(resolved)
  const response: DirectoryListing = {
    path: resolved,
    parent,
    directories: limitedDirectories,
    truncated,
  }

  const durationMs = Date.now() - start
  logger.debug('directories_request', {
    path: resolved,
    count: limitedDirectories.length,
    truncated,
    durationMs,
  })

  return c.json(response)
})

async function createDirectoryForSystemUser(
  username: string,
  parentPath: string,
  name: string
): Promise<DirectoryCreateResult> {
  const result = await runRemoteSsh(
    getSystemUserSshTarget(username),
    `python3 -c ${shellQuote(REMOTE_DIRECTORY_CREATE_SCRIPT)} ${shellQuote(parentPath)} ${shellQuote(name)}`,
    username
  )
  if (result.exitCode !== 0) {
    return {
      error: 'internal_error',
      message: result.stderr.trim() || 'Unable to create folder',
    }
  }
  try {
    return JSON.parse(result.stdout) as DirectoryCreateResult
  } catch {
    return { error: 'internal_error', message: 'Invalid directory response' }
  }
}

app.post('/api/directories', async (c) => {
  let body: { path?: unknown; name?: unknown; systemUser?: unknown }
  try {
    body = await c.req.json()
  } catch {
    const payload: DirectoryErrorResponse = {
      error: 'invalid_path',
      message: 'Invalid request body',
    }
    return c.json(payload, 400)
  }
  const systemUser = resolveAllowedSystemUser(
    typeof body.systemUser === 'string' ? body.systemUser : undefined
  )
  if (!systemUser) {
    const payload: DirectoryErrorResponse = {
      error: 'forbidden',
      message: 'System user is not allowed',
    }
    return c.json(payload, 403)
  }

  const parentPath = typeof body.path === 'string' ? body.path.trim() : ''
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!parentPath || parentPath.length > MAX_FIELD_LENGTH) {
    const payload: DirectoryErrorResponse = {
      error: 'invalid_path',
      message: parentPath ? 'Path too long' : 'Path is required',
    }
    return c.json(payload, 400)
  }

  const result = systemUser === config.localSystemUser
    ? await createLocalDirectory(parentPath, name)
    : await createDirectoryForSystemUser(systemUser, parentPath, name)
  if ('error' in result) {
    return c.json(result, directoryErrorStatus(result.error))
  }
  logger.info('directory_created', { path: result.path, systemUser })
  return c.json(result, 201)
})

registerFileManagerRoutes(app, {
  getSession: (sessionId) => registry.get(sessionId) ?? getSyntheticChatSession(sessionId),
  getSessionSystemUser: (session) => getSessionSystemUser(session, config.localSystemUser),
  getSshTarget: getSessionSshTarget,
  getSshOptions: sshOptionsForHost,
  staging: createOssStagingStore(),
})

app.get('/api/server-info', (c) => {
  // For 0.0.0.0, detect Tailscale IP for display (already listening on all interfaces).
  // For localhost, only report if we successfully bound to the Tailscale IP.
  const detectedIp = config.hostname === '0.0.0.0' ? getTailscaleIp() : null
  const tsIp = boundTailscaleIp ?? (
    detectedIp && auth.isHostAllowedValue(detectedIp) ? detectedIp : null
  )
  return c.json({
    port: config.port,
    tailscaleIp: tsIp,
    protocol: tlsEnabled ? 'https' : 'http',
  })
})

app.get('/api/subscription-quotas', async (c) => {
  const systemUser = resolveAllowedSystemUser(c.req.query('systemUser'))
  if (!systemUser) {
    return c.json({ error: 'forbidden', message: 'System user is not allowed' }, 403)
  }
  const forceRefresh = c.req.query('refresh') === '1' || c.req.query('refresh') === 'true'
  const isDifferentUser = systemUser !== config.localSystemUser
  const homeDir = isDifferentUser ? path.posix.join('/home', systemUser) : undefined
  const payload = await getSubscriptionQuotas({
    systemUser,
    homeDir,
    forceRefresh,
  })
  return c.json(payload)
})

// Tmux mouse mode setting
app.get('/api/settings/tmux-mouse-mode', (c) => {
  const stored = db.getAppSetting(TMUX_MOUSE_MODE_KEY)
  const enabled = stored === null ? true : stored === 'true'
  return c.json({ enabled })
})

app.put('/api/settings/tmux-mouse-mode', async (c) => {
  let body: { enabled?: unknown }
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Invalid request body' }, 400)
  }

  if (typeof body.enabled !== 'boolean') {
    return c.json({ error: 'enabled must be a boolean' }, 400)
  }

  const previousStored = db.getAppSetting(TMUX_MOUSE_MODE_KEY)
  const previousEnabled = previousStored === null ? true : previousStored === 'true'

  try {
    sessionManager.setMouseMode(body.enabled)
  } catch (error) {
    if (error instanceof TmuxTimeoutError) {
      return c.json({ error: 'Timed out applying tmux mouse mode' }, 504)
    }
    logger.warn('tmux_mouse_mode_update_failed', {
      message: error instanceof Error ? error.message : String(error),
    })
    return c.json({ error: 'Unable to apply tmux mouse mode' }, 500)
  }

  try {
    db.setAppSetting(TMUX_MOUSE_MODE_KEY, String(body.enabled))
  } catch (error) {
    logger.warn('tmux_mouse_mode_persist_failed', {
      message: error instanceof Error ? error.message : String(error),
    })
    try {
      sessionManager.setMouseMode(previousEnabled)
    } catch (rollbackError) {
      logger.warn('tmux_mouse_mode_rollback_failed', {
        message: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
      })
    }
    return c.json({ error: 'Unable to persist tmux mouse mode' }, 500)
  }

  return c.json({ enabled: body.enabled })
})

// Terminal ANSI color setting
app.get('/api/settings/terminal-colors', (c) => {
  return c.json({ enabled: config.terminalColorsEnabled })
})

app.put('/api/settings/terminal-colors', async (c) => {
  let body: { enabled?: unknown }
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Invalid request body' }, 400)
  }

  if (typeof body.enabled !== 'boolean') {
    return c.json({ error: 'enabled must be a boolean' }, 400)
  }

  const previousValue = config.terminalColorsEnabled
  try {
    sessionManager.setTerminalColors(body.enabled)
  } catch (error) {
    if (error instanceof TmuxTimeoutError) {
      return c.json({ error: 'Timed out applying terminal colors' }, 504)
    }
    logger.warn('terminal_colors_update_failed', {
      message: error instanceof Error ? error.message : String(error),
    })
    return c.json({ error: 'Unable to apply terminal colors' }, 500)
  }

  config.terminalColorsEnabled = body.enabled
  try {
    db.setAppSetting(TERMINAL_COLORS_ENABLED_KEY, String(body.enabled))
  } catch (error) {
    config.terminalColorsEnabled = previousValue
    logger.warn('terminal_colors_persist_failed', {
      message: error instanceof Error ? error.message : String(error),
    })
    try {
      sessionManager.setTerminalColors(previousValue)
    } catch (rollbackError) {
      logger.warn('terminal_colors_rollback_failed', {
        message: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
      })
    }
    return c.json({ error: 'Unable to persist terminal colors' }, 500)
  }

  return c.json({ enabled: body.enabled })
})

app.get('/api/settings/prefer-window-name', (c) => {
  return c.json({ enabled: config.preferWindowName })
})

app.put('/api/settings/prefer-window-name', async (c) => {
  let body: { enabled?: unknown }
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Invalid request body' }, 400)
  }

  if (typeof body.enabled !== 'boolean') {
    return c.json({ error: 'enabled must be a boolean' }, 400)
  }

  const previousValue = config.preferWindowName
  config.preferWindowName = body.enabled
  try {
    db.setAppSetting(PREFER_WINDOW_NAME_KEY, String(body.enabled))
  } catch (error) {
    // Same contract as tmux-mouse-mode: never leave the runtime value
    // diverging from what will be restored after a restart.
    config.preferWindowName = previousValue
    logger.warn('prefer_window_name_persist_failed', {
      message: error instanceof Error ? error.message : String(error),
    })
    return c.json({ error: 'Unable to persist prefer window name' }, 500)
  }
  // Connected clients keep their own copy from the open-time server-config
  // message (mobile tab labels read it); rebroadcast so they all converge.
  broadcast({
    type: 'server-config',
    remoteAllowControl: config.remoteAllowControl,
    remoteAllowAttach: config.remoteAllowAttach,
    hostLabel: config.hostLabel,
    preferWindowName: config.preferWindowName,
    clientLogLevel: logLevel,
  })
  // Names are recomputed on refresh; schedule one so the sidebar updates
  // promptly instead of waiting for the next poll tick.
  scheduleEnterRefresh()
  return c.json({ enabled: body.enabled })
})

// History sessions max age setting. The inactive route is kept as a
// compatibility alias for older clients.
const getHistoryMaxAgeHours = (c: Context) => {
  return c.json({ hours: runtimeHistoryMaxAgeHours })
}

const putHistoryMaxAgeHours = async (c: Context) => {
  try {
    const body = await c.req.json()
    const hours = Number(body.hours)
    if (!Number.isFinite(hours) || hours < HISTORY_MAX_AGE_MIN_HOURS || hours > HISTORY_MAX_AGE_MAX_HOURS) {
      return c.json({ error: `hours must be a number between ${HISTORY_MAX_AGE_MIN_HOURS} and ${HISTORY_MAX_AGE_MAX_HOURS}` }, 400)
    }
    runtimeHistoryMaxAgeHours = hours
    db.setAppSetting(HISTORY_MAX_AGE_HOURS_KEY, String(hours))
    // Re-broadcast agent sessions with new max age
    updateDormantAgentSessions()
    return c.json({ hours })
  } catch {
    return c.json({ error: 'Invalid request body' }, 400)
  }
}

app.get('/api/settings/history-max-age-hours', getHistoryMaxAgeHours)
app.put('/api/settings/history-max-age-hours', putHistoryMaxAgeHours)
app.get('/api/settings/inactive-max-age-hours', getHistoryMaxAgeHours)
app.put('/api/settings/inactive-max-age-hours', putHistoryMaxAgeHours)

// Allowed paste-image types; the extension written to /tmp comes from this map,
// never from client-supplied values. Note Bun's multipart parser derives
// File.type from the part filename's extension, not the declared blob type.
const pasteImageExtensionByMime = new Map([
  ['image/gif', 'gif'],
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
])

const macPasteboardSwiftScript = `
import AppKit
import Foundation

let maxBytes = Int(ProcessInfo.processInfo.environment["AGENTBOARD_PASTE_IMAGE_MAX_BYTES"] ?? "") ?? 0
let imageExtensions: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "heic", "tif", "tiff"]

func emit(path: String?, isImage: Bool) {
  let payload: [String: Any?] = ["path": path, "isImage": isImage]
  let data = try! JSONSerialization.data(withJSONObject: payload.compactMapValues { $0 })
  print(String(data: data, encoding: .utf8)!)
}

let pasteboard = NSPasteboard.general
let items = pasteboard.pasteboardItems ?? []

for item in items {
  if let fileURLString = item.string(forType: .fileURL),
     let url = URL(string: fileURLString),
     url.isFileURL {
    let path = url.path
    let lowerExt = url.pathExtension.lowercased()
    let hasImageType = item.types.contains(.png) || item.types.contains(.tiff)
    emit(path: path, isImage: hasImageType || imageExtensions.contains(lowerExt))
    exit(0)
  }
}

for item in items {
  if let data = item.data(forType: .png), data.count > 0, (maxBytes <= 0 || data.count <= maxBytes) {
    let path = NSTemporaryDirectory() + "agentboard-paste-" + UUID().uuidString + ".png"
    try data.write(to: URL(fileURLWithPath: path), options: .atomic)
    emit(path: path, isImage: true)
    exit(0)
  }
}

emit(path: nil, isImage: false)
`

const MAC_PASTEBOARD_TIMEOUT_MS = 10000

function isImageFilePath(filePath: string): boolean {
  return /\.(png|jpe?g|gif|webp|heic|tiff?)$/i.test(filePath)
}

// Image upload endpoint for iOS clipboard paste
app.post('/api/paste-image', async (c) => {
  // Early reject before buffering the multipart body. The header is
  // client-controlled, so image.size below remains the authoritative check.
  const contentLength = Number(c.req.header('content-length'))
  if (Number.isFinite(contentLength) && contentLength > config.pasteImageMaxBytes) {
    return c.json({ error: 'Image too large' }, 413)
  }

  try {
    const formData = await c.req.formData()
    const image = formData.get('image')
    if (!(image instanceof File)) {
      return c.json({ error: 'No image provided' }, 400)
    }
    if (image.size > config.pasteImageMaxBytes) {
      return c.json({ error: 'Image too large' }, 413)
    }
    const ext = pasteImageExtensionByMime.get(image.type)
    if (!ext) {
      return c.json({ error: 'Unsupported image type' }, 415)
    }

    // Generate unique filename in temp directory
    const filename = `paste-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`
    const filepath = `/tmp/${filename}`
    await Bun.write(filepath, image)

    return c.json({ path: filepath })
  } catch (error) {
    return c.json(
      { error: error instanceof Error ? error.message : 'Upload failed' },
      500
    )
  }
})

// Get file path from macOS clipboard (for Finder file copies and screenshot apps).
// Browser paste events can hide AppKit pasteboard types such as public.file-url
// and public.png, so this endpoint reads NSPasteboard directly.
app.get('/api/clipboard-file-path', async (c) => {
  if (process.platform !== 'darwin') {
    return c.json({ path: null, isImage: false })
  }
  try {
    const proc = Bun.spawn(
      ['swift', '-e', macPasteboardSwiftScript],
      {
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: MAC_PASTEBOARD_TIMEOUT_MS,
        env: {
          ...process.env,
          AGENTBOARD_PASTE_IMAGE_MAX_BYTES: String(config.pasteImageMaxBytes),
        },
      }
    )
    const text = await new Response(proc.stdout).text()
    const exitCode = await proc.exited
    if (exitCode === 0) {
      const payload = JSON.parse(text) as { path?: unknown; isImage?: unknown }
      const filePath = typeof payload.path === 'string' ? payload.path : null
      // Verify the file actually exists
      if (filePath?.startsWith('/')) {
        const file = Bun.file(filePath)
        if (await file.exists()) {
          c.header('Cache-Control', 'no-store')
          return c.json({ path: filePath, isImage: payload.isImage === true })
        }
      }
    }

    const fallbackProc = Bun.spawn(
      ['osascript', '-e', 'POSIX path of (the clipboard as «class furl»)'],
      { stdout: 'pipe', stderr: 'pipe', timeout: MAC_PASTEBOARD_TIMEOUT_MS }
    )
    const fallbackText = await new Response(fallbackProc.stdout).text()
    const fallbackExitCode = await fallbackProc.exited
    const fallbackPath = fallbackText.trim()
    if (fallbackExitCode === 0 && fallbackPath.startsWith('/')) {
      const file = Bun.file(fallbackPath)
      if (await file.exists()) {
        c.header('Cache-Control', 'no-store')
        return c.json({ path: fallbackPath, isImage: isImageFilePath(fallbackPath) })
      }
    }

    return c.json({ path: null, isImage: false })
  } catch {
    return c.json({ path: null, isImage: false })
  }
})

const staticDir = process.env.AGENTBOARD_STATIC_DIR || './dist/client'
app.use('/*', serveStatic({ root: staticDir }))

const tlsEnabled = config.tlsCert && config.tlsKey
const tlsOptions = tlsEnabled
  ? { tls: { cert: Bun.file(config.tlsCert), key: Bun.file(config.tlsKey) } }
  : {}

function securityError(message: string, status: 401 | 403 | 421): Response {
  return new Response(message, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'text/plain; charset=utf-8',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
    },
  })
}

type AnyWSData = WSData | PortProxySocketData

function serverFetch(req: Request, server: Server<AnyWSData>) {
  const requestIp =
    typeof server.requestIP === 'function' ? server.requestIP(req) : null

  // Subdomain preview traffic is isolated before host/API routing so a proxied
  // frontend can never reach Agentboard's own /api/* or /ws endpoints.
  if (portForwardProxy.matchRequestHost(req)) {
    return portForwardProxy
      .handleRequest(req, server, requestIp?.address ?? null)
      .then((res) => (res === null ? securityError('Misdirected request', 421) : res)) as Promise<Response>
  }

  const url = new URL(req.url)
  if (!auth.isHostAllowed(req)) {
    return securityError('Misdirected request', 421)
  }

  requestClientKeys.set(req, requestIp?.address ?? 'unknown')

  if (url.pathname === '/api/files/upload') {
    // Uploads stream to disk at any size and may go quiet while the remote
    // write finishes, which can outlast Bun's default 10s idle timeout.
    if (typeof server.timeout === 'function') server.timeout(req, 0)
  } else if (Number(req.headers.get('content-length')) > MAX_REQUEST_BODY_BYTES) {
    return new Response('Request body is too large', { status: 413 })
  }

  if (url.pathname === '/ws/speech') {
    if (!auth.isOriginAllowed(req)) {
      return securityError('WebSocket origin is not allowed', 403)
    }
    const identity = auth.authenticate(req)
    if (!identity.authenticated) {
      return securityError('Authentication required', 401)
    }
    if (server.upgrade(req, { data: speechStream.socketData(identity.sessionId) as unknown as WSData })) {
      return
    }
    return new Response('WebSocket upgrade failed', { status: 400 })
  }

  if (url.pathname === '/ws') {
    if (!auth.isOriginAllowed(req)) {
      return securityError('WebSocket origin is not allowed', 403)
    }
    const identity = auth.authenticate(req)
    if (!identity.authenticated) {
      return securityError('Authentication required', 401)
    }
    const systemUser = resolveAllowedSystemUser(
      url.searchParams.get('systemUser') ?? undefined
    )
    if (!systemUser) {
      return securityError('System user is not allowed', 403)
    }
    const slot = resolveSlotId(url.searchParams.get('slot'))
    if (!slotStore.has(systemUser, slot)) {
      return securityError('Workspace slot is not available', 403)
    }
    if (
      server.upgrade(req, {
        data: createSocketData({
          remoteAddress: requestIp?.address ?? null,
          userAgent: req.headers.get('user-agent')?.slice(0, 200) ?? null,
          authSessionId: identity.sessionId,
          systemUser,
          slot,
        }),
      })
    ) {
      return
    }
    return new Response('WebSocket upgrade failed', { status: 400 })
  }

  return app.fetch(req)
}

// Bun's own body cap is lifted so file uploads can stream at any size;
// serverFetch keeps Bun's former 128 MB default for every other route.
const maxRequestBodySize = Number.MAX_SAFE_INTEGER
const MAX_REQUEST_BODY_BYTES = Math.max(128 * 1024 * 1024, config.pasteImageMaxBytes + 1024 * 1024)

const websocketHandlers = {
  idleTimeout: 40,
  sendPings: true,
  perMessageDeflate: true,
  open(ws: ServerWebSocket<AnyWSData>) {
    if (isPortProxySocketData(ws.data)) {
      portForwardProxy.websocket.open(ws as ServerWebSocket<PortProxySocketData>)
      return
    }
    if (isSpeechSocketData(ws.data)) {
      speechStream.open(ws as unknown as ServerWebSocket<SpeechSocketData>)
      return
    }
    const agentWs = ws as ServerWebSocket<WSData>
    sockets.add(agentWs)
    send(agentWs, {
      type: 'sessions',
      sessions: sessionsForSystemUser(agentWs.data.systemUser, agentWs.data.slot),
    })
    send(agentWs, { type: 'host-status', hosts: hostStatusesForSystemUser(agentWs.data.systemUser) })
    const routedSystemUser = agentWs.data.systemUser !== config.localSystemUser
    send(agentWs, {
      type: 'server-config',
      remoteAllowControl: routedSystemUser || config.remoteAllowControl,
      remoteAllowAttach: routedSystemUser || config.remoteAllowAttach,
      hostLabel: config.hostLabel,
      preferWindowName: config.preferWindowName,
      clientLogLevel: logLevel,
      systemUsers: config.systemUsers,
      systemUser: agentWs.data.systemUser,
      slot: agentWs.data.slot,
    })
    const agentSessions = registry.getAgentSessions()
    const visible = (list: AgentSession[]) =>
      list.filter((session) => socketSeesAgentSession(agentWs, session))
    send(agentWs, {
      type: 'agent-sessions',
      active: visible(agentSessions.active),
      hibernating: visible(agentSessions.hibernating),
      history: visible(agentSessions.history),
    })
    if (latestSystemMetrics) send(agentWs, { type: 'system-metrics', metrics: latestSystemMetrics })
    send(agentWs, { type: 'monitor-hosts', hosts: hostMetricsHub.states() })
    for (const [hostId, metrics] of hostMetricsHub.latest()) send(agentWs, { type: 'host-metrics', hostId, metrics })
    send(agentWs, { type: 'port-forwards', ports: portScannerHub.entries(), config: portForwardConfig })
    hostMetricsHub.setAudience(sockets.size)
    portScannerHub.setAudience(sockets.size)
    if (!routedSystemUser) initializePersistentTerminal(agentWs)
  },
  message(ws: ServerWebSocket<AnyWSData>, message: string | BufferSource) {
    if (isPortProxySocketData(ws.data)) {
      portForwardProxy.websocket.message(ws as ServerWebSocket<PortProxySocketData>, message)
      return
    }
    if (isSpeechSocketData(ws.data)) {
      if (!auth.isSessionValid(ws.data.authSessionId)) {
        ws.close(4401, 'Authentication expired')
        return
      }
      speechStream.message(ws as unknown as ServerWebSocket<SpeechSocketData>, message)
      return
    }
    const agentWs = ws as ServerWebSocket<WSData>
    if (!auth.isSessionValid(agentWs.data.authSessionId)) {
      agentWs.close(4401, 'Authentication expired')
      return
    }
    handleMessage(agentWs, message)
  },
  close(ws: ServerWebSocket<AnyWSData>, code?: number, reason?: string) {
    if (isPortProxySocketData(ws.data)) {
      portForwardProxy.websocket.close(ws as ServerWebSocket<PortProxySocketData>, code, reason)
      return
    }
    if (isSpeechSocketData(ws.data)) {
      speechStream.close(ws as unknown as ServerWebSocket<SpeechSocketData>)
      return
    }
    const agentWs = ws as ServerWebSocket<WSData>
    cleanupTerminals(agentWs)
    for (const channel of takeChannels(agentWs)) cleanupTerminals(channel)
    sockets.delete(agentWs)
    hostMetricsHub.setAudience(sockets.size)
    portScannerHub.setAudience(sockets.size)
  },
}

if (auth.required) {
  setInterval(() => {
    for (const socket of sockets) {
      if (!auth.isSessionValid(socket.data.authSessionId)) {
        socket.close(4401, 'Authentication expired')
      }
    }
  }, 60_000)
}

Bun.serve<AnyWSData>({
  port: config.port,
  hostname: config.hostname,
  ...tlsOptions,
  maxRequestBodySize,
  fetch: serverFetch,
  websocket: websocketHandlers,
})

// When bound to localhost, also listen on the Tailscale interface if available.
// Remote terminal access is only enabled when authentication is configured.
let boundTailscaleIp: string | null = null
if (config.hostname === '127.0.0.1') {
  const detectedIp = getTailscaleIp()
  if (detectedIp && !auth.required) {
    logger.warn('tailscale_bind_skipped', {
      ip: detectedIp,
      reason: 'authentication_required',
    })
  } else if (detectedIp) {
    try {
      auth.addAllowedHost(detectedIp)
      Bun.serve<AnyWSData>({
        port: config.port,
        hostname: detectedIp,
        ...tlsOptions,
        maxRequestBodySize,
        fetch: serverFetch,
        websocket: websocketHandlers,
      })
      boundTailscaleIp = detectedIp
    } catch (error) {
      logger.warn('tailscale_bind_failed', {
        ip: detectedIp,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

const protocol = tlsEnabled ? 'https' : 'http'
const displayHost = config.hostname === '0.0.0.0' ? 'localhost' : config.hostname
logger.info('server_started', {
  url: `${protocol}://${displayHost}:${config.port}`,
  tailscaleUrl: (() => {
    // For 0.0.0.0, detect Tailscale for display only (already listening on all interfaces).
    // For localhost, only show if we successfully bound to the Tailscale IP.
    const detectedIp = config.hostname === '0.0.0.0' ? getTailscaleIp() : null
    const tsIp = boundTailscaleIp ?? (detectedIp && auth.isHostAllowedValue(detectedIp) ? detectedIp : null)
    return tsIp ? `${protocol}://${tsIp}:${config.port}` : null
  })(),
})

if (config.logPollIntervalMs > 0) {
  logPoller.start(config.logPollIntervalMs, config.logWatchMode)
}
void completeStartupVerification()

// Cleanup all terminals on server shutdown
async function cleanupAllTerminals() {
  const disposePromises: Promise<void>[] = []
  for (const ws of [...sockets].flatMap((socket) => [socket, ...channelsOf(socket)])) {
    if (ws.data.terminal) {
      disposePromises.push(ws.data.terminal.dispose())
      ws.data.terminal = null
    }
    ws.data.currentSessionId = null
    ws.data.currentTmuxTarget = null
    ws.data.terminalHost = null
    clearAttachDedup(ws)
  }
  await Promise.allSettled(disposePromises)
  logPoller.stop()
  remotePoller?.stop()
  systemUserPoller?.stop()
  hostMetricsHub.stopAll()
  portScannerHub.stop()
  unsubscribeAcpDaemon?.()
  await acpChatService?.shutdown()
  db.close()
}

process.on('SIGINT', () => {
  void cleanupAllTerminals().finally(() => process.exit(0))
})

process.on('SIGTERM', () => {
  void cleanupAllTerminals().finally(() => process.exit(0))
})

// Diagnostics: `kill -USR2 <pid>` asks every browser to report its visible
// terminal rows; they are logged next to tmux's own view of the pane so
// rendering drift can be told apart from tmux state.
process.on('SIGUSR2', () => {
  for (const ws of sockets) send(ws, { type: 'terminal-debug-dump-request' })
})

async function handleTerminalDebugDump(
  ws: ServerWebSocket<WSData>,
  message: Extract<ClientMessage, { type: 'terminal-debug-dump' }>
) {
  const target = ws.data.currentTmuxTarget
  const session = message.sessionId ? registry.get(message.sessionId) : undefined
  if (!target || !session || getSessionSshTarget(session)) return
  const capture = await readTmuxCapture(['capture-pane', '-p', '-t', target])
  const state = await readTmuxCapture(['display-message', '-p', '-t', target, '#{pane_width}x#{pane_height} #{cursor_x},#{cursor_y} #{pane_in_mode} #{alternate_on}'])
  const tmuxRows = (capture ?? '').split('\n').map((row) => row.trimEnd())
  const mismatched = message.rows
    .map((row, index) => ({ index, browser: row.trimEnd(), tmux: tmuxRows[index] ?? '' }))
    .filter((row) => row.browser !== row.tmux)
  logger.info('terminal_debug_dump', {
    connectionId: ws.data.connectionId,
    sessionId: message.sessionId,
    target,
    browser: `${message.cols}x${message.rows.length} ${message.cursorX},${message.cursorY} ${message.bufferType} webgl=${message.webgl}`,
    tmux: state?.trim(),
    mismatchedCount: mismatched.length,
    mismatched: mismatched.slice(0, 20),
  })
}

/** Clear attach dedup state so a new/replacement proxy doesn't inherit stale history. */
function clearAttachDedup(ws: ServerWebSocket<WSData>) {
  ws.data.lastAttachKey = null
  ws.data.lastAttachTs = 0
}

/**
 * Run a tmux command without blocking the event loop; returns stdout, or null
 * on failure/timeout. Use this (never Bun.spawnSync) on per-interaction and
 * polled paths — copy-mode status, scrollback, attach. On a
 * loaded host each tmux exec takes 150-300ms, and a synchronous call stalls
 * terminal input/output for every connected client for that long.
 * spawnCapture keeps it off the JS thread and kills a hung tmux.
 */
async function readTmuxCapture(tmuxArgs: string[]): Promise<string | null> {
  try {
    const result = await spawnCapture(['tmux', ...withTmuxUtf8Flag(tmuxArgs)], {
      stderr: 'ignore',
      timeoutMs: config.tmuxTimeoutMs,
      killSignal: 'SIGKILL',
    })
    if (result.timedOut || result.exitCode !== 0) return null
    return result.stdout
  } catch {
    return null
  }
}

function cleanupTerminals(ws: ServerWebSocket<WSData>) {
  if (ws.data.terminal) {
    void ws.data.terminal.dispose()
    ws.data.terminal = null
  }
  ws.data.currentSessionId = null
  ws.data.currentTmuxTarget = null
  ws.data.terminalHost = null
  clearAttachDedup(ws)
}

function broadcast(message: ServerMessage) {
  if (message.type === 'sessions') {
    for (const session of message.sessions) {
      sessionOwnerById.set(session.id, sessionOwnerScope(session))
    }
  } else if (message.type === 'session-update' || message.type === 'session-created') {
    sessionOwnerById.set(message.session.id, sessionOwnerScope(message.session))
  }

  for (const socket of sockets) {
    let scoped: ServerMessage | null = message
    switch (message.type) {
      case 'sessions':
        scoped = {
          type: 'sessions',
          sessions: message.sessions.filter((session) => canSocketAccessSession(socket, session)),
        }
        break
      case 'session-update':
      case 'session-created':
        if (!canSocketAccessSession(socket, message.session)) scoped = null
        break
      case 'session-removed':
        if (
          sessionOwnerById.get(message.sessionId) !==
          sessionScopeKey(socket.data.systemUser, socket.data.slot)
        ) {
          scoped = null
        }
        break
      case 'agent-notification':
      case 'chat-status':
        if (
          message.systemUser !== socket.data.systemUser ||
          resolveSlotId(message.slot) !== socket.data.slot
        ) {
          scoped = null
        }
        break
      case 'host-status':
        scoped = {
          type: 'host-status',
          hosts: hostStatusesForSystemUser(socket.data.systemUser),
        }
        break
      case 'agent-sessions':
        scoped = {
          type: 'agent-sessions',
          active: message.active.filter((session) => socketSeesAgentSession(socket, session)),
          hibernating: message.hibernating.filter((session) => socketSeesAgentSession(socket, session)),
          history: message.history.filter((session) => socketSeesAgentSession(socket, session)),
        }
        break
      case 'agent-sessions-active':
        scoped = {
          type: 'agent-sessions-active',
          active: message.active.filter((session) => socketSeesAgentSession(socket, session)),
        }
        break
      case 'session-orphaned':
      case 'session-activated':
        if (!socketSeesAgentSession(socket, message.session)) scoped = null
        break
      case 'server-config': {
        const routedSystemUser = socket.data.systemUser !== config.localSystemUser
        scoped = {
          ...message,
          remoteAllowControl: routedSystemUser || message.remoteAllowControl,
          remoteAllowAttach: routedSystemUser || message.remoteAllowAttach,
          systemUsers: config.systemUsers,
          systemUser: socket.data.systemUser,
          slot: socket.data.slot,
        }
        break
      }
    }
    if (scoped) socket.send(JSON.stringify(scoped))
  }

  if (message.type === 'session-removed') {
    sessionOwnerById.delete(message.sessionId)
  }
}

function send(ws: ServerWebSocket<WSData>, message: ServerMessage) {
  ws.send(JSON.stringify(message))
}

function fireAndForget(promise: Promise<unknown>, context: string): void {
  promise.catch((err) => {
    logger.error('unhandled_async_error', {
      context,
      error: err instanceof Error ? err.message : String(err),
    })
  })
}

function handleMessage(
  socket: ServerWebSocket<WSData>,
  rawMessage: string | BufferSource
) {
  const text =
    typeof rawMessage === 'string'
      ? rawMessage
      : new TextDecoder().decode(rawMessage)

  let envelope: ClientEnvelope
  try {
    envelope = JSON.parse(text) as ClientEnvelope
  } catch {
    send(socket, { type: 'error', message: 'Invalid message payload' })
    return
  }

  // Heartbeats keep the real connection alive; a pane leaving frees its terminal.
  if (envelope.type === 'ping') {
    send(socket, envelope.seq != null ? { type: 'pong', seq: envelope.seq } : { type: 'pong' })
    return
  }
  if (envelope.type === 'terminal-channel-close') {
    const closed = isChannelName(envelope.channel) ? closeChannel(socket, envelope.channel) : null
    if (closed) cleanupTerminals(closed)
    return
  }
  const { channel, ...message } = envelope
  const ws = terminalTarget(socket, channel)
  if (!ws) {
    send(socket, { type: 'error', message: 'Too many terminal panes on this connection' })
    return
  }

  if ('sessionId' in message && typeof message.sessionId === 'string') {
    const scopedSession = registry.get(message.sessionId)
    if (scopedSession && !canSocketAccessSession(ws, scopedSession)) {
      send(ws, { type: 'error', message: 'Session is not available for the selected server user' })
      return
    }
  }

  if (
    ws.data.systemUser !== config.localSystemUser &&
    (message.type === 'session-wake' ||
      message.type === 'session-hibernate' ||
      message.type === 'session-move-to-history')
  ) {
    send(ws, { type: 'error', message: 'Session history is not available for this server user' })
    return
  }

  if (
    message.type === 'session-wake' ||
    message.type === 'session-hibernate' ||
    message.type === 'session-move-to-history'
  ) {
    const record = db.getSessionById(message.sessionId)
    if (record && agentSessionSlot(record) !== ws.data.slot) {
      send(ws, { type: 'error', message: 'Session belongs to another workspace slot' })
      return
    }
  }

  switch (message.type) {
    case 'session-refresh':
      refreshSessions()
      return
    case 'session-create':
      if (ws.data.systemUser !== config.localSystemUser) {
        if (message.host) {
          send(ws, { type: 'error', message: 'Remote host selection is not available for this server user' })
          return
        }
        const sshTarget = getSystemUserSshTarget(ws.data.systemUser)
        fireAndForget(
          handleRemoteCreate(
            sshTarget,
            message.projectPath,
            message.name,
            message.command,
            ws,
            ws.data.systemUser
          ),
          'handleSystemUserCreate'
        )
      } else if (message.host) {
        fireAndForget(handleRemoteCreate(message.host, message.projectPath, message.name, message.command, ws), 'handleRemoteCreate')
      } else {
        try {
          const created = stampLocalSession(sessionManager.createWindow(
            message.projectPath,
            message.name,
            message.command,
            { slot: ws.data.slot }
          ))
          // Add session to registry immediately so terminal can attach
          refreshGeneration++
          const currentSessions = registry.getAll()
          registry.replaceSessions([created, ...currentSessions])
          refreshSessions()
          send(ws, { type: 'session-created', session: created })
        } catch (error) {
          send(ws, {
            type: 'error',
            message:
              error instanceof Error ? error.message : 'Unable to create session',
          })
        }
      }
      return
    case 'session-kill':
      fireAndForget(handleKill(message.sessionId, ws, message.source), 'handleKill')
      return
    case 'session-rename':
      fireAndForget(handleRename(message.sessionId, message.newName, ws), 'handleRename')
      return
    case 'session-move-slot':
      fireAndForget(handleMoveSlot(message.sessionId, message.slot, ws), 'handleMoveSlot')
      return
	    case 'terminal-attach':
	      ws.data.terminalAttachSeq += 1
	      fireAndForget(attachTerminalPersistent(ws, message, ws.data.terminalAttachSeq), 'attachTerminalPersistent')
	      return
	    case 'session-peek':
      fireAndForget(handleSessionPeek(ws, message.sessionId, message.knownHash), 'handleSessionPeek')
      return
    case 'session-quick-reply':
      fireAndForget(handleSessionQuickReply(ws, message.sessionId, message.action), 'handleSessionQuickReply')
      return
    case 'terminal-detach':
	      detachTerminalPersistent(ws, message.sessionId)
	      return
    case 'terminal-input':
      if (message.exitCopyMode) {
        fireAndForget(
          handleTerminalInputAfterCopyMode(
            ws,
            message.sessionId,
            message.data
          ),
          'handleTerminalInputAfterCopyMode'
        )
      } else {
        handleTerminalInputPersistent(ws, message.sessionId, message.data)
      }
      return
    case 'terminal-paste':
      if (message.exitCopyMode) {
        fireAndForget(
          handleTerminalPasteAfterCopyMode(
            ws,
            message.sessionId,
            message.data
          ),
          'handleTerminalPasteAfterCopyMode'
        )
      } else {
        handleTerminalPastePersistent(ws, message.sessionId, message.data)
      }
      return
    case 'terminal-resize':
      handleTerminalResizePersistent(
        ws,
        message.sessionId,
        message.cols,
        message.rows
      )
      return
    case 'tmux-cancel-copy-mode':
      // Exit tmux copy-mode when user starts typing after scrolling
      fireAndForget(handleCancelCopyMode(message.sessionId, ws), 'handleCancelCopyMode')
      return
    case 'tmux-check-copy-mode':
      fireAndForget(handleCheckCopyMode(message.sessionId, ws), 'handleCheckCopyMode')
      return
    case 'terminal-debug-dump':
      fireAndForget(handleTerminalDebugDump(ws, message), 'handleTerminalDebugDump')
      return
    case 'tmux-scroll-to':
      queueScrollback(message.sessionId, message.position, ws)
      return
    case 'tmux-capture-text':
      fireAndForget(handleCaptureText(message.sessionId, ws), 'handleCaptureText')
      return
    case 'session-wake':
      handleSessionWake(message, (reply) => send(ws, reply))
      return
    case 'session-hibernate':
      handleSessionHibernate(message.sessionId, ws)
      return
    case 'session-move-to-history':
      handleMoveToHistory(message.sessionId, ws)
      return
    default:
      send(ws, { type: 'error', message: 'Unknown message type' })
  }
}

function resolveCopyModeTarget(
  sessionId: string,
  ws: ServerWebSocket<WSData>,
  session: Session
): string {
  if (ws.data.currentSessionId === sessionId && ws.data.currentTmuxTarget) {
    return ws.data.currentTmuxTarget
  }
  return session.tmuxWindow
}

async function handleRemoteCreate(
  host: string,
  projectPath: string,
  name: string | undefined,
  command: string | undefined,
  ws: ServerWebSocket<WSData>,
  systemUser?: string
) {
  const routedSystemUser = Boolean(
    systemUser &&
    systemUser === ws.data.systemUser &&
    systemUser !== config.localSystemUser &&
    config.systemUsers.includes(systemUser)
  )
  if (!routedSystemUser && !config.remoteAllowControl) {
    send(ws, { type: 'error', message: 'Remote session creation is disabled' })
    return
  }
  if (!routedSystemUser && !isValidHostname(host)) {
    send(ws, { type: 'error', message: 'Invalid hostname' })
    return
  }
  if (!routedSystemUser && !config.remoteHosts.includes(host)) {
    send(ws, { type: 'error', message: 'Host is not in the configured remote hosts list' })
    return
  }
  let trimmedPath = projectPath.trim()
  if (!trimmedPath) {
    send(ws, { type: 'error', message: 'Project path is required' })
    return
  }
  // Path must be absolute and not contain control characters
  const isRoutedHomePath = routedSystemUser && (
    trimmedPath === '~' || trimmedPath.startsWith('~/')
  )
  if (!trimmedPath.startsWith('/') && !isRoutedHomePath) {
    send(ws, { type: 'error', message: 'Project path must be an absolute path (starting with /)' })
    return
  }
  if (trimmedPath.includes('\n') || trimmedPath.includes('\r') || trimmedPath.includes('\0')) {
    send(ws, { type: 'error', message: 'Project path contains invalid characters' })
    return
  }

  // Validate name format if provided (same rules as rename)
  const requestedName = name ? normalizeSessionName(name) : ''
  const windowName = requestedName || generateSessionName()
  if (requestedName && !isValidSessionName(windowName)) {
    send(ws, { type: 'error', message: SESSION_NAME_ERROR })
    return
  }

  try {
    if (routedSystemUser) {
      const resolveResult = await runRemoteSsh(
        host,
        `python3 -c ${shellQuote(REMOTE_SYSTEM_USER_PATH_RESOLVE_SCRIPT)} ${shellQuote(trimmedPath)}`,
        systemUser
      )
      const resolvedPath = resolveResult.exitCode === 0
        ? parseResolvedSystemUserPath(resolveResult.stdout)
        : null
      if (!resolvedPath) {
        send(ws, { type: 'error', message: `Unable to resolve home directory for ${systemUser}` })
        return
      }
      if (
        !resolvedPath.withinHome ||
        !isPathWithinHome(resolvedPath.home, resolvedPath.path)
      ) {
        send(ws, {
          type: 'error',
          message: `Project path must stay within ${resolvedPath.home}`,
        })
        return
      }
      trimmedPath = resolvedPath.path
    }

    // Validate path exists on remote host
    const testResult = await runRemoteSsh(host, `test -d ${shellQuote(trimmedPath)}`, systemUser)
    if (testResult.exitCode !== 0) {
      send(ws, { type: 'error', message: `Directory does not exist on ${host}: ${trimmedPath}` })
      return
    }

    // Check if tmux session already exists on remote
    const tmuxSession = config.tmuxSession
    const hasSessionResult = await runRemoteTmux(host, ['has-session', '-t', tmuxSession], systemUser)
    const sessionExists = hasSessionResult.exitCode === 0

    const windowCommand = normalizeSessionCreateCommand(
      normalizePaneStartCommand(command?.trim() || '')
    )
    const retainedWindowCommand = keepShellAfterSessionCommand(windowCommand)
    // Wrap in interactive login shell so .bashrc PATH is available
    // (non-interactive shells skip .bashrc due to [ -z "$PS1" ] && return guard).
    // Fall back to raw command on systems without bash (e.g. Alpine).
    const bashCheck = await runRemoteSsh(host, 'command -v bash', systemUser)
    const wrappedCommand = bashCheck.exitCode === 0
      ? `bash -lic ${shellQuote(retainedWindowCommand)}`
      : retainedWindowCommand
    let createResult: { exitCode: number; stdout: string; stderr: string }

    // Launch with Claude Code fullscreen ("no-flicker") rendering enabled so its
    // mouse features work in the browser terminal. The login shell inherits the env.
    const noFlickerEnv = config.claudeNoFlicker ? ['-e', 'CLAUDE_CODE_NO_FLICKER=1'] : []

    if (sessionExists) {
      // Session exists — add a new window to it
      createResult = await runRemoteTmux(host, [
        'new-window', '-P',
        ...noFlickerEnv,
        '-F', buildTmuxFormat(['#{window_index}', '#{window_id}']),
        '-t', `${tmuxSession}:`, '-n', windowName, '-c', trimmedPath, wrappedCommand,
      ], systemUser)
    } else {
      // Session doesn't exist — create it with the desired window directly
      // (avoids an orphan window 0 from a separate new-session call)
      createResult = await runRemoteTmux(host, [
        'new-session', '-d', '-P',
        ...noFlickerEnv,
        '-F', buildTmuxFormat(['#{window_index}', '#{window_id}']),
        '-s', tmuxSession, '-n', windowName, '-c', trimmedPath, wrappedCommand,
      ], systemUser)
    }
    if (createResult.exitCode !== 0) {
      const stderr = createResult.stderr?.trim() ?? 'Unknown error'
      send(ws, { type: 'error', message: `Failed to create remote window: ${stderr}` })
      return
    }

    // Parse window info from -P output (e.g. "3\t@5")
    const printOutput = createResult.stdout?.trim() ?? ''
    const parts = splitTmuxFields(printOutput, 2)
    const now = Date.now()

    if (!parts || !parts[0]) {
      send(ws, { type: 'error', message: 'Failed to verify remote session creation' })
      return
    }

    const windowIndex = parts[0].trim()
    const windowId = (parts[1] ?? '').trim()
    const stableTarget = windowId || windowIndex

    // Verify the window actually persists. When adding a new window to an existing session,
    // `tmux has-session -t <session>` can still succeed even if the new window exited
    // immediately (and was cleaned up by tmux).
    const verifyResult = await runRemoteTmux(host, ['has-session', '-t', `${tmuxSession}:${stableTarget}`], systemUser)
    if (verifyResult.exitCode !== 0) {
      logger.warn('remote_window_exited_immediately', {
        host,
        tmuxSession,
        windowName,
        windowIndex,
        windowId: windowId || undefined,
        stableTarget,
        command: windowCommand,
        wrappedCommand,
      })
      send(ws, {
        type: 'error',
        message: `Remote window exited immediately on ${host} — command "${windowCommand}" may have failed`,
      })
      return
    }
    const slot = ws.data.slot
    if (slot !== DEFAULT_SLOT_ID) {
      const tagResult = await runRemoteTmux(host, [
        'set-option', '-w', '-t', `${tmuxSession}:${stableTarget}`, SLOT_WINDOW_OPTION, slot,
      ], systemUser)
      if (tagResult.exitCode !== 0) {
        // An untagged window would leak into the default slot; remove it.
        await runRemoteTmux(host, ['kill-window', '-t', `${tmuxSession}:${stableTarget}`], systemUser)
        send(ws, { type: 'error', message: 'Failed to assign the remote window to this workspace slot' })
        return
      }
    }
    const id = buildRemoteSessionId(host, tmuxSession, windowIndex, windowId)
    const createdSession: Session = {
      id,
      name: windowName,
      tmuxWindow: `${tmuxSession}:${stableTarget}`,
      projectPath: trimmedPath,
      status: 'unknown',
      lastActivity: new Date(now).toISOString(),
      createdAt: new Date(now).toISOString(),
      source: 'managed',
      host: routedSystemUser ? localHostLabel : host,
      remote: true,
      systemUser: systemUser ?? config.localSystemUser,
      command: windowCommand,
      slot: slot === DEFAULT_SLOT_ID ? undefined : slot,
    }

    protectedRemoteSessionIds.set(createdSession.id, now)

    // Add to registry so it appears immediately
    const currentSessions = registry.getAll()
    registry.replaceSessions([createdSession, ...currentSessions])
    send(ws, { type: 'session-created', session: createdSession })
  } catch (error) {
    send(ws, {
      type: 'error',
      message: error instanceof Error ? error.message : 'Unable to create remote session',
    })
  }
}

const PEEK_SCROLLBACK_LINES = 1000

async function handleSessionPeek(ws: ServerWebSocket<WSData>, sessionId: string, knownHash?: string) {
  const session = registry.get(sessionId)
  if (!session || !canSocketAccessSession(ws, session) || !canAttachSession(session)) return
  if (!isValidTmuxTarget(session.tmuxWindow)) return
  const args = ['capture-pane', '-t', session.tmuxWindow, '-p', '-J', '-e', '-S', `-${PEEK_SCROLLBACK_LINES}`]
  const sshTarget = getSessionSshTarget(session)
  const text = sshTarget
    ? (await runRemoteTmux(sshTarget, args, session.systemUser)).stdout
    : await readTmuxCapture(args)
  if (text === null) return
  // Polled every second, so an unchanged screen costs nothing to resend.
  const hash = String(Bun.hash(text))
  if (hash !== knownHash) send(ws, { type: 'session-peek-result', sessionId, text, hash })
}

async function handleSessionQuickReply(
  ws: ServerWebSocket<WSData>,
  sessionId: string,
  action: QuickReplyAction
) {
  const session = registry.get(sessionId)
  if (!session || !canSocketAccessSession(ws, session) || !canControlSession(session)) {
    send(ws, { type: 'error', message: 'Session is not available' })
    return
  }
  const key = quickReplyKey(session.agentType, action)
  const target = session.tmuxWindow
  if (!key || session.status !== 'permission' || !isValidTmuxTarget(target)) {
    send(ws, { type: 'error', message: 'This session is not waiting for approval' })
    return
  }
  const sshTarget = getSessionSshTarget(session)
  const runTmux = async (args: string[]) =>
    sshTarget
      ? (await runRemoteTmux(sshTarget, args, session.systemUser)).stdout
      : await readTmuxCapture(args)
  // Status can lag the pane; never send a key unless the prompt is on screen.
  const pane = await runTmux(['capture-pane', '-t', target, '-p', '-J'])
  if (!isApprovalPromptText(pane)) {
    send(ws, { type: 'error', message: 'The approval prompt is no longer on screen' })
    return
  }
  await runTmux(['send-keys', '-t', target, key])
}

async function handleCancelCopyMode(sessionId: string, ws: ServerWebSocket<WSData>) {
  const session = registry.get(sessionId)
  if (!session) return
  if (!canAttachSession(session)) return

  try {
    // Exit tmux copy-mode quietly.
    const target = resolveCopyModeTarget(sessionId, ws, session)
    const sshTarget = getSessionSshTarget(session)
    if (sshTarget) {
      await runRemoteTmux(
        sshTarget,
        ['send-keys', '-X', '-t', target, 'cancel'],
        session.systemUser
      )
    } else {
      await readTmuxCapture(['send-keys', '-X', '-t', target, 'cancel'])
    }
  } catch {
    // Ignore errors - copy-mode may not be active
  }
}

const scrollbackQueues = new WeakMap<ServerWebSocket<WSData>, Promise<void>>()

function queueScrollback(sessionId: string, position: number, ws: ServerWebSocket<WSData>) {
  const previous = scrollbackQueues.get(ws) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(async () => {
    if (ws.data.currentSessionId !== sessionId) return
    const session = registry.get(sessionId)
    if (!session || !canAttachSession(session)) return
    const target = resolveCopyModeTarget(sessionId, ws, session)
    const args = scrollbackCommands(target, position)
    if (!args) return
    const sshTarget = getSessionSshTarget(session)
    if (sshTarget) {
      await runRemoteTmux(sshTarget, args, session.systemUser)
    } else {
      await readTmuxCapture(args)
    }
    if (ws.data.currentSessionId === sessionId) await handleCheckCopyMode(sessionId, ws)
  })
  scrollbackQueues.set(ws, next)
  fireAndForget(next, 'scrollback')
}

async function handleCheckCopyMode(sessionId: string, ws: ServerWebSocket<WSData>) {
  const session = registry.get(sessionId)
  if (!session) return
  if (!canAttachSession(session)) return

  try {
    const target = resolveCopyModeTarget(sessionId, ws, session)
    // Query tmux for pane copy-mode status plus fullscreen-app detection:
    //   pane_in_mode  -> tmux copy-mode active
    //   alternate_on  -> pane on the alternate screen buffer
    //   mouse_any_flag-> the in-pane app requested mouse tracking (owns the mouse)
    const fmt = '#{pane_in_mode},#{alternate_on},#{mouse_any_flag},#{history_size},#{scroll_position},#{pane_height}'
    let output: string
    const sshTarget = getSessionSshTarget(session)
    if (sshTarget) {
      const result = await runRemoteTmux(
        sshTarget,
        ['display-message', '-p', '-t', target, fmt],
        session.systemUser
      )
      output = result.stdout?.trim() ?? ''
    } else {
      output = (await readTmuxCapture(['display-message', '-p', '-t', target, fmt]))?.trim() ?? ''
    }
    const [inCopyModeField, altScreenField, appMouseField] = output.split(',')
    const inCopyMode = inCopyModeField === '1'
    const altScreen = altScreenField === '1'
    const appMouse = appMouseField === '1'
    send(ws, { type: 'tmux-copy-mode-status', sessionId, inCopyMode, altScreen, appMouse, ...parseScrollback(output.split(',')) })
  } catch {
    // On error, assume not in copy mode and no fullscreen app
    send(ws, { type: 'tmux-copy-mode-status', sessionId, inCopyMode: false, altScreen: false, appMouse: false })
  }
}

// Lines of tmux scrollback included in a select-text capture.
const CAPTURE_TEXT_HISTORY_LINES = 5000

async function handleCaptureText(sessionId: string, ws: ServerWebSocket<WSData>) {
  const session = registry.get(sessionId)
  if (!session || !canAttachSession(session)) {
    send(ws, { type: 'terminal-text', sessionId, ok: false })
    return
  }

  try {
    const target = resolveCopyModeTarget(sessionId, ws, session)
    // -J joins soft-wrapped rows so copied text matches what the app printed.
    const args = ['capture-pane', '-p', '-J', '-t', target, '-S', `-${CAPTURE_TEXT_HISTORY_LINES}`]
    let output: string | null
    const sshTarget = getSessionSshTarget(session)
    if (sshTarget) {
      const result = await runRemoteTmux(sshTarget, args, session.systemUser)
      output = result.exitCode === 0 ? result.stdout ?? '' : null
    } else {
      output = await readTmuxCapture(args)
    }
    if (output === null) {
      send(ws, { type: 'terminal-text', sessionId, ok: false })
      return
    }
    send(ws, { type: 'terminal-text', sessionId, ok: true, text: output })
  } catch {
    send(ws, { type: 'terminal-text', sessionId, ok: false })
  }
}

function restorePinnedState(previousPinnedState: Map<string, boolean>) {
  for (const [agentSessionId, isPinned] of previousPinnedState) {
    try {
      db.updateSession(agentSessionId, { isPinned })
    } catch {
      // Best effort rollback; the original failure remains the primary error.
    }
  }
}

const SESSION_KILL_SOURCES: readonly SessionKillSource[] = [
  'keyboard_shortcut',
  'session_list_context_menu',
  'terminal_confirm_modal',
  'unknown',
]

function normalizeSessionKillSource(source: unknown): SessionKillSource {
  if (
    typeof source === 'string' &&
    (SESSION_KILL_SOURCES as readonly string[]).includes(source)
  ) {
    return source as SessionKillSource
  }
  return 'unknown'
}

function getKillAuditFields(
  ws: ServerWebSocket<WSData>,
  requestedSessionId: string,
  killSource: SessionKillSource,
  session?: Session,
) {
  return {
    requestedSessionId,
    killSource,
    connectionId: ws.data.connectionId,
    remoteAddress: ws.data.remoteAddress ?? ws.remoteAddress ?? null,
    userAgent: ws.data.userAgent,
    sessionFound: Boolean(session),
    sessionId: session?.id ?? null,
    tmuxWindow: session?.tmuxWindow ?? null,
    name: session?.name ?? null,
    projectPath: session?.projectPath ?? null,
    agentSessionId: session?.agentSessionId ?? null,
    agentSessionIds: null as string[] | null,
    agentSessionName: session?.agentSessionName ?? null,
    agentType: session?.agentType ?? null,
    sessionSource: session?.source ?? null,
    host: session?.host ?? null,
    remote: session?.remote ?? null,
  }
}

function sendKillFailed(
  ws: ServerWebSocket<WSData>,
  sessionId: string,
  message: string,
  auditFields: ReturnType<typeof getKillAuditFields>,
  startedAt: number,
  reason: string,
) {
  logger.warn('session_kill_failed', {
    ...auditFields,
    reason,
    error: message,
    durationMs: Date.now() - startedAt,
  })
  send(ws, { type: 'kill-failed', sessionId, message })
}

function canKillExternalLocalSession(tmuxWindow: string): boolean {
  if (config.allowKillExternal) return true

  const separatorIndex = tmuxWindow.indexOf(':')
  const sessionName = separatorIndex >= 0
    ? tmuxWindow.slice(0, separatorIndex)
    : tmuxWindow
  return config.allowKillExternalPrefixes.some((prefix) =>
    sessionName.startsWith(prefix)
  )
}

async function handleKill(
  sessionId: string,
  ws: ServerWebSocket<WSData>,
  source?: SessionKillSource,
) {
  const startedAt = Date.now()
  const killSource = normalizeSessionKillSource(source)
  const session = registry.get(sessionId)
  let auditFields = getKillAuditFields(ws, sessionId, killSource, session)
  logger.info('session_kill_requested', auditFields)

  if (!session) {
    sendKillFailed(ws, sessionId, 'Session not found', auditFields, startedAt, 'not_found')
    return
  }
  if (session.remote && !canControlSession(session)) {
    sendKillFailed(
      ws,
      sessionId,
      'Remote sessions are read-only',
      auditFields,
      startedAt,
      'remote_read_only',
    )
    return
  }
  const sessionSshTarget = getSessionSshTarget(session)
  if (session.remote && canControlSession(session) && sessionSshTarget) {
    if (
      session.source !== 'managed' &&
      !(isSystemUserRoutedSession(session) && canKillExternalLocalSession(session.tmuxWindow))
    ) {
      sendKillFailed(
        ws,
        sessionId,
        'Cannot kill external remote sessions',
        auditFields,
        startedAt,
        'external_remote_session',
      )
      return
    }
    try {
      const result = await runRemoteTmux(
        sessionSshTarget,
        ['kill-window', '-t', session.tmuxWindow],
        session.systemUser
      )
      if (result.exitCode !== 0) {
        const stderr = result.stderr?.trim() ?? 'Unknown error'
        sendKillFailed(ws, sessionId, stderr, auditFields, startedAt, 'remote_kill_failed')
        return
      }
      remoteSessionNameOverrides.delete(sessionId)
      remoteSessionTombstones.set(sessionId, Date.now())
      const remaining = registry.getAll().filter((item) => item.id !== sessionId)
      registry.replaceSessions(remaining)
      logger.info('session_kill_completed', {
        ...auditFields,
        durationMs: Date.now() - startedAt,
      })
    } catch (error) {
      sendKillFailed(
        ws,
        sessionId,
        error instanceof Error ? error.message : 'Unable to kill remote session',
        auditFields,
        startedAt,
        'remote_kill_exception',
      )
    }
    return
  }
  if (
    session.source !== 'managed' &&
    !canKillExternalLocalSession(session.tmuxWindow)
  ) {
    sendKillFailed(
      ws,
      sessionId,
      'Cannot kill external sessions',
      auditFields,
      startedAt,
      'external_session',
    )
    return
  }

  const recordByWindow = db.getSessionByWindow(session.tmuxWindow)
  const agentSessionIds = new Set<string>()
  if (session.agentSessionId?.trim()) {
    agentSessionIds.add(session.agentSessionId.trim())
  }
  if (recordByWindow) {
    agentSessionIds.add(recordByWindow.sessionId)
  }
  auditFields = {
    ...auditFields,
    agentSessionIds: Array.from(agentSessionIds),
  }
  const previousPinnedState = new Map<string, boolean>()

  try {
    for (const agentSessionId of agentSessionIds) {
      const current = db.getSessionById(agentSessionId)
      if (!current) continue
      previousPinnedState.set(agentSessionId, current.isPinned)
      const updated = db.updateSession(agentSessionId, { isPinned: false })
      if (!updated) {
        throw new Error('Failed to clear hibernation marker')
      }
    }
  } catch (error) {
    restorePinnedState(previousPinnedState)
    sendKillFailed(
      ws,
      sessionId,
      error instanceof Error ? error.message : 'Unable to prepare session kill',
      auditFields,
      startedAt,
      'prepare_failed',
    )
    return
  }

  try {
    sessionManager.killWindow(session.tmuxWindow)
  } catch (error) {
    restorePinnedState(previousPinnedState)
    sendKillFailed(
      ws,
      sessionId,
      error instanceof Error ? error.message : 'Unable to kill session',
      auditFields,
      startedAt,
      'kill_failed',
    )
    return
  }

  // Bump generation so any in-flight refresh discards its stale result
  refreshGeneration++
  const orphaned = new Map<string, AgentSession>()
  for (const agentSessionId of agentSessionIds) {
    try {
      const orphanedSession = db.updateSession(agentSessionId, {
        currentWindow: null,
        isPinned: false,
      })
      if (orphanedSession) {
        orphaned.set(agentSessionId, toSlottedAgentSession(orphanedSession))
      }
    } catch (error) {
      logger.error('session_kill_orphan_update_failed', {
        sessionId: agentSessionId,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  if (orphaned.size > 0) {
    updateDormantAgentSessions()
    for (const orphanedSession of orphaned.values()) {
      broadcast({ type: 'session-orphaned', session: orphanedSession })
    }
  }
  const remaining = registry.getAll().filter((item) => item.id !== sessionId)
  registry.replaceSessions(remaining)
  logger.info('session_kill_completed', {
    ...auditFields,
    durationMs: Date.now() - startedAt,
  })
  // Don't call refreshSessions() here — the registry is already updated
  // synchronously.  An async refresh would race with the tmux process
  // dying and could re-add the killed window to the registry before the
  // process exits, causing stale broadcasts that resurrect the session
  // on the client.  The periodic refresh handles reconciliation.
}

function slotOverrideValue(slot: string): string | undefined {
  return slot === DEFAULT_SLOT_ID ? undefined : slot
}

async function handleMoveSlot(
  sessionId: string,
  slot: string,
  ws: ServerWebSocket<WSData>
) {
  const session = registry.get(sessionId)
  if (!session) {
    send(ws, { type: 'error', message: 'Session not found' })
    return
  }
  if (!isValidSlotId(slot) || !slotStore.has(ws.data.systemUser, slot)) {
    send(ws, { type: 'error', message: 'Workspace slot is not available' })
    return
  }
  if (getSessionSlotId(session) === slot) return
  if (session.remote && !canControlSession(session)) {
    send(ws, { type: 'error', message: 'Remote sessions are read-only' })
    return
  }

  try {
    const sshTarget = getSessionSshTarget(session)
    if (session.remote && sshTarget) {
      const result = await runRemoteTmux(
        sshTarget,
        slotWindowOptionArgs(session.tmuxWindow, slot),
        session.systemUser
      )
      if (result.exitCode !== 0) {
        send(ws, { type: 'error', message: result.stderr?.trim() || 'Unable to move session' })
        return
      }
      remoteSessionSlotOverrides.set(sessionId, { slot, setAt: Date.now() })
    } else {
      sessionManager.setWindowSlot(session.tmuxWindow, slot)
    }
  } catch (error) {
    send(ws, {
      type: 'error',
      message: error instanceof Error ? error.message : 'Unable to move session',
    })
    return
  }

  // Keep the log's history with the window it now belongs to.
  // Agent logs are only tracked for local windows.
  const record = session.remote ? null : db.getSessionByWindow(session.tmuxWindow)
  if (record) db.updateSession(record.sessionId, { slot: slotOverrideValue(slot) ?? null })
  refreshGeneration++
  registry.replaceSessions(
    registry.getAll().map((item) =>
      item.id === sessionId ? { ...item, slot: slotOverrideValue(slot) } : item
    )
  )
  updateActiveAgentSessions()
  logger.info('session_moved_slot', {
    sessionId,
    systemUser: ws.data.systemUser,
    fromSlot: getSessionSlotId(session),
    toSlot: slot,
  })
}

async function handleRename(
  sessionId: string,
  newName: string,
  ws: ServerWebSocket<WSData>
) {
  let session = registry.get(sessionId)
  if (!session) {
    refreshSessionsSync() // Use sync for inline operations needing immediate results
    session = registry.get(sessionId)
    if (!session) {
      const record = db.getSessionById(sessionId)
      if (record && !record.currentWindow) {
        const trimmed = normalizeSessionName(newName)
        if (!trimmed) {
          send(ws, { type: 'error', message: 'Name cannot be empty' })
          return
        }
        if (!isValidSessionName(trimmed)) {
          send(ws, {
            type: 'error',
            message: SESSION_NAME_ERROR,
          })
          return
        }
        if (db.displayNameExists(trimmed, sessionId)) {
          send(ws, { type: 'error', message: 'Name already exists' })
          return
        }
        const updated = db.updateSession(sessionId, { displayName: trimmed })
        if (!updated) {
          send(ws, { type: 'error', message: 'Unable to rename session' })
          return
        }
        updateDormantAgentSessions()
        return
      }
      send(ws, { type: 'error', message: 'Session not found' })
      return
    }
  }
  if (session.remote && !canControlSession(session)) {
    send(ws, { type: 'error', message: 'Remote sessions are read-only' })
    return
  }
  const sessionSshTarget = getSessionSshTarget(session)
  if (session.remote && canControlSession(session) && sessionSshTarget) {
    if (session.source !== 'managed') {
      send(ws, { type: 'error', message: 'Cannot rename external remote sessions' })
      return
    }
    const trimmed = normalizeSessionName(newName)
    if (!trimmed) {
      send(ws, { type: 'error', message: 'Name cannot be empty' })
      return
    }
    if (!isValidSessionName(trimmed)) {
      send(ws, { type: 'error', message: SESSION_NAME_ERROR })
      return
    }
    try {
      const result = await runRemoteTmux(
        sessionSshTarget,
        ['rename-window', '-t', session.tmuxWindow, trimmed],
        session.systemUser
      )
      if (result.exitCode !== 0) {
        const stderr = result.stderr?.trim() ?? 'Unknown error'
        send(ws, { type: 'error', message: stderr })
        return
      }
      remoteSessionNameOverrides.set(sessionId, { name: trimmed, setAt: Date.now() })
      const currentSessions = registry.getAll()
      const nextSessions = currentSessions.map((item) =>
        item.id === sessionId ? { ...item, name: trimmed } : item
      )
      registry.replaceSessions(nextSessions)
    } catch (error) {
      send(ws, {
        type: 'error',
        message: error instanceof Error ? error.message : 'Unable to rename remote session',
      })
    }
    return
  }

  try {
    sessionManager.renameWindow(session.tmuxWindow, newName)
    refreshSessions()
  } catch (error) {
    send(ws, {
      type: 'error',
      message:
        error instanceof Error ? error.message : 'Unable to rename session',
    })
  }
}

function handleMoveToHistory(
  sessionId: string,
  ws: ServerWebSocket<WSData>
) {
  if (!isValidSessionId(sessionId)) {
    send(ws, { type: 'session-move-to-history-result', sessionId, ok: false, error: 'Invalid session id' })
    return
  }

  const record = db.getSessionById(sessionId)
  if (!record) {
    send(ws, { type: 'session-move-to-history-result', sessionId, ok: false, error: 'Session not found' })
    return
  }
  if (record.currentWindow) {
    send(ws, { type: 'session-move-to-history-result', sessionId, ok: false, error: 'Session is active' })
    return
  }

  const updated = db.setPinned(sessionId, false)
  if (!updated) {
    send(ws, { type: 'session-move-to-history-result', sessionId, ok: false, error: 'Failed to move session to History' })
    return
  }

  send(ws, {
    type: 'session-move-to-history-result',
    sessionId,
    ok: true,
    session: toSlottedAgentSession(updated),
  })

  // Update all active sessions that match (in case of edge cases with multiple windows).
  for (const session of registry.getAll()) {
    if (session.agentSessionId === sessionId) {
      registry.updateSession(session.id, { isPinned: false })
    }
  }

  updateDormantAgentSessions()
}

function handleSessionHibernate(
  sessionId: string,
  ws: ServerWebSocket<WSData>
) {
  if (!isValidSessionId(sessionId)) {
    logger.warn('session_hibernate_failed', { sessionId, reason: 'invalid_id' })
    send(ws, { type: 'session-hibernate-result', sessionId, ok: false, error: 'Invalid session id' })
    return
  }

  const record = db.getSessionById(sessionId)
  if (!record) {
    logger.warn('session_hibernate_failed', { sessionId, reason: 'not_found' })
    send(ws, { type: 'session-hibernate-result', sessionId, ok: false, error: 'Session not found' })
    return
  }

  // Idempotent ack: already hibernating. A reconnect-storm replay or a double
  // click shouldn't surface a spurious error to the user.
  if (record.isPinned && !record.currentWindow) {
    logger.info('session_hibernate_noop', {
      sessionId,
      agentType: record.agentType,
      displayName: record.displayName,
    })
    send(ws, {
      type: 'session-hibernate-result',
      sessionId,
      ok: true,
      session: toSlottedAgentSession(record),
    })
    return
  }

  if (!record.currentWindow) {
    logger.warn('session_hibernate_failed', { sessionId, reason: 'not_active' })
    send(ws, { type: 'session-hibernate-result', sessionId, ok: false, error: 'Session is not active' })
    return
  }

  const liveSession =
    registry.get(record.currentWindow) ??
    registry.getAll().find((session) => session.agentSessionId?.trim() === sessionId)

  if (!liveSession || liveSession.remote || liveSession.source !== 'managed') {
    logger.warn('session_hibernate_failed', {
      sessionId,
      reason: 'not_local_managed',
      agentType: record.agentType,
    })
    send(ws, {
      type: 'session-hibernate-result',
      sessionId,
      ok: false,
      error: 'Only local managed sessions can be hibernated',
    })
    return
  }

  const originalMarker = record.isPinned
  const originalResumeError = record.lastResumeError
  const liveTmuxWindow = liveSession.tmuxWindow
  const markerPatch: Partial<Omit<AgentSessionRecord, 'id' | 'sessionId'>> = {
    isPinned: true,
    lastResumeError: null,
  }
  if (liveSession.command && !record.launchCommand) {
    markerPatch.launchCommand = liveSession.command
  }
  const startedAt = Date.now()
  let marked: ReturnType<typeof db.updateSession>
  try {
    marked = db.updateSession(sessionId, markerPatch)
  } catch (error) {
    logger.error('session_hibernate_failed', {
      sessionId,
      reason: 'db_marker_update_failed',
      agentType: record.agentType,
      error: error instanceof Error ? error.message : String(error),
    })
    send(ws, {
      type: 'session-hibernate-result',
      sessionId,
      ok: false,
      error: 'Failed to update session state',
    })
    return
  }
  if (!marked) {
    logger.error('session_hibernate_failed', {
      sessionId,
      reason: 'db_marker_update_failed',
      agentType: record.agentType,
    })
    send(ws, {
      type: 'session-hibernate-result',
      sessionId,
      ok: false,
      error: 'Failed to update session state',
    })
    return
  }

  try {
    sessionManager.killWindow(liveTmuxWindow)
  } catch (error) {
    let targetStillExists = true
    try {
      targetStillExists = sessionManager
        .listWindows()
        .some((session) => session.tmuxWindow === liveTmuxWindow)
    } catch (listError) {
      logger.warn('session_hibernate_recheck_failed', {
        sessionId,
        tmuxWindow: liveTmuxWindow,
        killError: error instanceof Error ? error.message : String(error),
        listError: listError instanceof Error ? listError.message : String(listError),
      })
    }

    if (!targetStillExists) {
      logger.info('session_hibernate_target_already_gone', {
        sessionId,
        agentType: record.agentType,
        displayName: record.displayName,
        tmuxWindow: liveTmuxWindow,
      })
    } else {
      try {
        db.updateSession(sessionId, {
          isPinned: originalMarker,
          lastResumeError: originalResumeError,
          launchCommand: record.launchCommand,
        })
      } catch {
        // Best effort rollback; preserve the original kill failure for the user.
      }
      const message = error instanceof Error ? error.message : 'Unable to hibernate session'
      logger.error('session_hibernate_failed', {
        sessionId,
        reason: 'kill_failed',
        error: message,
        agentType: record.agentType,
      })
      send(ws, {
        type: 'session-hibernate-result',
        sessionId,
        ok: false,
        error: message,
      })
      return
    }
  }

  refreshGeneration++
  let updated: ReturnType<typeof db.updateSession>
  try {
    updated = db.updateSession(sessionId, {
      currentWindow: null,
      isPinned: true,
      lastResumeError: null,
    })
  } catch (error) {
    logger.error('session_hibernate_failed', {
      sessionId,
      reason: 'db_update_failed',
      error: error instanceof Error ? error.message : String(error),
      agentType: record.agentType,
    })
    send(ws, { type: 'session-hibernate-result', sessionId, ok: false, error: 'Failed to update session state' })
    return
  }
  if (!updated) {
    logger.error('session_hibernate_failed', {
      sessionId,
      reason: 'db_update_failed',
      agentType: record.agentType,
    })
    send(ws, { type: 'session-hibernate-result', sessionId, ok: false, error: 'Failed to update session state' })
    return
  }

  logger.info('session_hibernate_success', {
    sessionId,
    agentType: record.agentType,
    displayName: record.displayName,
    tmuxWindow: liveTmuxWindow,
    durationMs: Date.now() - startedAt,
  })

  send(ws, {
    type: 'session-hibernate-result',
    sessionId,
    ok: true,
    session: toSlottedAgentSession(updated),
  })

  const remaining = registry.getAll().filter((session) => session.id !== liveSession.id)
  registry.replaceSessions(remaining)
  updateDormantAgentSessions()
}

/**
 * Build a resume command by injecting stored launch flags into the resume template.
 * e.g. stored "claude --dangerously-skip-permissions" + template "claude --resume {sessionId}"
 *   → "claude --dangerously-skip-permissions --resume <id>"
 * e.g. stored "codex --yolo --search" + template "codex resume {sessionId}"
 *   → "codex --yolo --search resume <id>"
 * e.g. stored "pi --fast" + template "pi --session {logFilePath}"
 *   → "pi --fast --session <log-file-path>"
 */
function getResumeCommandTemplate(agentType: AgentType): string {
  if (agentType === 'claude' || agentType === 'claude-rp') {
    return config.claudeResumeCmd
  }
  if (agentType === 'pi') {
    return config.piResumeCmd
  }
  if (agentType === 'agy') {
    return config.agyResumeCmd
  }
  if (agentType === 'dsh') {
    return 'dsh'
  }
  return config.codexResumeCmd
}

function renderResumeCommandTemplate(
  resumeTemplate: string,
  record: AgentSessionRecord
): string {
  return resumeTemplate
    .replace(/\{sessionId\}/g, shellQuote(record.sessionId))
    .replace(/\{logFilePath\}/g, shellQuote(record.logFilePath))
}

function injectResumeFlags(baseResumeCmd: string, launchCommand: string): string {
  // Extract flags from the stored command: strip the executable (first token)
  // and any existing resume subcommand/flag + its session ID argument.
  // Normalize first to handle tmux quoting and bash -lc wrappers.
  const resumableArg = /(?:"[^"]*"|'[^']*'|\S+)/
  const flags = stripAgyResumeFlags(
    normalizePaneStartCommand(launchCommand)
      .replace(/^\S+\s*/, '')             // strip executable
      .replace(new RegExp(`--resume(?:\\s+|=)${resumableArg.source}`, 'g'), '') // strip --resume <id> / --resume=<id> (Claude)
      .replace(new RegExp(`\\bresume\\s+${resumableArg.source}`, 'g'), '') // strip resume <id> (Codex subcommand)
      .replace(new RegExp(`--session(?:\\s+|=)${resumableArg.source}`, 'g'), '') // strip --session <path> / --session=<path> (Pi)
      .replace(/\s+/g, ' ')
      .trim()
  )

  if (!flags) {
    return baseResumeCmd
  }

  // Inject flags after the executable in the resume command
  const firstSpace = baseResumeCmd.indexOf(' ')
  if (firstSpace === -1) {
    return `${baseResumeCmd} ${flags}`
  }
  const exe = baseResumeCmd.slice(0, firstSpace)
  const rest = baseResumeCmd.slice(firstSpace + 1)
  return `${exe} ${flags} ${rest}`
}

function buildResumeCommand(
  record: AgentSessionRecord
): string {
  const resumeTemplate = getResumeCommandTemplate(record.agentType)
  const baseResumeCmd = renderResumeCommandTemplate(resumeTemplate, record)
  return record.launchCommand
    ? injectResumeFlags(baseResumeCmd, record.launchCommand)
    : baseResumeCmd
}

function validateWakeTemplate(record: AgentSessionRecord): WakeError | null {
  const resumeTemplate = getResumeCommandTemplate(record.agentType)
  if (
    resumeTemplate.includes('{sessionId}') ||
    resumeTemplate.includes('{logFilePath}')
  ) {
    return null
  }

  return {
    code: 'WAKE_FAILED',
    message: 'Wake command template missing {sessionId} or {logFilePath} placeholder',
  }
}

function recordWakeFailure(sessionId: string, message: string) {
  try {
    db.updateSession(sessionId, {
      lastResumeError: message,
      wakeStartedAt: null,
    })
    updateDormantAgentSessions()
  } catch (error) {
    logger.error('session_wake_error_persist_failed', {
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

function hydrateWakeSession(
  session: Session,
  record: AgentSessionRecord
): Session {
  const agentType = session.agentType ?? record.agentType
  return stampLocalSession({
    ...session,
    agentType,
    model: extractSessionModel(record.logFilePath, agentType) ?? session.model,
    agentSessionId: record.sessionId,
    agentSessionName: resolveAgentSessionDisplayName(record),
    logFilePath: record.logFilePath,
    lastUserMessage: record.lastUserMessage ?? session.lastUserMessage,
    lastActivity: record.lastActivityAt,
    createdAt: record.createdAt,
    isPinned: record.isPinned,
  })
}

function tryRematchDormantSession(
  record: AgentSessionRecord
): { session: Session; record: AgentSessionRecord } | null {
  refreshSessionsSync()

  const alreadyHydrated = registry.getAll().find(
    (session) =>
      !session.remote &&
      (session.agentSessionId?.trim() === record.sessionId ||
        session.logFilePath === record.logFilePath)
  )
  if (alreadyHydrated) {
    const claimExtra: ClaimCurrentWindowPatch = {
      displayName: alreadyHydrated.name,
      lastResumeError: null,
      wakeStartedAt: null,
    }
    if (alreadyHydrated.command && !record.launchCommand) {
      claimExtra.launchCommand = alreadyHydrated.command
    }
    const updated = db.claimCurrentWindow(
      record.sessionId,
      alreadyHydrated.tmuxWindow,
      claimExtra
    )
    if (!updated) {
      return null
    }
    const hydrated = hydrateWakeSession(alreadyHydrated, updated)
    registry.replaceSessions(
      registry.getAll().map((session) =>
        session.id === hydrated.id ? hydrated : session
      )
    )
    updateDormantAgentSessions()
    return { session: hydrated, record: updated }
  }

  if (!record.logFilePath || record.agentType === 'agy') {
    return null
  }

  const claimedWindows = new Set(
    db.getActiveSessions()
      .map((session) => session.currentWindow)
      .filter(Boolean) as string[]
  )
  const candidates = registry
    .getAll()
    .filter(
      (session) =>
        !session.remote && !claimedWindows.has(session.tmuxWindow)
    )
  if (candidates.length === 0) {
    return null
  }

  try {
    const result = matchWindowsToLogsByExactRg(
      candidates,
      getLogSearchDirs(),
      DEFAULT_SCROLLBACK_LINES,
      {
        logPaths: [record.logFilePath],
        rgThreads: config.rgThreads,
      }
    )
    const match = result.matches.get(record.logFilePath)
    if (!match) {
      return null
    }
    const claimExtra: ClaimCurrentWindowPatch = {
      displayName: match.name,
      lastResumeError: null,
      wakeStartedAt: null,
    }
    if (match.command && !record.launchCommand) {
      claimExtra.launchCommand = match.command
    }
    const updated = db.claimCurrentWindow(record.sessionId, match.tmuxWindow, claimExtra)
    if (!updated) {
      return null
    }
    const hydrated = hydrateWakeSession(match, updated)
    registry.replaceSessions(
      registry.getAll().map((session) =>
        session.id === hydrated.id ? hydrated : session
      )
    )
    updateDormantAgentSessions()
    logger.info('session_wake_rematch_success', {
      sessionId: record.sessionId,
      window: match.tmuxWindow,
      displayName: match.name,
    })
    return { session: hydrated, record: updated }
  } catch (error) {
    logger.warn('session_wake_rematch_failed', {
      sessionId: record.sessionId,
      error: error instanceof Error ? error.message : String(error),
    })
    return null
  }
}

function handleSessionWake(
  message: Extract<ClientMessage, { type: 'session-wake' }>,
  reply: (result: Extract<ServerMessage, { type: 'session-wake-result' }>) => void
) {
  const sessionId = message.sessionId
  if (!isValidSessionId(sessionId)) {
    logger.warn('session_wake_failed', { sessionId, reason: 'invalid_id' })
    const error: WakeError = {
      code: 'NOT_FOUND',
      message: 'Invalid session id',
    }
    reply({ type: 'session-wake-result', sessionId, ok: false, error })
    return
  }

  const record = db.getSessionById(sessionId)
  if (!record) {
    logger.warn('session_wake_failed', { sessionId, reason: 'not_found' })
    const error: WakeError = { code: 'NOT_FOUND', message: 'Session not found' }
    reply({ type: 'session-wake-result', sessionId, ok: false, error })
    return
  }

  if (record.currentWindow) {
    // Idempotent ack when the session is already live AND we can confirm it
    // in the registry — protects against stale messages from a reconnect
    // storm. If the registry doesn't know about it we fall through to the
    // error so the client can refresh rather than silently trusting stale DB.
    const liveSession =
      registry.get(record.currentWindow) ??
      registry.getAll().find((session) => session.agentSessionId?.trim() === sessionId)
    if (liveSession) {
      if (record.wakeStartedAt || record.lastResumeError) {
        try {
          db.updateSession(sessionId, {
            wakeStartedAt: null,
            lastResumeError: null,
          })
          updateDormantAgentSessions()
        } catch (error) {
          logger.warn('session_wake_marker_clear_failed', {
            sessionId,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
      logger.info('session_wake_noop', {
        sessionId,
        agentType: record.agentType,
        displayName: record.displayName,
      })
      reply({ type: 'session-wake-result', sessionId, ok: true, session: liveSession })
      return
    }
    logger.warn('session_wake_failed', { sessionId, reason: 'already_active_stale_registry' })
    const error: WakeError = {
      code: 'ALREADY_ACTIVE',
      message: 'Session is already active',
    }
    reply({ type: 'session-wake-result', sessionId, ok: false, error })
    return
  }

  if (wakeInFlight.has(sessionId)) {
    logger.info('session_wake_noop', {
      sessionId,
      reason: 'wake_in_flight',
      agentType: record.agentType,
      displayName: record.displayName,
    })
    const error: WakeError = {
      code: 'WAKE_IN_PROGRESS',
      message: 'Wake already in progress for this session',
    }
    reply({ type: 'session-wake-result', sessionId, ok: false, error })
    return
  }

  wakeInFlight.add(sessionId)
  let createdWindowToCleanup: string | null = null

  try {
    const latest = db.getSessionById(sessionId) ?? record
    if (latest.currentWindow) {
      const liveSession =
        registry.get(latest.currentWindow) ??
        registry.getAll().find((session) => session.agentSessionId?.trim() === sessionId)
      if (liveSession) {
        reply({ type: 'session-wake-result', sessionId, ok: true, session: liveSession })
        return
      }
    }

    const rematched = tryRematchDormantSession(latest)
    if (rematched) {
      reply({ type: 'session-wake-result', sessionId, ok: true, session: rematched.session })
      broadcast({
        type: 'session-activated',
        session: toSlottedAgentSession(rematched.record),
        window: rematched.session.tmuxWindow,
      })
      return
    }

    const templateError = validateWakeTemplate(latest)
    if (templateError) {
      logger.error('session_wake_failed', {
        sessionId,
        reason: 'bad_template',
        agentType: latest.agentType,
      })
      recordWakeFailure(sessionId, templateError.message)
      reply({ type: 'session-wake-result', sessionId, ok: false, error: templateError })
      return
    }

    const command = buildResumeCommand(latest)
    const projectPath =
      latest.projectPath ||
      process.env.HOME ||
      process.env.USERPROFILE ||
      '.'
    const wakeStartedAt = new Date().toISOString()
    const marked = db.updateSession(sessionId, {
      wakeStartedAt,
      lastResumeError: null,
    })
    if (!marked) {
      throw new Error('Session not found')
    }

    const startedAt = Date.now()
    // Name is driven by the stored displayName — createWindow will auto-suffix
    // on genuine collisions with other live sessions (excludeSessionId keeps
    // the session's own prior name from matching itself).
    const created = stampLocalSession(sessionManager.createWindow(
      projectPath,
      latest.displayName,
      command,
      { excludeSessionId: sessionId, slot: resolveSlotId(latest.slot) }
    ))
    createdWindowToCleanup = created.tmuxWindow
    // Atomic claim: only persist the new window if no other writer (LogPoller
    // rematch, concurrent wake) claimed current_window between our initial
    // read and createWindow. If the claim fails, kill the new window so we
    // don't leak a tmux window with a duplicate agent process.
    const updatedRecord = db.claimCurrentWindow(sessionId, created.tmuxWindow, {
      displayName: created.name,
      lastResumeError: null,
      wakeStartedAt: null,
    })
    if (!updatedRecord) {
      const reread = db.getSessionById(sessionId)
      if (reread?.currentWindow === created.tmuxWindow) {
        const resolvedRecord =
          reread.wakeStartedAt || reread.lastResumeError
            ? db.updateSession(sessionId, {
                wakeStartedAt: null,
                lastResumeError: null,
              }) ?? reread
            : reread
        createdWindowToCleanup = null
        refreshGeneration++
        const hydrated = hydrateWakeSession(created, resolvedRecord)
        const currentSessions = registry
          .getAll()
          .filter((session) =>
            session.id !== hydrated.id &&
            session.tmuxWindow !== hydrated.tmuxWindow
          )
        registry.replaceSessions([hydrated, ...currentSessions])
        updateDormantAgentSessions()
        refreshSessions()
        reply({ type: 'session-wake-result', sessionId, ok: true, session: hydrated })
        broadcast({
          type: 'session-activated',
          session: toSlottedAgentSession(resolvedRecord),
          window: hydrated.tmuxWindow,
        })
        logger.info('session_wake_success', {
          sessionId,
          reason: 'window_claimed_concurrently',
          agentType: latest.agentType,
          displayName: latest.displayName,
          tmuxWindow: created.tmuxWindow,
          durationMs: Date.now() - startedAt,
        })
        return
      }

      const ownerOfCreatedWindow = db.getSessionByWindow(created.tmuxWindow)
      if (ownerOfCreatedWindow && ownerOfCreatedWindow.sessionId !== sessionId) {
        createdWindowToCleanup = null
        try {
          db.updateSession(sessionId, { wakeStartedAt: null })
        } catch (error) {
          logger.warn('session_wake_marker_clear_failed', {
            sessionId,
            error: error instanceof Error ? error.message : String(error),
          })
        }
        refreshSessionsSync()
        updateDormantAgentSessions()
        logger.info('session_wake_noop', {
          sessionId,
          reason: 'created_window_claimed_by_other_session',
          claimedBySessionId: ownerOfCreatedWindow.sessionId,
          agentType: latest.agentType,
          displayName: latest.displayName,
          tmuxWindow: created.tmuxWindow,
        })
        const err: WakeError = {
          code: 'WAKE_IN_PROGRESS',
          message: 'Wake window was claimed by another session; retry shortly',
        }
        reply({ type: 'session-wake-result', sessionId, ok: false, error: err })
        return
      }

      try { sessionManager.killWindow(created.tmuxWindow) } catch { /* may already be gone */ }
      createdWindowToCleanup = null
      try {
        db.updateSession(sessionId, { wakeStartedAt: null })
      } catch (error) {
        logger.warn('session_wake_marker_clear_failed', {
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        })
      }
      // Sync refresh so the registry reflects the racing claim before we look
      // up the live session — the rematcher updates DB before its own
      // session-activated emission, so without this we may miss it.
      refreshSessionsSync()
      const latestRecord = db.getSessionById(sessionId)
      const liveSession = latestRecord?.currentWindow
        ? registry.get(latestRecord.currentWindow) ??
          registry.getAll().find((s) => s.agentSessionId?.trim() === sessionId)
        : undefined
      logger.info('session_wake_noop', {
        sessionId,
        reason: 'window_claimed_concurrently',
        agentType: latest.agentType,
        displayName: latest.displayName,
      })
      if (liveSession) {
        reply({ type: 'session-wake-result', sessionId, ok: true, session: liveSession })
      } else {
        // Claim was lost but we can't surface the racing session yet — return
        // an error so the client toasts and the user can retry instead of
        // silently doing nothing.
        const err: WakeError = {
          code: 'WAKE_IN_PROGRESS',
          message: 'Wake raced with another claim; retry shortly',
        }
        reply({ type: 'session-wake-result', sessionId, ok: false, error: err })
      }
      return
    }
    createdWindowToCleanup = null
    // Add session to registry immediately so terminal can attach
    // (async refresh will update with any additional data later)
    refreshGeneration++
    const currentSessions = registry.getAll()
    const hydrated = hydrateWakeSession(created, updatedRecord)
    registry.replaceSessions([hydrated, ...currentSessions])
    updateDormantAgentSessions()
    refreshSessions()
    reply({ type: 'session-wake-result', sessionId, ok: true, session: hydrated })
    broadcast({
      type: 'session-activated',
      session: toSlottedAgentSession(updatedRecord),
      window: hydrated.tmuxWindow,
    })
    logger.info('session_wake_success', {
      sessionId,
      agentType: latest.agentType,
      displayName: latest.displayName,
      tmuxWindow: created.tmuxWindow,
      durationMs: Date.now() - startedAt,
    })
  } catch (error) {
    if (createdWindowToCleanup) {
      try {
        sessionManager.killWindow(createdWindowToCleanup)
      } catch (cleanupError) {
        logger.warn('session_wake_cleanup_failed', {
          sessionId,
          tmuxWindow: createdWindowToCleanup,
          error:
            cleanupError instanceof Error
              ? cleanupError.message
              : String(cleanupError),
        })
      }
    }
    const message =
      error instanceof Error ? error.message : 'Unable to wake session'
    // Persist the failure reason so every tab sees an error badge via the
    // normal agent-sessions broadcast, not just the tab that triggered the
    // wake. Hibernating sessions stay in the Hibernating rail.
    recordWakeFailure(sessionId, message)
    logger.error('session_wake_failed', {
      sessionId,
      reason: 'create_window_failed',
      agentType: record.agentType,
      error: message,
    })
    const err: WakeError = { code: 'WAKE_FAILED', message }
    reply({ type: 'session-wake-result', sessionId, ok: false, error: err })
  } finally {
    wakeInFlight.delete(sessionId)
  }
}

/**
 * After a reboot the DB still lists the sessions that were running, but their
 * tmux windows died with the old server. Resume each one through the normal
 * wake path so the user gets back what they had open.
 */
function resumeSessionsKilledByTmuxRestart() {
  const sessionIds = selectSessionsKilledByTmuxRestart({
    tmuxServerRestarted: tmuxServerRestartedAtStartup,
    activeSessions: startupActiveSessions,
    liveWindows: startupWindowsOrNull?.map((window) => window.tmuxWindow) ?? null,
  })
  if (sessionIds.length === 0) {
    return
  }
  if (!config.autoResumeAfterTmuxRestart) {
    logger.info('tmux_restart_auto_resume_disabled', { sessionCount: sessionIds.length })
    return
  }
  logger.info('tmux_restart_auto_resume', { sessionCount: sessionIds.length })
  for (const sessionId of sessionIds) {
    // Wake only acts on rows without a window; release the dead claim first.
    db.orphanSession(sessionId)
    handleSessionWake({ type: 'session-wake', sessionId }, (result) => {
      logger.info('tmux_restart_auto_resume_result', {
        sessionId,
        ok: result.ok,
        error: result.ok ? undefined : result.error?.message,
      })
    })
  }
}

function initializePersistentTerminal(ws: ServerWebSocket<WSData>) {
  if (ws.data.terminal) {
    return
  }

  const terminal = createPersistentTerminal(ws)
  ws.data.terminal = terminal

  void terminal.start().catch((error) => {
    ws.data.terminal = null
    clearAttachDedup(ws)
    handleTerminalError(ws, null, error, 'ERR_TMUX_ATTACH_FAILED')
  })
}

function createPersistentTerminal(ws: ServerWebSocket<WSData>) {
  const sessionName = `${config.tmuxSession}-ws-${ws.data.connectionId}`

  const terminal = createTerminalProxy({
    connectionId: ws.data.connectionId,
    sessionName,
    baseSession: config.tmuxSession,
    monitorTargets: config.terminalMonitorTargets,
    onData: (data) => {
      // Guard: ignore output from proxies that have been replaced.
      if (ws.data.terminal !== terminal) return
      const sessionId = ws.data.currentSessionId
      if (!sessionId) {
        return
      }
      noteServerEcho(ws, sessionId)
      if (data.includes('://')) {
        const current = registry.get(sessionId)
        portScannerHub.recordTerminalOutput(
          sessionId,
          current?.agentSessionName || current?.name || sessionId,
          data
        )
      }
      send(ws, { type: 'terminal-output', sessionId, data })
    },
    onExit: () => {
      // Guard: skip if this proxy was already replaced (e.g. by SSH proxy)
      if (ws.data.terminal !== terminal) return
      const sessionId = ws.data.currentSessionId
      ws.data.currentSessionId = null
      ws.data.currentTmuxTarget = null
      ws.data.terminal = null
      clearAttachDedup(ws)
      void terminal.dispose()
      if (sockets.has(ws)) {
        sendTerminalError(
          ws,
          sessionId,
          'ERR_TMUX_ATTACH_FAILED',
          'tmux client exited',
          true
        )
      }
    },
  })

  return terminal
}

function isTerminalAttachCurrent(ws: ServerWebSocket<WSData>, attachSeq: number): boolean {
  return ws.data.terminalAttachSeq === attachSeq
}

async function ensurePersistentTerminal(
  ws: ServerWebSocket<WSData>,
  attachSeq: number
): Promise<ITerminalProxy | null> {
  if (!isTerminalAttachCurrent(ws, attachSeq)) {
    return null
  }

  if (!ws.data.terminal) {
    const created = createPersistentTerminal(ws)
    // If a newer attach/detach arrived while creating the proxy, dispose it.
    if (!isTerminalAttachCurrent(ws, attachSeq)) {
      await created.dispose()
      return null
    }
    ws.data.terminal = created
  }

  const terminal = ws.data.terminal
  try {
    await terminal.start()
    if (!isTerminalAttachCurrent(ws, attachSeq)) {
      return null
    }
    return terminal
  } catch (error) {
    if (ws.data.terminal === terminal) {
      ws.data.terminal = null
      clearAttachDedup(ws)
    }
    throw error
  }
}

async function ensureCorrectProxyType(
  ws: ServerWebSocket<WSData>,
  session: Session,
  attachSeq: number
): Promise<ITerminalProxy | null> {
  if (!isTerminalAttachCurrent(ws, attachSeq)) {
    return null
  }

  const sshTarget = getSessionSshTarget(session)
  const needsSsh = Boolean(sshTarget)
  const currentHost = ws.data.terminalHost

  // Same type — reuse existing proxy
  if (!needsSsh && !currentHost) {
    return ensurePersistentTerminal(ws, attachSeq)
  }
  if (needsSsh && currentHost === sshTarget) {
    if (ws.data.terminal) {
      const terminal = ws.data.terminal
      try {
        await terminal.start()
        if (!isTerminalAttachCurrent(ws, attachSeq)) {
          return null
        }
        return terminal
      } catch (error) {
        if (ws.data.terminal === terminal) {
          ws.data.terminal = null
          ws.data.terminalHost = null
          clearAttachDedup(ws)
        }
        throw error
      }
    }
  }

  // Type mismatch — dispose old proxy and create new one
  if (ws.data.terminal) {
    const oldTerminal = ws.data.terminal
    // Clear references BEFORE dispose so the onExit guard sees the proxy was replaced
    // (dispose triggers process exit → onExit callback, which checks ws.data.terminal !== terminal)
    if (isTerminalAttachCurrent(ws, attachSeq) && ws.data.terminal === oldTerminal) {
      ws.data.terminal = null
      ws.data.terminalHost = null
      ws.data.currentSessionId = null
      ws.data.currentTmuxTarget = null
      clearAttachDedup(ws)
    }
    await oldTerminal.dispose()
  }

  if (!isTerminalAttachCurrent(ws, attachSeq)) {
    return null
  }

  if (needsSsh) {
    return createAndStartSshProxy(
      ws,
      sshTarget!,
      attachSeq,
      session.systemUser
    )
  } else {
    return ensurePersistentTerminal(ws, attachSeq)
  }
}

async function createAndStartSshProxy(
  ws: ServerWebSocket<WSData>,
  host: string,
  attachSeq: number,
  systemUser?: string
): Promise<ITerminalProxy | null> {
  const sshOptions = sshOptionsForHost(systemUser)
  const sessionName = `${config.tmuxSession}-ws-${ws.data.connectionId}`

  const terminal = new SshTerminalProxy({
    connectionId: ws.data.connectionId,
    sessionName,
    baseSession: '', // not used for SSH standalone sessions
    host,
    sshOptions,
    commandTimeoutMs: config.remoteTimeoutMs,
    onData: (data) => {
      // Guard: ignore output from proxies that have been replaced.
      if (ws.data.terminal !== terminal) return
      const sessionId = ws.data.currentSessionId
      if (!sessionId) return
      send(ws, { type: 'terminal-output', sessionId, data })
    },
    onExit: () => {
      // Guard: skip if this proxy was already replaced
      if (ws.data.terminal !== terminal) return
      const sessionId = ws.data.currentSessionId
      logger.warn('ssh_proxy_onExit', {
        sessionName,
        sessionId,
        host,
        connectionId: ws.data.connectionId,
      })
      ws.data.currentSessionId = null
      ws.data.currentTmuxTarget = null
      ws.data.terminal = null
      ws.data.terminalHost = null
      clearAttachDedup(ws)
      void terminal.dispose()
      if (sockets.has(ws)) {
        sendTerminalError(ws, sessionId, 'ERR_TMUX_ATTACH_FAILED', 'SSH tmux client exited', true)
      }
    },
  })

  if (!isTerminalAttachCurrent(ws, attachSeq)) {
    await terminal.dispose()
    return null
  }

  ws.data.terminal = terminal
  ws.data.terminalHost = host

  try {
    await terminal.start()
    if (!isTerminalAttachCurrent(ws, attachSeq)) {
      await terminal.dispose()
      return null
    }
    if (ws.data.terminal !== terminal) {
      // Another attach request replaced this proxy while it was starting.
      await terminal.dispose()
      return null
    }
    return terminal
  } catch (error) {
    if (ws.data.terminal === terminal) {
      ws.data.terminal = null
      ws.data.terminalHost = null
      clearAttachDedup(ws)
    }
    throw error
  }
}

/** Runs one attach, marking it in flight so resizes sent meanwhile are kept. */
async function attachTerminalPersistent(
  ws: ServerWebSocket<WSData>,
  message: Extract<ClientMessage, { type: 'terminal-attach' }>,
  attachSeq: number
) {
  const { sessionId, cols, rows } = message
  ws.data.pendingAttach = {
    seq: attachSeq,
    sessionId,
    size: typeof cols === 'number' && typeof rows === 'number' ? { cols, rows } : null,
  }
  try {
    await runTerminalAttach(ws, message, attachSeq)
  } finally {
    if (ws.data.pendingAttach?.seq === attachSeq) ws.data.pendingAttach = null
  }
}

async function runTerminalAttach(
  ws: ServerWebSocket<WSData>,
  message: Extract<ClientMessage, { type: 'terminal-attach' }>,
  attachSeq: number
) {
  const { sessionId, tmuxTarget } = message

  if (!isTerminalAttachCurrent(ws, attachSeq)) {
    return
  }

  if (!isValidSessionId(sessionId)) {
    if (isTerminalAttachCurrent(ws, attachSeq)) {
      sendTerminalError(ws, sessionId, 'ERR_INVALID_WINDOW', 'Invalid session id', false)
    }
    return
  }

  const session = registry.get(sessionId)
  if (!session) {
    if (isTerminalAttachCurrent(ws, attachSeq)) {
      sendTerminalError(ws, sessionId, 'ERR_INVALID_WINDOW', 'Session not found', false)
    }
    return
  }
  if (!canAttachSession(session)) {
    const host = session.host ? ` on ${session.host}` : ''
    if (isTerminalAttachCurrent(ws, attachSeq)) {
      sendTerminalError(ws, sessionId, 'ERR_INVALID_WINDOW', `Remote session${host} is read-only`, false)
    }
    return
  }

  const target = tmuxTarget ?? session.tmuxWindow
  if (!isValidTmuxTarget(target)) {
    if (isTerminalAttachCurrent(ws, attachSeq)) {
      sendTerminalError(ws, sessionId, 'ERR_INVALID_WINDOW', 'Invalid tmux target', false)
    }
    return
  }

  const t0 = performance.now()

  let terminal: ITerminalProxy | null = null
  try {
    terminal = await ensureCorrectProxyType(ws, session, attachSeq)
    if (!terminal) return
  } catch (error) {
    if (sockets.has(ws) && isTerminalAttachCurrent(ws, attachSeq)) {
      handleTerminalError(ws, sessionId, error, 'ERR_TMUX_ATTACH_FAILED')
    }
    return
  }

  const tProxy = performance.now()

  if (!isTerminalAttachCurrent(ws, attachSeq)) {
    return
  }

  // The latest size for this attach: the attach's own, or a later resize.
  // Resizes arriving after this point go to the proxy directly, and the
  // proxy re-applies its size once switch-client finishes.
  const size = ws.data.pendingAttach?.seq === attachSeq ? ws.data.pendingAttach.size : null
  if (size) {
    terminal.resize(size.cols, size.rows)
  }

  const effectiveTarget = terminal.ensureEffectiveTarget(target)

  // Deduplicate rapid re-attaches to the same session+target (e.g. two
  // terminal-attach messages arriving within ~34ms).  Skip the expensive
  // scrollback capture and just acknowledge readiness.
  const attachKey = `${sessionId}:${effectiveTarget}`
  const now = performance.now()
  const ATTACH_DEDUP_MS = 500

  if (ws.data.lastAttachKey === attachKey &&
      now - ws.data.lastAttachTs < ATTACH_DEDUP_MS) {
    logger.debug('terminal_attach_dedup', {
      sessionId, target, effectiveTarget, attachSeq,
      elapsedMs: Math.round(now - ws.data.lastAttachTs),
      connectionId: ws.data.connectionId,
    })
    try {
      await terminal.switchTo(target)
      if (!isTerminalAttachCurrent(ws, attachSeq)) {
        return
      }
      ws.data.currentSessionId = sessionId
      ws.data.currentTmuxTarget = effectiveTarget
      send(ws, { type: 'terminal-ready', sessionId })
    } catch (error) {
      if (sockets.has(ws) && isTerminalAttachCurrent(ws, attachSeq)) {
        handleTerminalError(ws, sessionId, error, 'ERR_TMUX_SWITCH_FAILED')
      }
    }
    return
  }

  // Capture scrollback history BEFORE switching to avoid race with live output
  const historySshTarget = getSessionSshTarget(session)
  const history = historySshTarget
    ? await captureTmuxHistoryRemote(
        effectiveTarget,
        historySshTarget,
        session.systemUser
      )
    : await captureTmuxHistory(effectiveTarget)

  const tCapture = performance.now()

  if (!isTerminalAttachCurrent(ws, attachSeq)) {
    return
  }

  try {
    await terminal.switchTo(target, () => {
      if (!isTerminalAttachCurrent(ws, attachSeq)) return
      ws.data.currentSessionId = sessionId
      ws.data.currentTmuxTarget = effectiveTarget
      // Send history in chunks sized to fit TCP's initial congestion window
      // (~14.6KB). On high-latency connections (5G/Tailscale), the first chunk
      // arrives before slow start ramps up, letting the client render partial
      // content immediately instead of waiting for the full payload.
      if (history) {
        const HISTORY_CHUNK_SIZE = 12_000
        const tStr = performance.now()
        let totalBytes = 0
        let chunks = 0
        for (let offset = 0; offset < history.length; offset += HISTORY_CHUNK_SIZE) {
          const chunk = history.slice(offset, offset + HISTORY_CHUNK_SIZE)
          const payload = JSON.stringify({ type: 'terminal-output', sessionId, data: chunk })
          ws.send(payload)
          totalBytes += payload.length
          chunks += 1
        }
        const stringifyMs = Math.round(performance.now() - tStr)
        logger.debug('terminal_history_send', {
          sessionId,
          stringifyMs,
          payloadBytes: totalBytes,
          historyChars: history.length,
          chunks,
          connectionId: ws.data.connectionId,
        })
      }
    })
    // Yield to flush WebSocket buffers immediately after sending history.
    // Without this, Bun buffers the ws.send() data and doesn't flush until
    // the event loop is free — which can be seconds if other sync work follows.
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    const tSwitch = performance.now()
    if (!isTerminalAttachCurrent(ws, attachSeq)) {
      return
    }
    ws.data.currentSessionId = sessionId
    ws.data.currentTmuxTarget = effectiveTarget
    // Record dedup key only after successful switch — prevents a second
    // attach from hitting the dedup fast-path while the first is still in flight.
    ws.data.lastAttachKey = attachKey
    ws.data.lastAttachTs = performance.now()
    logger.info('terminal_attach_profile', {
      sessionId,
      target,
      effectiveTarget,
      remote: !!session.remote,
      proxyMs: Math.round(tProxy - t0),
      captureMs: Math.round(tCapture - tProxy),
      switchMs: Math.round(tSwitch - tCapture),
      totalMs: Math.round(tSwitch - t0),
      historyBytes: history?.length ?? 0,
      connectionId: ws.data.connectionId,
    })
    send(ws, { type: 'terminal-ready', sessionId })
  } catch (error) {
    if (!isTerminalAttachCurrent(ws, attachSeq)) {
      return
    }
    logger.warn('terminal_switch_failed', {
      sessionId,
      target,
      effectiveTarget,
      error: error instanceof Error ? error.message : String(error),
      connectionId: ws.data.connectionId,
    })
    if (sockets.has(ws) && isTerminalAttachCurrent(ws, attachSeq)) {
      handleTerminalError(ws, sessionId, error, 'ERR_TMUX_SWITCH_FAILED')
    }
  }
}

async function captureTmuxHistory(target: string): Promise<string | null> {
  // Capture only the visible pane so initial attach paints the current view
  // immediately instead of replaying the entire scrollback buffer.
  const colorArgs = config.terminalColorsEnabled ? ['-e'] : []
  const output = await readTmuxCapture(['capture-pane', '-t', target, '-p', '-J', ...colorArgs])
  // Only return if there's actual content
  if (output === null || output.trim().length === 0) return null
  return normalizeCapturedHistory(output)
}

function sshOptionsForHost(systemUser?: string): string[] {
  const routedSystemUser = Boolean(
    systemUser &&
    systemUser !== config.localSystemUser &&
    config.systemUsers.includes(systemUser)
  )
  return [
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=3',
    // Avoid using stale multiplex control sockets for control-plane commands.
    // Users can still enable multiplexing for poller connections via ~/.ssh/config.
    '-o', 'ControlMaster=no',
    '-o', 'ControlPath=none',
    ...(routedSystemUser
      ? ['-p', String(config.systemUserSshPort), ...splitSshOptions(config.systemUserSshOpts)]
      : splitSshOptions(config.remoteSshOpts)),
  ]
}

async function runRemoteTmux(host: string, args: string[], systemUser?: string): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const remoteCmd = `tmux -u ${args.map(a => shellQuote(a)).join(' ')}`
  const opts = sshOptionsForHost(systemUser)
  const proc = Bun.spawn(['ssh', ...opts, host, remoteCmd], { stdout: 'pipe', stderr: 'pipe' })

  const timeout = setTimeout(() => { try { proc.kill() } catch {} }, 10_000)
  try {
    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout!).text(),
      new Response(proc.stderr!).text(),
    ])
    return { exitCode, stdout, stderr }
  } finally {
    clearTimeout(timeout)
  }
}

async function runRemoteSsh(host: string, remoteCmd: string, systemUser?: string): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const opts = sshOptionsForHost(systemUser)
  const proc = Bun.spawn(['ssh', ...opts, host, remoteCmd], { stdout: 'pipe', stderr: 'pipe' })

  const timeout = setTimeout(() => { try { proc.kill() } catch {} }, 10_000)
  try {
    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout!).text(),
      new Response(proc.stderr!).text(),
    ])
    return { exitCode, stdout, stderr }
  } finally {
    clearTimeout(timeout)
  }
}

async function captureTmuxHistoryRemote(target: string, host: string, systemUser?: string): Promise<string | null> {
  try {
    const colorArgs = config.terminalColorsEnabled ? ['-e'] : []
    const result = await runRemoteTmux(host, [
      'capture-pane', '-t', target, '-p', '-J', ...colorArgs,
    ], systemUser)
    if (result.exitCode !== 0) return null
    const output = result.stdout ?? ''
    if (output.trim().length === 0) return null
    return normalizeCapturedHistory(output)
  } catch {
    return null
  }
}

function detachTerminalPersistent(ws: ServerWebSocket<WSData>, sessionId: string) {
  // Cancel any in-flight attach/switch operations so stale completions don't
  // clobber the newly-selected session.
  ws.data.terminalAttachSeq += 1
  if (ws.data.currentSessionId === sessionId) {
    ws.data.currentSessionId = null
    ws.data.currentTmuxTarget = null
  }
  // Clear dedup so a fast A→B→A switch doesn't skip scrollback for A
  clearAttachDedup(ws)
}

const ECHO_REPORT_INTERVAL_MS = 30_000
const ECHO_REPORT_BURST = 20

function noteServerEcho(ws: ServerWebSocket<WSData>, sessionId: string) {
  const startedAt = ws.data.echoPendingAt
  if (startedAt === null) return
  ws.data.echoPendingAt = null
  const now = performance.now()
  if (now - startedAt > 5000) return
  ws.data.echoSamples.push(now - startedAt)
  const samples = ws.data.echoSamples
  if (samples.length < ECHO_REPORT_BURST && now - ws.data.echoLastReportAt < ECHO_REPORT_INTERVAL_MS) return
  if (samples.length < 5) return
  const sorted = [...samples].sort((a, b) => a - b)
  const at = (fraction: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))])
  logger.info('server_input_echo_latency', {
    sessionId,
    count: sorted.length,
    p50: at(0.5),
    p90: at(0.9),
    max: at(1),
    userAgent: ws.data.userAgent?.slice(0, 60) ?? null,
  })
  ws.data.echoSamples = []
  ws.data.echoLastReportAt = now
}

function handleTerminalInputPersistent(
  ws: ServerWebSocket<WSData>,
  sessionId: string,
  data: string
) {
  if (sessionId !== ws.data.currentSessionId) {
    return
  }

  const session = registry.get(sessionId)
  if (session && !canAttachSession(session)) return

  if (data.length <= 8 && ws.data.echoPendingAt === null) ws.data.echoPendingAt = performance.now()
  if (session && !session.remote && isMouseInput(data)) noteViewInput(session.tmuxWindow)
  ws.data.terminal?.write(data)

  // On Enter key: immediately set "working" status and schedule refresh
  if (data.includes('\r') || data.includes('\n')) {
    if (!session?.remote) {
      setForceWorking(sessionId, data)
      scheduleEnterRefresh()
      scheduleLastUserMessageCapture(sessionId)
    }
  }
}

async function handleTerminalInputAfterCopyMode(
  ws: ServerWebSocket<WSData>,
  sessionId: string,
  data: string
) {
  if (sessionId !== ws.data.currentSessionId) return
  await handleCancelCopyMode(sessionId, ws)
  // A session switch can complete while a remote copy-mode cancellation is
  // in flight. Reuse the normal guard before writing to avoid the new pane.
  handleTerminalInputPersistent(ws, sessionId, data)
}

function handleTerminalPastePersistent(
  ws: ServerWebSocket<WSData>,
  sessionId: string,
  data: string
) {
  if (sessionId !== ws.data.currentSessionId) {
    return
  }

  const session = registry.get(sessionId)
  if (session && !canAttachSession(session)) return

  // Pasting stages text in the pane's input; it is NOT a submit, so unlike
  // terminal-input we deliberately skip the Enter/"working" status heuristics.
  ws.data.terminal?.paste(data)
}

async function handleTerminalPasteAfterCopyMode(
  ws: ServerWebSocket<WSData>,
  sessionId: string,
  data: string
) {
  if (sessionId !== ws.data.currentSessionId) return
  await handleCancelCopyMode(sessionId, ws)
  handleTerminalPastePersistent(ws, sessionId, data)
}

function handleTerminalResizePersistent(
  ws: ServerWebSocket<WSData>,
  sessionId: string,
  cols: number,
  rows: number
) {
  // Also accept the session whose attach is still in flight: the browser
  // resizes right after attaching, before the attach sets currentSessionId.
  const pending = ws.data.pendingAttach
  const attaching =
    pending?.sessionId === sessionId && pending.seq === ws.data.terminalAttachSeq
  if (sessionId !== ws.data.currentSessionId && !attaching) {
    return
  }

  const session = registry.get(sessionId)
  if (session && !canAttachSession(session)) return

  if (attaching) pending.size = { cols, rows }
  ws.data.terminal?.resize(cols, rows)
}


function sendTerminalError(
  ws: ServerWebSocket<WSData>,
  sessionId: string | null,
  code: TerminalErrorCode,
  message: string,
  retryable: boolean
) {
  logger.warn('sending_terminal_error', {
    sessionId,
    code,
    message,
    retryable,
    connectionId: ws.data.connectionId,
  })
  send(ws, {
    type: 'terminal-error',
    sessionId,
    code,
    message,
    retryable,
  })
}

function handleTerminalError(
  ws: ServerWebSocket<WSData>,
  sessionId: string | null,
  error: unknown,
  fallbackCode: TerminalErrorCode
) {
  if (error instanceof TerminalProxyError) {
    sendTerminalError(ws, sessionId, error.code, error.message, error.retryable)
    return
  }

  const message =
    error instanceof Error ? error.message : 'Terminal operation failed'
  sendTerminalError(ws, sessionId, fallbackCode, message, true)
}
