import os from 'node:os'
import path from 'node:path'
import { isValidSystemUsername, parseSystemUsers } from './systemUsers'
import { HISTORY_MAX_AGE_DEFAULT_HOURS } from '../shared/types'
import { parsePortProxyDomains } from './portForward/config'

const terminalModeRaw = process.env.TERMINAL_MODE
const terminalMode =
  terminalModeRaw === 'pty' ||
  terminalModeRaw === 'pipe-pane' ||
  terminalModeRaw === 'auto'
    ? terminalModeRaw
    : 'pty'

const homeDir = process.env.HOME || process.env.USERPROFILE || ''

const logPollIntervalMsRaw = Number(process.env.AGENTBOARD_LOG_POLL_MS)
const logPollIntervalMs = Number.isFinite(logPollIntervalMsRaw)
  ? logPollIntervalMsRaw
  : 5000
const logPollMaxRaw = Number(process.env.AGENTBOARD_LOG_POLL_MAX)
const logPollMax = Number.isFinite(logPollMaxRaw) ? logPollMaxRaw : 25
const rgThreadsRaw = Number(process.env.AGENTBOARD_RG_THREADS)
const rgThreads = Number.isFinite(rgThreadsRaw) && rgThreadsRaw > 0
  ? Math.floor(rgThreadsRaw)
  : 1
const logMatchWorkerRaw = process.env.AGENTBOARD_LOG_MATCH_WORKER
const logMatchWorker =
  !(logMatchWorkerRaw === 'false' || logMatchWorkerRaw === '0')
const logMatchProfile =
  process.env.AGENTBOARD_LOG_MATCH_PROFILE === 'true' ||
  process.env.AGENTBOARD_LOG_MATCH_PROFILE === '1'
const logWatchModeRaw = process.env.AGENTBOARD_LOG_WATCH_MODE
const logWatchMode: 'watch' | 'poll' =
  logWatchModeRaw === 'poll' ? 'poll' : 'watch'

const enterRefreshDelayMsRaw = Number(process.env.AGENTBOARD_ENTER_REFRESH_MS)
const enterRefreshDelayMs = Number.isFinite(enterRefreshDelayMsRaw)
  ? enterRefreshDelayMsRaw
  : 1000

const workingGracePeriodMsRaw = Number(process.env.AGENTBOARD_WORKING_GRACE_MS)
const workingGracePeriodMs = Number.isFinite(workingGracePeriodMsRaw)
  ? workingGracePeriodMsRaw
  : 4000

// Max age for History sessions shown in UI (hours).
// The env var name is kept stable across the Inactive -> History rename.
const inactiveSessionMaxAgeHoursRaw = Number(process.env.AGENTBOARD_INACTIVE_MAX_AGE_HOURS)
const historySessionMaxAgeHours = Number.isFinite(inactiveSessionMaxAgeHoursRaw)
  ? inactiveSessionMaxAgeHoursRaw
  : HISTORY_MAX_AGE_DEFAULT_HOURS

// Exclude sessions from certain project directories (comma-separated paths)
// Sessions with projectPath starting with any of these will be filtered out
// Example: AGENTBOARD_EXCLUDE_PROJECTS="/,/tmp" to exclude root and /tmp sessions
const excludeProjects = (process.env.AGENTBOARD_EXCLUDE_PROJECTS || '')
  .split(',')
  .map((p) => p.trim())
  .filter(Boolean)

// Default patterns for sessions that should skip window matching when orphaned.
// These sessions are still tracked in the DB but won't trigger expensive
// ripgrep scans trying to match them to tmux windows.
// Special markers:
//   <codex-exec> - Codex sessions started via `codex exec` (headless)
// Path patterns support trailing * for prefix matching.
const defaultSkipMatchingPatterns = [
  '<codex-exec>',
  '/private/tmp/*',
  '/private/var/folders/*',
  '/var/folders/*',
  '/tmp/*',
]

// Allow override via env var (comma-separated). If set (even empty), replaces defaults.
// Set to empty string to disable skip matching entirely.
const skipMatchingPatternsRaw = process.env.AGENTBOARD_SKIP_MATCHING_PATTERNS
const skipMatchingPatterns = skipMatchingPatternsRaw !== undefined
  ? skipMatchingPatternsRaw.split(',').map((p) => p.trim()).filter(Boolean)
  : defaultSkipMatchingPatterns

// Logging config
const logLevelRaw = process.env.LOG_LEVEL?.toLowerCase()
const logLevel = ['debug', 'info', 'warn', 'error'].includes(logLevelRaw || '')
  ? (logLevelRaw as 'debug' | 'info' | 'warn' | 'error')
  : 'info'
