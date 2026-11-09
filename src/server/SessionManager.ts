import fs from 'node:fs'
import path from 'node:path'
import {
  inferAgentType,
  keepShellAfterSessionCommand,
  normalizePaneStartCommand,
  normalizeSessionCreateCommand,
} from './agentDetection'
import { config } from './config'
import { resolveExternalDisplayName } from './displayName'
import { normalizeProjectPath } from './logDiscovery'
import { generateSessionName } from './nameGenerator'
import { logger } from './logger'
import { resolveProjectPath } from './paths'
import { TmuxTimeoutError } from './tmuxTimeout'
import { isLeakedLaunchEnvVar, sanitizedTmuxEnv } from './tmuxEnv'
import { spawnCapture } from './spawnCapture'
import {
  BOOTSTRAP_WINDOW_COMMAND,
  BOOTSTRAP_WINDOW_NAME,
  buildTmuxFormat,
  splitTmuxFields,
  splitTmuxLines,
  withTmuxUtf8Flag,
} from './tmuxFormat'
import {
  inferCachedSessionStatus,
  detectsBackgroundWork,
  detectsPermissionPrompt,
  inferSessionStatus,
  type PaneCacheState,
  VIEW_INPUT_HOLD_MS,
} from './statusInference'
import { getRecentViewInput } from './viewInput'
import { summarizeCompletionOutput } from '../shared/completionSummary'
import { parseCodexTuiMetadata } from './codexTuiMetadata'
import {
  isValidSessionName,
  normalizeSessionName,
  SESSION_NAME_ERROR,
} from './validators'
import type { Session, SessionStatus } from '../shared/types'
import { DEFAULT_SLOT_ID } from '../shared/slots'
import { slotWindowOptionArgs } from './workspaceSlots'

interface WindowInfo {
  id: string
  name: string
  path: string
  activity: number
  creation: number
  command: string
  slot: string
}

type TmuxRunner = (args: string[]) => string
type TmuxAsyncRunner = (args: string[]) => Promise<string>
type NowFn = () => number
type RecoverTmuxSocket = () => boolean
type RememberTmuxServerPid = (pid: number) => void
const TMUX_RECOVERY_SETTLE_MS = 200
const TMUX_RECOVERY_SIGNAL_INTERVAL_MS = 30_000
const VSCODE_MAIN_SCREEN_OPTION = '@agentboard_vscode_main_screen'
let lastTmuxRecoverySignal: { pid: number; sentAt: number } | null = null
type GroupLookupResult =
  | { reliable: true; sessionName: string | null }
  | { reliable: false; sessionName: null }

interface EnsureSessionResult {
  canPruneWsSessions: boolean
  /** True when the base session had to be built from scratch with the
   * bootstrap window, i.e. no prior agentboard tmux session survived. */
  createdBaseSession: boolean
}

interface PaneCapture {
  content: string
  width: number
  height: number
}

type CapturePane = (tmuxWindow: string) => PaneCapture | null

// Cache of pane content, dimensions, and last-changed timestamp for change detection
const paneContentCache = new Map<string, PaneCacheState>()
const WINDOW_LIST_FORMAT = buildTmuxFormat([
  '#{window_id}',
  '#{window_name}',
  '#{pane_current_path}',
  '#{window_activity}',
  '#{window_creation_time}',
  '#{pane_start_command}',
  '#{@agentboard_slot}',
])
const WINDOW_LIST_FORMAT_FALLBACK = buildTmuxFormat([
  '#{window_id}',
  '#{window_name}',
  '#{pane_current_path}',
  '#{window_activity}',
  '#{window_activity}',
  '#{pane_current_command}',
  '#{@agentboard_slot}',
])
const WINDOW_INFO_FORMAT = buildTmuxFormat([
  '#{session_name}',
  '#{window_id}',
  '#{window_index}',
  '#{window_name}',
  '#{pane_current_path}',
])
const SESSION_GROUP_FORMAT = buildTmuxFormat([
  '#{session_name}',
  '#{session_group}',
])
const SESSION_FINGERPRINT_FORMAT = buildTmuxFormat(['#{pid}', '#{session_id}'])
const PANE_DIMENSIONS_FORMAT = buildTmuxFormat([
  '#{pane_width}',
  '#{pane_height}',
])
const TMUX_MUTATION_COMMANDS = new Set([
  'new-session',
  'new-window',
  'kill-window',
  'rename-window',
  'set-environment',
  'set-option',
])

export class SessionManager {
  private sessionName: string
  private runTmux: TmuxRunner
  private runTmuxAsync: TmuxAsyncRunner
  // "<server pid>|<session id>" observed after the last full (sync) ensure.
  // While a cheap async probe still sees it, refresh ticks skip the
  // synchronous has-session/configure/pid spawns that stalled the event loop.
  private ensuredFingerprint: string | null = null
  private configGeneration = 0
  private capturePaneContent: CapturePane
  private now: NowFn
  private displayNameExists: (name: string, excludeSessionId?: string) => boolean
  private mouseMode: boolean
  private mouseModeConfigured = false
  private terminalColorsEnabled: boolean
  private recoverTmuxSocket: RecoverTmuxSocket
  private rememberTmuxServerPid: RememberTmuxServerPid