const defaultDataDir = path.join(homeDir, '.agentboard')
const defaultLogFile = path.join(defaultDataDir, 'agentboard.log')
const logFile = process.env.LOG_FILE ?? defaultLogFile
const tmuxServerPidFile =
  process.env.AGENTBOARD_TMUX_PID_FILE ||
  path.join(defaultDataDir, 'tmux-server.pid')

const claudeConfigDir =
  process.env.CLAUDE_CONFIG_DIR || path.join(homeDir, '.claude')
const codexHomeDir =
  process.env.CODEX_HOME || path.join(homeDir, '.codex')

const hostLabel = process.env.AGENTBOARD_HOST?.trim() || os.hostname()
const localSystemUser = os.userInfo().username
const systemUsers = parseSystemUsers(
  process.env.AGENTBOARD_SYSTEM_USERS,
  localSystemUser
)

const systemUserSshHostRaw = process.env.AGENTBOARD_SYSTEM_USER_SSH_HOST?.trim() || '127.0.0.1'
const systemUserSshPortRaw = Number(process.env.AGENTBOARD_SYSTEM_USER_SSH_PORT)
const systemUserSshPort = Number.isInteger(systemUserSshPortRaw) && systemUserSshPortRaw > 0 && systemUserSshPortRaw <= 65535
  ? systemUserSshPortRaw
  : 22
const systemUserSshOpts = process.env.AGENTBOARD_SYSTEM_USER_SSH_OPTS || ''

for (const value of (process.env.AGENTBOARD_SYSTEM_USERS ?? '').split(',')) {
  const username = value.trim()
  if (username && !isValidSystemUsername(username)) {
    console.warn(`[agentboard] Ignoring invalid or forbidden system user: "${username}"`)
  }
}

// RFC 1123 hostname validation
// Each label: 1-63 chars, alphanumeric + hyphen, no leading/trailing hyphen
const HOSTNAME_REGEX = /^([a-zA-Z0-9]|[a-zA-Z0-9][a-zA-Z0-9-]{0,61}[a-zA-Z0-9])(\.([a-zA-Z0-9]|[a-zA-Z0-9][a-zA-Z0-9-]{0,61}[a-zA-Z0-9]))*$/

export function isValidHostname(hostname: string): boolean {
  return hostname.length > 0 && hostname.length <= 253 && HOSTNAME_REGEX.test(hostname)
}

const remoteHosts = (process.env.AGENTBOARD_REMOTE_HOSTS || '')
  .split(',')
  .map((value) => value.trim())
  .filter((value) => {
    if (!value) return false
    if (!isValidHostname(value)) {
      console.warn(`[agentboard] Invalid hostname in AGENTBOARD_REMOTE_HOSTS: "${value}"`)
      return false
    }
    return true
  })

const remotePollMsRaw = Number(process.env.AGENTBOARD_REMOTE_POLL_MS)
// Each poll is an ssh round trip per host; other users' session lists rarely
// need sub-15s freshness.
const remotePollMs = Number.isFinite(remotePollMsRaw) ? remotePollMsRaw : 15000

const remoteTimeoutMsRaw = Number(process.env.AGENTBOARD_REMOTE_TIMEOUT_MS)
const remoteTimeoutMs = Number.isFinite(remoteTimeoutMsRaw) ? remoteTimeoutMsRaw : 4000

const remoteStaleMsRaw = Number(process.env.AGENTBOARD_REMOTE_STALE_MS)
const remoteStaleMs = Number.isFinite(remoteStaleMsRaw)
  ? remoteStaleMsRaw
  : Math.max(remotePollMs * 3, 15000)

const remoteSshOpts = process.env.AGENTBOARD_REMOTE_SSH_OPTS || ''
const remoteAllowControl = process.env.AGENTBOARD_REMOTE_ALLOW_CONTROL === 'true'
// Allow attaching to (viewing/interacting with) remote terminals.
// Defaults to true when remoteAllowControl is enabled; can be set independently.
const remoteAllowAttachRaw = process.env.AGENTBOARD_REMOTE_ALLOW_ATTACH
const remoteAllowAttach = remoteAllowAttachRaw !== undefined
  ? remoteAllowAttachRaw === 'true'
  : remoteAllowControl

const tmuxTimeoutMsRaw = Number(process.env.AGENTBOARD_TMUX_TIMEOUT_MS)
const tmuxTimeoutMs = Number.isFinite(tmuxTimeoutMsRaw) && tmuxTimeoutMsRaw > 0
  ? Math.floor(tmuxTimeoutMsRaw)
  : 3000
const tmuxMutationTimeoutMsRaw = Number(process.env.AGENTBOARD_TMUX_MUTATION_TIMEOUT_MS)
const tmuxMutationTimeoutMs = Number.isFinite(tmuxMutationTimeoutMsRaw) && tmuxMutationTimeoutMsRaw > 0
  ? Math.max(Math.floor(tmuxMutationTimeoutMsRaw), tmuxTimeoutMs)
  : Math.max(tmuxTimeoutMs * 5, 15000)

// Bind address for the server. HOSTNAME doubles as the machine name in many
// environments — containers and some CI images auto-export it — so a value
// that merely echoes os.hostname() is treated as ambient and the localhost
// default is kept instead of silently binding away from 127.0.0.1.
function resolveBindHostname(): string {
  const raw = process.env.HOSTNAME
  if (!raw) return '127.0.0.1'
  if (raw === os.hostname()) {
    console.warn(
      `[agentboard] Ignoring HOSTNAME="${raw}" — it matches the machine hostname, ` +
        'so it was likely auto-exported by the environment. ' +
        'Binding 127.0.0.1; set HOSTNAME=0.0.0.0 to listen on all interfaces.',
    )
    return '127.0.0.1'
  }
  return raw
}

const pasteImageMaxBytesRaw = Number(process.env.AGENTBOARD_PASTE_IMAGE_MAX_BYTES)
const pasteImageMaxBytes = Number.isFinite(pasteImageMaxBytesRaw) && pasteImageMaxBytesRaw > 0
  ? Math.floor(pasteImageMaxBytesRaw)
  : 40 * 1024 * 1024

const tlsCert = process.env.TLS_CERT || ''
const tlsKey = process.env.TLS_KEY || ''
// Sign-ins may last up to a year; browsers cap cookie lifetimes at about 400 days.
const MAX_AUTH_SESSION_HOURS = 24 * 365
const authSessionHoursRaw = Number(process.env.AGENTBOARD_AUTH_SESSION_HOURS)
const authSessionHours = Number.isFinite(authSessionHoursRaw) && authSessionHoursRaw >= 0.25
  ? Math.min(authSessionHoursRaw, MAX_AUTH_SESSION_HOURS)
  : 12
const authSecureCookieRaw = process.env.AGENTBOARD_AUTH_SECURE_COOKIE
const authSecureCookie = authSecureCookieRaw === undefined
  ? Boolean(tlsCert && tlsKey)
  : authSecureCookieRaw === 'true' || authSecureCookieRaw === '1'
const authAllowedHosts = (process.env.AGENTBOARD_ALLOWED_HOSTS || '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean)
const authAllowedOrigins = (process.env.AGENTBOARD_ALLOWED_ORIGINS || '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean)

export function parseBackendServerUrls(rawValue: string | undefined): string[] {
  return (rawValue ?? '')
    .split(/[;,\n]/)
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => {
      try {
        const url = new URL(value)
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
        url.username = ''
        url.password = ''
        url.search = ''
        url.hash = ''
        url.pathname = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '')
        return url.toString().replace(/\/$/, '')
      } catch {
        return null
      }
    })
    .filter((value): value is string => value !== null)
    .filter((value, index, values) => values.indexOf(value) === index)
    .slice(0, 2)
}

const backendServerUrls = parseBackendServerUrls(
  process.env.AGENTBOARD_SERVER_URLS || process.env.AGENTBOARD_DEFAULT_URLS
)

const portProxyDomains = parsePortProxyDomains(
  process.env.AGENTBOARD_PORT_PROXY_DOMAINS || process.env.AGENTBOARD_PORT_PROXY_DOMAIN
)
const portProxyAuth =
  process.env.AGENTBOARD_PORT_PROXY_AUTH === 'true' ||
  process.env.AGENTBOARD_PORT_PROXY_AUTH === '1'
const portScanIntervalMsRaw = Number(process.env.AGENTBOARD_PORT_SCAN_MS)
const portScanIntervalMs = Number.isFinite(portScanIntervalMsRaw) && portScanIntervalMsRaw >= 0
  ? Math.floor(portScanIntervalMsRaw)
  : 3000