  constructor(
    sessionName = config.tmuxSession,
    {
      runTmux: runTmuxOverride,
      runTmuxAsync: runTmuxAsyncOverride,
      capturePaneContent: captureOverride,
      now,
      displayNameExists,
      mouseMode = true,
      terminalColorsEnabled = config.terminalColorsEnabled ?? true,
      recoverTmuxSocket: recoverTmuxSocketOverride,
      rememberTmuxServerPid: rememberTmuxServerPidOverride,
    }: {
      runTmux?: TmuxRunner
      runTmuxAsync?: TmuxAsyncRunner
      capturePaneContent?: CapturePane
      now?: NowFn
      displayNameExists?: (name: string, excludeSessionId?: string) => boolean
      mouseMode?: boolean
      terminalColorsEnabled?: boolean
      recoverTmuxSocket?: RecoverTmuxSocket
      rememberTmuxServerPid?: RememberTmuxServerPid
    } = {}
  ) {
    this.sessionName = sessionName
    this.runTmux = runTmuxOverride ?? runTmux
    this.runTmuxAsync =
      runTmuxAsyncOverride ??
      (runTmuxOverride ? async (args) => runTmuxOverride(args) : runTmuxAsync)
    this.capturePaneContent = captureOverride ?? capturePaneWithDimensions
    this.now = now ?? Date.now
    this.displayNameExists = displayNameExists ?? (() => false)
    this.mouseMode = mouseMode
    this.terminalColorsEnabled = terminalColorsEnabled
    // A custom runner normally represents an isolated unit-test tmux model.
    // Do not let those tests inspect or signal the machine's real tmux server.
    this.recoverTmuxSocket =
      recoverTmuxSocketOverride ??
      (runTmuxOverride ? () => false : recoverPersistedTmuxSocket)
    this.rememberTmuxServerPid =
      rememberTmuxServerPidOverride ??
      (runTmuxOverride ? () => {} : persistTmuxServerPid)
  }

  /**
   * Refresh-tick variant of ensureSession. One async probe; only when the
   * session is missing or its server/session identity changed does it fall
   * back to the synchronous full ensure (rare: startup, recreation).
   */
  async ensureSessionAsync(): Promise<EnsureSessionResult> {
    const probed = await this.probeSessionFingerprint()
    if (probed !== null && probed === this.ensuredFingerprint) {
      return { canPruneWsSessions: true, createdBaseSession: false }
    }
    const generation = ++this.configGeneration
    this.ensuredFingerprint = null
    const result = this.ensureSession()
    try {
      const fingerprint = await this.probeSessionFingerprint()
      if (generation === this.configGeneration) {
        this.ensuredFingerprint = fingerprint
      }
    } catch {
      // Leave unrecorded; the next tick takes the full path again.
    }
    return result
  }

  private invalidateEnsuredFingerprint(): void {
    this.configGeneration += 1
    this.ensuredFingerprint = null
  }

  private async probeSessionFingerprint(): Promise<string | null> {
    try {
      // The trailing colon matters: tmux 3.6 resolves a bare `=name` target
      // for display-message without session context, leaving #{session_id}
      // empty, which made every probe miss and fall back to the sync ensure.
      // -u keeps the tab field separator intact under a non-UTF-8 locale.
      const output = await this.runTmuxAsync([
        '-u', 'display-message', '-p', '-t', `=${this.sessionName}:`, SESSION_FINGERPRINT_FORMAT,
      ])
      const fields = splitTmuxFields(output.trim(), 2)
      if (!fields || !fields[0] || !fields[1]) return null
      return `${fields[0]}|${fields[1]}`
    } catch (error) {
      if (error instanceof TmuxTimeoutError) throw error
      return null
    }
  }

  ensureSession(): EnsureSessionResult {
    let canPruneWsSessions = true
    let createdBaseSession = false
    try {
      // Use exact-match (`=` prefix) so a session group with the same name
      // (e.g. created by per-connection `agentboard-ws-*` sessions joined via
      // `new-session -t agentboard`) does NOT satisfy this check. Without
      // exact match, `has-session -t agentboard` returns success whenever any
      // session is in the `agentboard` group, the base session never gets
      // created, and listings filter out every `-ws-` session they see →
      // empty windowSet → live windows get orphaned.
      this.runTmux(['has-session', '-t', `=${this.sessionName}`])
    } catch (error) {
      if (error instanceof TmuxTimeoutError) {
        throw error
      }
      if (!isTmuxSessionAbsentError(error)) {
        throw error
      }

      if (isTmuxConnectionError(error) && this.recoverTmuxSocket()) {
        try {
          this.runTmux(['has-session', '-t', `=${this.sessionName}`])
          this.configureSession()
          this.recordTmuxServerPid()
          return { canPruneWsSessions, createdBaseSession }
        } catch (retryError) {
          if (retryError instanceof TmuxTimeoutError) {
            throw retryError
          }
          if (!isTmuxSessionAbsentError(retryError)) {
            throw retryError
          }

          // The session itself may have been removed while other sessions on
          // the same server survived. Prove that the recovered server is
          // reachable before allowing new-session to run. Otherwise a missing
          // socket would make tmux start a second server and orphan live panes.
          try {
            this.runParsedTmux(['list-sessions', '-F', '#{session_name}'])
          } catch (probeError) {
            if (probeError instanceof TmuxTimeoutError) {
              throw probeError
            }
            if (isTmuxSessionAbsentError(probeError)) {
              throw new Error(
                'A live tmux server did not recreate its socket; refusing to start a replacement server'
              )
            }
            throw probeError
          }
        }
      }

      this.mouseModeConfigured = false

      const groupLookup = this.findSessionInGroup()
      if (groupLookup.sessionName) {
        this.runTmux([
          'new-session', '-d',
          '-s', this.sessionName,
          '-t', `=${groupLookup.sessionName}`,
        ])
      } else {
        canPruneWsSessions = groupLookup.reliable
        // Create the base session with a placeholder window. Tmux requires every
        // session to have at least one window, so we use a known-named window
        // running `tail -f /dev/null`. Listings filter this window out so it's
        // invisible to users.
        this.runTmux([
          'new-session', '-d',
          '-s', this.sessionName,
          '-n', BOOTSTRAP_WINDOW_NAME,
          BOOTSTRAP_WINDOW_COMMAND,
        ])
        createdBaseSession = true
      }
    }
    this.configureSession()
    this.recordTmuxServerPid()
    return { canPruneWsSessions, createdBaseSession }
  }

  private recordTmuxServerPid(): void {
    try {
      const rawPid = this.runParsedTmux([
        'display-message',
        '-p',
        '-t',
        `=${this.sessionName}`,
        '#{pid}',
      ]).trim()
      const pid = Number.parseInt(rawPid, 10)
      if (Number.isSafeInteger(pid) && pid > 1) {
        this.rememberTmuxServerPid(pid)
      }
    } catch (error) {
      logger.warn('tmux_server_pid_record_failed', {
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  // One-time repair for a tmux server daemon that an older agentboard booted
  // with its launch environment (see tmuxEnv.ts): unset the leaked vars from
  // the daemon's global environment so future panes are clean. Guarded on the
  // AGENTBOARD_STATIC_DIR fingerprint — the daemon may be the user's own
  // shared server, and a NODE_ENV they set deliberately must survive; only a
  // daemon whose global env carries our launcher's fingerprint gets scrubbed.
  // Call once at startup, not per refresh tick (each unset is a synchronous
  // tmux spawn). Existing panes keep their env; only new windows benefit.
  scrubLeakedGlobalEnvironment(): string[] {
    let output: string
    try {
      output = this.runTmux(['show-environment', '-g'])
    } catch {
      return []
    }
    const leaked: string[] = []
    let fingerprint = false
    for (const line of splitTmuxLines(output)) {
      // Removed-var markers start with '-'; values containing '=' are split
      // on the first one.
      if (!line || line.startsWith('-')) continue
      const eq = line.indexOf('=')
      if (eq <= 0) continue
      const name = line.slice(0, eq)
      if (name === 'AGENTBOARD_STATIC_DIR') fingerprint = true
      if (isLeakedLaunchEnvVar(name)) leaked.push(name)
    }
    if (!fingerprint) return []
    const scrubbed: string[] = []
    for (const name of leaked) {
      try {
        this.runTmux(['set-environment', '-g', '-u', name])
        scrubbed.push(name)
      } catch {
        // Best-effort: a failed unset just leaves that var for next startup.
      }
    }
    return scrubbed
  }

  private findSessionInGroup(): GroupLookupResult {
    try {
      const output = this.runParsedTmux(['list-sessions', '-F', SESSION_GROUP_FORMAT])
      for (const line of splitTmuxLines(output)) {
        const fields = splitTmuxFields(line, 2)
        if (!fields) {
          continue
        }
        const [sessionName, sessionGroup] = fields
        if (sessionGroup === this.sessionName && sessionName) {
          return { reliable: true, sessionName }
        }
      }
      return { reliable: true, sessionName: null }
    } catch (error) {
      if (error instanceof TmuxTimeoutError) {
        throw error
      }
      if (isTmuxSessionAbsentError(error)) {
        return { reliable: true, sessionName: null }
      }
      if (isTmuxFormatError(error)) {
        return { reliable: false, sessionName: null }
      }
      throw error
    }
  }

  private sessionExists(): boolean {
    try {
      this.runTmux(['has-session', '-t', `=${this.sessionName}`])
      return true
    } catch (error) {
      if (error instanceof TmuxTimeoutError) {
        throw error
      }
      if (isTmuxSessionAbsentError(error)) {
        return false
      }
      throw error
    }
  }

  private configureSession(): void {
    if (!this.mouseModeConfigured) {
      // Setting an option on the base session can propagate it to newer
      // members of the tmux session group. Restore each VS Code client mode
      // afterwards: modern clients use a no-outer-alternate-screen terminfo
      // and need native VS Code mouse handling; legacy clients keep tmux mouse.
      const mouseValue = this.mouseMode ? 'on' : 'off'
      this.applyMouseMode(this.sessionName, mouseValue)
      this.applyVsCodeMouseMode()
      this.mouseModeConfigured = true
    }
    this.applyTerminalColors(this.sessionName, this.terminalColorsEnabled)
  }

  setMouseMode(enabled: boolean): void {
    this.invalidateEnsuredFingerprint()
    const mouseValue = enabled ? 'on' : 'off'
    const previousMouseValue = this.mouseMode ? 'on' : 'off'
    let baseSessionUpdated = false
    const groupedSessionsUpdated: string[] = []

    try {
      // Apply directly so the longer mutation timeout covers the full update
      // path; absent sessions will be configured on the next ensureSession.
      try {
        this.applyMouseMode(this.sessionName, mouseValue)
        baseSessionUpdated = true
      } catch (error) {
        if (error instanceof TmuxTimeoutError) {
          throw error
        }
        if (!isTmuxSessionAbsentError(error)) {
          throw error
        }
        // Session doesn't exist yet, will be applied on next ensureSession.
      }

      // Keep browser websocket groups in sync with the base session toggle.
      // VS Code terminals are restored afterwards according to their client
      // capability marker, rather than inheriting the base session value.
      const wsPrefix = `${this.sessionName}-ws-`
      const vscodePrefix = `${this.sessionName}-ws-vscode-`
      let groupedSessions: string[] = []
      try {
        groupedSessions = this.listSessions().filter((name) =>
          name.startsWith(wsPrefix) && !name.startsWith(vscodePrefix)
        )
      } catch (error) {
        if (isTmuxSessionAbsentError(error)) {
          groupedSessions = []
        } else {
          logger.warn('tmux_mouse_mode_group_discovery_failed', {
            message: error instanceof Error ? error.message : String(error),
            timedOut: error instanceof TmuxTimeoutError,
          })
          throw error
        }
      }

      for (const groupedSession of groupedSessions) {
        try {
          this.applyMouseMode(groupedSession, mouseValue)
          groupedSessionsUpdated.push(groupedSession)
        } catch (error) {
          if (isTmuxSessionAbsentError(error)) {
            // Session may have exited between list-sessions and set-option.
            continue
          }
          logger.warn('tmux_mouse_mode_group_sync_failed', {
            groupedSession,
            message: error instanceof Error ? error.message : String(error),
            timedOut: error instanceof TmuxTimeoutError,
          })
          throw error
        }
      }

      this.applyVsCodeMouseMode()

      this.mouseMode = enabled
      this.mouseModeConfigured = baseSessionUpdated
    } catch (error) {
      this.rollbackMouseMode(previousMouseValue, groupedSessionsUpdated, baseSessionUpdated)
      try {
        this.applyVsCodeMouseMode()
      } catch (restoreError) {
        logger.warn('tmux_mouse_mode_vscode_restore_failed', {
          message: restoreError instanceof Error ? restoreError.message : String(restoreError),
          timedOut: restoreError instanceof TmuxTimeoutError,
        })
      }
      throw error
    }
  }

  private applyMouseMode(target: string, mouseValue: string): void {
    this.runTmux(['set-option', '-t', target, 'mouse', mouseValue])
  }

  private applyVsCodeMouseMode(): void {
    const vscodePrefix = `${this.sessionName}-ws-vscode-`
    let sessions: string[]
    try {
      sessions = this.listSessions().filter((name) => name.startsWith(vscodePrefix))
    } catch (error) {
      if (isTmuxSessionAbsentError(error)) return
      throw error
    }

    for (const sessionName of sessions) {
      try {
        const modernClient = this.runTmux([
          'show-option', '-qv', '-t', sessionName, VSCODE_MAIN_SCREEN_OPTION,
        ]).trim() === 'on'
        // Old extension terminals still use the standard xterm alternate
        // screen, where VS Code maps a mouse-off wheel to cursor Up/Down.
        // Keep those clients usable until their tab is reopened.
        this.applyMouseMode(sessionName, modernClient ? 'off' : 'on')
      } catch (error) {
        if (isTmuxSessionAbsentError(error)) continue
        throw error
      }
    }
  }

  setTerminalColors(enabled: boolean): void {
    this.invalidateEnsuredFingerprint()
    try {
      this.applyTerminalColors(this.sessionName, enabled)
    } catch (error) {
      if (error instanceof TmuxTimeoutError) {
        throw error
      }
      if (!isTmuxSessionAbsentError(error)) {
        throw error
      }
      // Session doesn't exist yet; configureSession applies the value when it
      // is created.
    }
    this.terminalColorsEnabled = enabled
  }

  private applyTerminalColors(target: string, enabled: boolean): void {
    if (enabled) {
      // -r marks NO_COLOR for removal from future pane processes even when it
      // exists in tmux's global environment.
      this.runTmux(['set-environment', '-r', '-t', target, 'NO_COLOR'])
      return
    }
    this.runTmux(['set-environment', '-t', target, 'NO_COLOR', '1'])
  }

  private rollbackMouseMode(
    mouseValue: string,
    groupedSessions: string[],
    baseSessionUpdated: boolean
  ): void {
    for (const groupedSession of [...groupedSessions].reverse()) {
      try {
        this.applyMouseMode(groupedSession, mouseValue)
      } catch (error) {
        if (isTmuxSessionAbsentError(error)) {
          continue
        }
        logger.warn('tmux_mouse_mode_rollback_failed', {
          target: groupedSession,
          message: error instanceof Error ? error.message : String(error),
          timedOut: error instanceof TmuxTimeoutError,
        })
      }
    }

    if (!baseSessionUpdated) {
      return
    }

    try {
      this.applyMouseMode(this.sessionName, mouseValue)
    } catch (error) {
      if (isTmuxSessionAbsentError(error)) {
        return
      }
      logger.warn('tmux_mouse_mode_rollback_failed', {
        target: this.sessionName,
        message: error instanceof Error ? error.message : String(error),
        timedOut: error instanceof TmuxTimeoutError,
      })
    }
  }

  listWindows(): Session[] {
    // Don't create the session just to list windows — that would leave an
    // orphan shell window (e.g. "zsh") visible in the UI.  Only configure
    // mouse mode when the session already exists.
    const exists = this.sessionExists()
    if (exists) {
      this.configureSession()
    }

    const managed = exists
      ? this.listWindowsForSession(this.sessionName, 'managed')
      : []
    const externals = this.listExternalWindows()
    const allSessions = [...managed, ...externals]

    // Clean up cache entries for windows that no longer exist
    const currentWindows = new Set(allSessions.map((s) => s.tmuxWindow))
    for (const key of paneContentCache.keys()) {
      if (!currentWindows.has(key)) {
        paneContentCache.delete(key)
      }
    }

    return allSessions
  }

  createWindow(
    projectPath: string,
    name?: string,
    command?: string,
    options?: { excludeSessionId?: string; slot?: string }
  ): Session {
    const sessionExisted = this.sessionExists()

    const resolvedPath = resolveProjectPath(projectPath)
    if (!resolvedPath) {
      throw new Error('Project path is required')
    }

    if (!fs.existsSync(resolvedPath)) {
      throw new Error(`Project path does not exist: ${resolvedPath}`)
    }

    const existingSessions = sessionExisted
      ? this.listWindowsForSession(this.sessionName, 'managed')
      : []
    const existingWindowNames = new Set(
      existingSessions.map((session) => session.name)
    )
    const existingWindowIds = new Set(
      existingSessions.map((session) => session.tmuxWindow)
    )

    // Check both tmux windows and DB for name collisions
    const excludeSessionId = options?.excludeSessionId
    const nameExists = (n: string) =>
      existingWindowNames.has(n) || this.displayNameExists(n, excludeSessionId)

    let baseName = name?.trim()
    if (baseName) {
      baseName = baseName.replace(/\s+/g, '-')
    } else {
      // Generate random name, retry if collision with tmux windows or DB
      do {
        baseName = generateSessionName()
      } while (nameExists(baseName))
    }
    this.assertNotReservedWindowName(baseName)

    const finalCommand = normalizeSessionCreateCommand(command)
    const paneCommand = keepShellAfterSessionCommand(finalCommand)
    const finalName = this.findAvailableName(baseName, existingWindowNames, nameExists)

    // Start the agent with Claude Code fullscreen ("no-flicker") rendering so its
    // mouse features work in the browser terminal. tmux `-e` sets the pane env
    // (tmux >= 3.0); the launched command inherits it. Harmless for non-Claude commands.
    const noFlickerEnv = config.claudeNoFlicker ? ['-e', 'CLAUDE_CODE_NO_FLICKER=1'] : []
    // Apply the color preference to the pane creation itself. In the missing-session
    // path the agent starts before configureSession() can update the session environment.
    const terminalColorEnv = [
      '-e',
      `NO_COLOR=${this.terminalColorsEnabled ? '' : '1'}`,
    ]

    if (!sessionExisted) {
      // Create session + window in one step to avoid orphan shell window
      this.runTmux([
        'new-session', '-d',
        ...noFlickerEnv,
        ...terminalColorEnv,
        '-s', this.sessionName,
        '-n', finalName,
        '-c', resolvedPath,
        paneCommand,
      ])
      this.configureSession()
    } else {
      this.runTmux([
        'new-window',
        ...noFlickerEnv,
        ...terminalColorEnv,
        // The trailing colon is tmux's atomic "next unused index" target.
        // A bare session name resolves to its current window and can fail with
        // "index N in use" when that window already occupies the target slot.
        '-t', `${this.sessionName}:`,
        '-n', finalName,
        '-c', resolvedPath,
        paneCommand,
      ])
    }

    // Retry finding the created window - tmux may have slight delay making it visible
    const maxRetries = 20
    const retryDelayMs = 50
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const sessions = this.listWindowsForSession(this.sessionName, 'managed')
      let created = sessions.find((session) => session.name === finalName)

      if (!created) {
        // Fallback: identify the new window by diffing IDs (handles auto-rename)
        const newWindows = sessions.filter(
          (session) => !existingWindowIds.has(session.tmuxWindow)
        )
        if (newWindows.length === 1) {
          created = newWindows[0]
        } else if (newWindows.length > 1) {
          const normalizedPath = normalizeProjectPath(resolvedPath)
          const commandToken = finalCommand.split(/\s+/)[0] || ''
          created =
            newWindows.find(
              (session) =>
                session.projectPath === normalizedPath &&
                (commandToken ? session.command?.includes(commandToken) : true)
            ) ??
            newWindows.find(
              (session) => session.projectPath === normalizedPath
            ) ??
            newWindows.find(
              (session) =>
                commandToken ? session.command?.includes(commandToken) : false
            ) ??
            newWindows[0]
        }
      }

      if (created) {
        return this.tagWindowSlot(created, options?.slot)
      }

      // Window not visible yet - wait and retry (except on last attempt)
      if (attempt < maxRetries) {
        Bun.sleepSync(retryDelayMs)
      }
    }

    throw new Error('Failed to create tmux window')
  }

  /** Record the creating workspace slot on the window so every listing reports it. */
  private tagWindowSlot(session: Session, slot: string | undefined): Session {
    if (!slot || slot === DEFAULT_SLOT_ID) return session
    this.setWindowSlot(session.tmuxWindow, slot)
    return { ...session, slot }
  }

  /** Move a window to a workspace slot (the default slot clears the tag). */
  setWindowSlot(tmuxWindow: string, slot: string): void {
    this.runTmux(slotWindowOptionArgs(tmuxWindow, slot))
  }

  setWindowOption(tmuxWindow: string, option: string, value: string): void {
    this.runTmux(['set-option', '-w', '-t', tmuxWindow, option, value])
  }

  killWindow(tmuxWindow: string): void {
    const separator = tmuxWindow.lastIndexOf(':')
    if (separator <= 0 || separator === tmuxWindow.length - 1) {
      throw new Error(`Invalid tmux window target: ${tmuxWindow}`)
    }
    const expectedSession = tmuxWindow.slice(0, separator)
    const expectedWindow = tmuxWindow.slice(separator + 1)
    const info = this.runParsedTmux([
      'display-message',
      '-t',
      tmuxWindow,
      '-p',
      WINDOW_INFO_FORMAT,
    ])
    const parts = splitTmuxFields(info.trim(), 5)
    if (!parts) {
      throw new Error(`Unable to resolve tmux window target: ${tmuxWindow}`)
    }
    const [actualSession, actualWindowId, actualWindowIndex, name, projectPath] = parts
    const windowMatches = expectedWindow.startsWith('@')
      ? actualWindowId === expectedWindow
      : actualWindowIndex === expectedWindow
    if (actualSession !== expectedSession || !windowMatches) {
      throw new Error(
        `Refusing to kill ${tmuxWindow}; tmux resolved it as ${actualSession}:${actualWindowId}`
      )
    }

    logger.info('window_killed', { tmuxWindow, name, path: projectPath })
    this.runTmux(['kill-window', '-t', tmuxWindow])
    paneContentCache.delete(tmuxWindow)
  }

  renameWindow(tmuxWindow: string, newName: string): void {
    const trimmed = normalizeSessionName(newName)
    if (!trimmed) {
      throw new Error('Name cannot be empty')
    }

    if (!isValidSessionName(trimmed)) {
      throw new Error(SESSION_NAME_ERROR)
    }
    this.assertNotReservedWindowName(trimmed)

    const sessionName = this.resolveSessionName(tmuxWindow)
    const targetWindowId = this.extractWindowId(tmuxWindow)
    const existingNames = new Set(
      this.listWindowsForSession(sessionName, 'managed')
        .filter((s) => this.extractWindowId(s.tmuxWindow) !== targetWindowId)
        .map((s) => s.name)
    )

    if (existingNames.has(trimmed)) {
      throw new Error(`A session named "${trimmed}" already exists`)
    }

    this.runTmux(['rename-window', '-t', tmuxWindow, trimmed])
  }

  private listExternalWindows(): Session[] {
    const wsPrefix = `${this.sessionName}-ws-`
    const allSessions = this.listSessions().filter(
      (sessionName) => !sessionName.startsWith(wsPrefix)
    )
    const sessions =
      config.discoverPrefixes.length === 0
        ? allSessions.filter((sessionName) => sessionName !== this.sessionName)
        : allSessions.filter((sessionName) =>
            config.discoverPrefixes.some((prefix) =>
              sessionName.startsWith(prefix)
            )
          )

    return sessions.flatMap((sessionName) =>
      this.listWindowsForSession(sessionName, 'external')
    )
  }

  private listSessions(): string[] {
    try {
      const output = this.runParsedTmux(['list-sessions', '-F', '#{session_name}'])
      return splitTmuxLines(output)
    } catch (error) {
      if (error instanceof TmuxTimeoutError) {
        throw error
      }
      if (isTmuxSessionAbsentError(error)) {
        return []
      }
      throw error
    }
  }

  private listWindowsForSession(
    sessionName: string,
    source: Session['source']
  ): Session[] {
    const output = this.listWindowOutput(sessionName)

    return splitTmuxLines(output)
      .flatMap((line) => {
        const window = parseWindow(line)
        return window ? [window] : []
      })
      // Hide the placeholder window that keeps the base session alive.
      .filter((window) => !this.isBootstrapWindow(sessionName, window))
      .map((window) => {
        const tmuxWindow = `${sessionName}:${window.id}`
        const creationTimestamp = window.creation
          ? window.creation * 1000
          : this.now()
        const { status, lastChanged, activitySummary, content } = inferStatus(
          tmuxWindow,
          this.capturePaneContent,
          this.now
        )
        // For external sessions, use session name as display name (more meaningful than window name).
        // With AGENTBOARD_PREFER_WINDOW_NAME=true, use window name when distinct from session name.
        const displayName = source === 'external'
          ? resolveExternalDisplayName(sessionName, window.name, config.preferWindowName)
          : window.name
        const normalizedPath = normalizeProjectPath(window.path)
        const agentType = inferAgentType(window.command)
        const backgroundWork = Boolean(agentType && content && detectsBackgroundWork(content))
        const tuiMetadata = agentType === 'codex'
          ? parseCodexTuiMetadata(content)
          : null
        return {
          id: `${sessionName}:${window.id}`,
          name: displayName,
          tmuxWindow,
          projectPath: normalizedPath || window.path,
          status: backgroundWork && status === 'waiting' ? 'working' : status,
          lastActivity: new Date(lastChanged).toISOString(),
          createdAt: new Date(creationTimestamp).toISOString(),
          agentType,
          source,
          command: window.command || undefined,
          slot: window.slot || undefined,
          model: tuiMetadata?.model,
          reasoningEffort: tuiMetadata?.reasoningEffort,
          serviceTier: tuiMetadata?.serviceTier,
          activitySummary,
          backgroundWork,
          backgroundOnly: backgroundWork && status === 'waiting',
        }
      })
  }

  private listWindowOutput(sessionName: string): string {
    const args = ['list-windows', '-t', sessionName, '-F']

    try {
      return this.runParsedTmux([...args, WINDOW_LIST_FORMAT])
    } catch (error) {
      if (!isTmuxFormatError(error)) {
        throw error
      }
    }

    return this.runParsedTmux([...args, WINDOW_LIST_FORMAT_FALLBACK])
  }

  private findAvailableName(
    base: string,
    existing: Set<string>,
    nameExists?: (name: string) => boolean
  ): string {
    const checkExists = nameExists ?? ((n: string) => existing.has(n))

    if (!checkExists(base)) {
      return base
    }

    // If base already ends with -N, strip it and increment from there
    const suffixMatch = base.match(/^(.+)-(\d+)$/)
    const baseName = suffixMatch ? suffixMatch[1] : base
    let suffix = suffixMatch ? Number.parseInt(suffixMatch[2], 10) + 1 : 2

    while (checkExists(`${baseName}-${suffix}`)) {
      suffix += 1
    }

    return `${baseName}-${suffix}`
  }

  private assertNotReservedWindowName(name: string): void {
    if (name === BOOTSTRAP_WINDOW_NAME) {
      throw new Error(`"${BOOTSTRAP_WINDOW_NAME}" is reserved`)
    }
  }

  private isBootstrapWindow(sessionName: string, window: WindowInfo): boolean {
    return (
      sessionName === this.sessionName &&
      window.name === BOOTSTRAP_WINDOW_NAME
    )
  }

  private resolveSessionName(tmuxWindow: string): string {
    const colonIndex = tmuxWindow.indexOf(':')
    if (colonIndex > 0) {
      return tmuxWindow.slice(0, colonIndex)
    }

    const resolved = this.runParsedTmux([
      'display-message',
      '-p',
      '-t',
      tmuxWindow,
      '#{session_name}',
    ]).trim()

    if (!resolved) {
      throw new Error('Unable to resolve session for window')
    }

    return resolved
  }

  private extractWindowId(tmuxWindow: string): string {
    const parts = tmuxWindow.split(':')
    const windowTarget = parts[parts.length - 1] || tmuxWindow
    const paneSplit = windowTarget.split('.')
    return paneSplit[0] || windowTarget
  }

  private runParsedTmux(args: string[]): string {
    return this.runTmux(withTmuxUtf8Flag(args))
  }
}

function parseWindow(line: string): WindowInfo | null {
  const parts = splitTmuxFields(line, 7)
  if (!parts) {
    return null
  }

  const [id, name, panePath, activityRaw, creationRaw, command, slot] = parts
  const activity = Number.parseInt(activityRaw || '0', 10)
  const creation = Number.parseInt(creationRaw || '0', 10)

  return {
    id: id || '',
    name: name || 'unknown',
    path: panePath || '',
    activity: Number.isNaN(activity) ? 0 : activity,
    creation: Number.isNaN(creation) ? 0 : creation,
    command: normalizePaneStartCommand(command || ''),
    slot: slot || '',
  }
}

/** Non-blocking twin of runTmux: same timeouts, env and error messages. */
export async function runTmuxAsync(args: string[]): Promise<string> {
  const command = getTmuxCommand(args)
  const timeout = TMUX_MUTATION_COMMANDS.has(command)
    ? config.tmuxMutationTimeoutMs
    : config.tmuxTimeoutMs
  const result = await spawnCapture(['tmux', ...args], {
    env: sanitizedTmuxEnv(),
    timeoutMs: timeout,
  })
  if (result.timedOut) {
    throw new TmuxTimeoutError(command, timeout)
  }
  if (result.exitCode !== 0) {
    throw new Error(result.stderr || 'tmux command failed')
  }
  return result.stdout
}

function runTmux(args: string[]): string {
  const command = getTmuxCommand(args)
  const timeout = TMUX_MUTATION_COMMANDS.has(command)
    ? config.tmuxMutationTimeoutMs
    : config.tmuxTimeoutMs
  const result = Bun.spawnSync(['tmux', ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    timeout,
    // If this call boots the tmux server daemon (new-session with no server
    // running), the daemon keeps this environment as its global environment
    // forever and every future pane inherits it — so hand it a sanitized one.
    env: sanitizedTmuxEnv(),
  })
  if (result.signalCode === 'SIGTERM' || result.exitCode === null) {
    throw new TmuxTimeoutError(command, timeout)
  }

  if (result.exitCode !== 0) {
    const error = result.stderr.toString() || 'tmux command failed'
    throw new Error(error)
  }

  return result.stdout.toString()
}

function persistTmuxServerPid(pid: number): void {
  const pidFile = config.tmuxServerPidFile
  const directory = path.dirname(pidFile)
  const temporaryFile = `${pidFile}.${process.pid}.tmp`
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })

  if (readPersistedTmuxServerPid(pidFile) === pid) {
    return
  }

  fs.writeFileSync(temporaryFile, `${pid}\n`, { mode: 0o600 })
  fs.renameSync(temporaryFile, pidFile)
}

function recoverPersistedTmuxSocket(): boolean {
  const pid = readPersistedTmuxServerPid(config.tmuxServerPidFile)
  if (pid === null || !isTmuxServerProcess(pid)) {
    return false
  }

  const now = Date.now()
  if (
    lastTmuxRecoverySignal?.pid === pid &&
    now - lastTmuxRecoverySignal.sentAt < TMUX_RECOVERY_SIGNAL_INTERVAL_MS
  ) {
    return true
  }

  try {
    process.kill(pid, 'SIGUSR1')
    lastTmuxRecoverySignal = { pid, sentAt: now }
    // tmux recreates a removed socket asynchronously after SIGUSR1. Give it
    // the same short settle window used by the launchd watchdog before the
    // caller probes the socket again.
    Bun.sleepSync(TMUX_RECOVERY_SETTLE_MS)
    return true
  } catch {
    return false
  }
}

function readPersistedTmuxServerPid(pidFile: string): number | null {
  try {
    const pid = Number.parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10)
    return Number.isSafeInteger(pid) && pid > 1 ? pid : null
  } catch {
    return null
  }
}