export const config = {
  port: Number(process.env.PORT) || 4040,
  hostname: resolveBindHostname(),
  hostLabel,
  localSystemUser,
  systemUsers,
  systemUserSshHost: systemUserSshHostRaw,
  systemUserSshPort,
  systemUserSshOpts,
  tmuxSession: process.env.TMUX_SESSION || 'agentboard',
  refreshIntervalMs: Number(process.env.REFRESH_INTERVAL_MS) || 2000,
  discoverPrefixes: (process.env.DISCOVER_PREFIXES || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean),
  pruneWsSessions: process.env.PRUNE_WS_SESSIONS !== 'false',
  // Prefer tmux window names over session names when displaying externally-discovered
  // sessions. Off by default, since window names often auto-rename to the running
  // process under tmux `automatic-rename on`. Enable when each window has a stable,
  // user-chosen name (e.g. one window per project in a shared session).
  preferWindowName: process.env.AGENTBOARD_PREFER_WINDOW_NAME === 'true',
  // After a reboot (tmux server gone), resume the agent sessions that were
  // running when it died instead of leaving them in the Hibernating rail.
  autoResumeAfterTmuxRestart: process.env.AGENTBOARD_AUTO_RESUME_AFTER_TMUX_RESTART !== 'false',
  // Tell the agents in each workspace slot who works there: install the seat
  // identity hook for Claude, Codex and Antigravity and keep every window's
  // identity in step with its slot profile. Set AGENTBOARD_SEAT_IDENTITY=0
  // (or =false) to disable. Off under NODE_ENV=test unless set to 1: servers
  // started by tests share the real HOME (the hook files) and may reach the
  // user's tmux server, and some tests clear every AGENTBOARD_* variable.
  seatIdentity: process.env.AGENTBOARD_SEAT_IDENTITY === '1' || (
    process.env.NODE_ENV !== 'test' &&
    process.env.AGENTBOARD_SEAT_IDENTITY !== '0' &&
    process.env.AGENTBOARD_SEAT_IDENTITY !== 'false'
  ),
  // Preserve ANSI terminal colors by default. The persisted server setting can
  // override this at startup, including ambient NO_COLOR inherited by Agentboard.
  terminalColorsEnabled: true,
  // Launch agentboard-created windows with Claude Code fullscreen ("no-flicker")
  // rendering enabled, so its mouse features (click-to-expand, click-to-position
  // cursor, wheel scroll) work in the browser terminal. Set
  // AGENTBOARD_CLAUDE_NO_FLICKER=0 (or =false) to disable.
  claudeNoFlicker:
    process.env.AGENTBOARD_CLAUDE_NO_FLICKER !== '0' &&
    process.env.AGENTBOARD_CLAUDE_NO_FLICKER !== 'false',
  terminalMode,
  terminalMonitorTargets: process.env.TERMINAL_MONITOR_TARGETS !== 'false',
  // Allow killing all external (discovered) local sessions from the UI.
  allowKillExternal: process.env.ALLOW_KILL_EXTERNAL === 'true',
  // Safer alternative: allow only external local tmux sessions whose session
  // names begin with one of these comma-separated prefixes.
  allowKillExternalPrefixes: (process.env.ALLOW_KILL_EXTERNAL_PREFIXES || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean),
  // TLS config - set both to enable HTTPS
  tlsCert,
  tlsKey,
  authUsername: process.env.AGENTBOARD_AUTH_USERNAME?.trim() || 'agentboard',
  authPasswordHash: process.env.AGENTBOARD_AUTH_PASSWORD_HASH?.trim() || '',
  authSessionTtlMs: authSessionHours * 60 * 60 * 1000,
  authSecureCookie,
  authAllowedHosts,
  authAllowedOrigins,
  backendServerUrls,
  portProxyDomains,
  portProxyAuth,
  portScanIntervalMs,
  logPollIntervalMs,
  logPollMax,
  rgThreads,
  logMatchWorker,
  logMatchProfile,
  logWatchMode,
  claudeConfigDir,
  codexHomeDir,
  claudeResumeCmd: process.env.CLAUDE_RESUME_CMD || 'claude --resume {sessionId}',
  codexResumeCmd: process.env.CODEX_RESUME_CMD || 'codex resume {sessionId}',
  piResumeCmd: process.env.PI_RESUME_CMD || 'pi --session {logFilePath}',
  agyResumeCmd: process.env.AGY_RESUME_CMD || 'agy --conversation {sessionId}',
  enterRefreshDelayMs,
  workingGracePeriodMs,
  historySessionMaxAgeHours,
  excludeProjects,
  skipMatchingPatterns,
  logLevel,
  logFile,
  tmuxServerPidFile,
  remoteHosts,
  remotePollMs,
  remoteTimeoutMs,
  remoteStaleMs,
  remoteSshOpts,
  remoteAllowControl,
  remoteAllowAttach,
  tmuxTimeoutMs,
  tmuxMutationTimeoutMs,
  pasteImageMaxBytes,
}