function isTmuxServerProcess(pid: number): boolean {
  try {
    process.kill(pid, 0)
  } catch {
    return false
  }

  const result = Bun.spawnSync(['ps', '-p', String(pid), '-o', 'comm='], {
    stdout: 'pipe',
    stderr: 'ignore',
    timeout: config.tmuxTimeoutMs,
  })
  if (result.exitCode !== 0) {
    return false
  }

  const command = path.basename(result.stdout.toString().trim())
  return command === 'tmux' || command.startsWith('tmux:')
}

function getTmuxCommand(args: string[]): string {
  return args[0] === '-u' ? args[1] ?? 'command' : args[0] ?? 'command'
}

function isTmuxConnectionError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }

  const message = error.message.toLowerCase()
  return (
    message.includes('failed to connect to server') ||
    message.includes('no server running') ||
    (
      message.includes('error connecting to ') &&
      (
        message.includes('no such file or directory') ||
        message.includes('connection refused')
      )
    )
  )
}

function isTmuxSessionAbsentError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }

  const message = error.message.toLowerCase()
  return (
    message.includes("can't find session") ||
    message.includes('session not found') ||
    isTmuxConnectionError(error)
  )
}

function isTmuxFormatError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }

  const message = error.message.toLowerCase()
  return (
    message.includes('unknown format') ||
    message.includes('invalid format') ||
    message.includes('unknown variable')
  )
}

interface StatusResult {
  status: SessionStatus
  lastChanged: number
  activitySummary?: string
  content?: string
}

function inferStatus(
  tmuxWindow: string,
  capture: CapturePane = capturePaneWithDimensions,
  now: NowFn = Date.now
): StatusResult {
  const currentTime = now()
  const cached = paneContentCache.get(tmuxWindow)
  const pane = capture(tmuxWindow)
  if (pane === null) {
    const fallback = inferCachedSessionStatus({
      prev: cached,
      now: currentTime,
      workingGracePeriodMs: config.workingGracePeriodMs,
    })
    if (!fallback) {
      return { status: 'unknown', lastChanged: currentTime }
    }
    paneContentCache.set(tmuxWindow, fallback.nextCache)
    return {
      status: fallback.status,
      lastChanged: fallback.lastChanged,
      activitySummary: summarizeCompletionOutput(fallback.nextCache.content),
      content: fallback.nextCache.content,
    }
  }

  const result = inferSessionStatus({
    prev: cached,
    next: pane,
    now: currentTime,
    workingGracePeriodMs: config.workingGracePeriodMs,
    viewInputAt: getRecentViewInput(VIEW_INPUT_HOLD_MS, currentTime)[tmuxWindow],
  })

  paneContentCache.set(tmuxWindow, result.nextCache)

  return {
    status: result.status,
    lastChanged: result.lastChanged,
    activitySummary: summarizeCompletionOutput(pane.content),
    content: pane.content,
  }
}

function capturePaneWithDimensions(tmuxWindow: string): PaneCapture | null {
  try {
    const dimsResult = Bun.spawnSync(
      ['tmux',
        ...withTmuxUtf8Flag([
        'display-message',
        '-t',
        tmuxWindow,
        '-p',
        PANE_DIMENSIONS_FORMAT,
      ])],
      {
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: config.tmuxTimeoutMs,
      }
    )
    if (dimsResult.signalCode === 'SIGTERM' || dimsResult.exitCode === null) {
      return null
    }
    if (dimsResult.exitCode !== 0) {
      return null
    }

    const parts = splitTmuxFields(
      dimsResult.stdout
      .toString()
      .trim(),
      2
    )
    if (!parts) {
      return null
    }
    const [widthText, heightText] = parts
    const width = Number.parseInt(widthText ?? '', 10) || 80
    const height = Number.parseInt(heightText ?? '', 10) || 24

    // Use -J to unwrap lines and only capture visible content (no scrollback)
    // This prevents false positives from scrollback buffer changes on window focus
    const result = Bun.spawnSync(
      ['tmux', ...withTmuxUtf8Flag([
        'capture-pane',
        '-t',
        tmuxWindow,
        '-p',
        '-J',
      ])],
      {
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: config.tmuxTimeoutMs,
      }
    )
    if (result.signalCode === 'SIGTERM' || result.exitCode === null) {
      return null
    }
    if (result.exitCode !== 0) {
      return null
    }
    // Only compare last 30 lines to avoid scrollback noise
    // First strip trailing empty lines so the "last 30" are actual content
    const lines = result.stdout.toString().split('\n')
    while (lines.length > 0 && lines[lines.length - 1].trim() === '') {
      lines.pop()
    }
    const content = lines.slice(-30).join('\n')
    return { content, width, height }
  } catch {
    return null
  }
}

// Re-export for external use
export { detectsPermissionPrompt } from './statusInference'
