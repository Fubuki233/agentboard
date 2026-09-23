import { execFile } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { inferAgentType, normalizePaneStartCommand } from '../../../src/server/agentDetection'
import { parseCodexTuiMetadata } from '../../../src/server/codexTuiMetadata'
import {
  inferSessionStatus,
  type PaneCacheState,
} from '../../../src/server/statusInference'
import { summarizeCompletionOutput } from '../../../src/shared/completionSummary'
import type {
  AgentSession,
  LocalSessionSettings,
  Session,
  SessionDatabaseRecord,
  SessionSnapshot,
} from './types'

const FIELD_SEPARATOR = '\t'
const WINDOW_FORMAT = [
  '#{window_id}',
  '#{window_index}',
  '#{window_name}',
  '#{pane_current_path}',
  '#{window_activity}',
  '#{window_creation_time}',
  '#{pane_start_command}',
].join(FIELD_SEPARATOR)
const DIMENSIONS_FORMAT = ['#{pane_width}', '#{pane_height}'].join(FIELD_SEPARATOR)
const BOOTSTRAP_WINDOW_NAME = '__agentboard_root__'
const MAX_PROCESS_OUTPUT_BYTES = 4 * 1024 * 1024

export type TmuxRunner = (args: string[], timeoutMs: number) => Promise<string>
export type HelperRunner = (
  helperPath: string,
  args: string[],
  timeoutMs: number,
) => Promise<string>

export interface LocalSessionSourceOptions {
  runTmux?: TmuxRunner
  runHelper?: HelperRunner
  helperPath?: string
  now?: () => number
  hostname?: () => string
}

interface TmuxWindow {
  id: string
  index: number
  name: string
  projectPath: string
  activitySeconds: number
  creationSeconds: number
  command: string
}

interface PaneSnapshot {
  content: string
  width: number
  height: number
}

interface DatabaseListResult {
  ok: boolean
  available?: boolean
  records?: SessionDatabaseRecord[]
  error?: string
}

interface DatabaseActionResult {
  ok: boolean
  error?: string
  tmuxWindow?: string
}

export type LocalSessionErrorKind =
  | 'tmux-unavailable'
  | 'tmux-timeout'
  | 'tmux-error'
  | 'lifecycle-unavailable'
  | 'lifecycle-error'

export class LocalSessionError extends Error {
  constructor(
    readonly kind: LocalSessionErrorKind,
    message: string,
  ) {
    super(message)
    this.name = 'LocalSessionError'
  }
}

export class LocalSessionSource {
  private readonly paneCache = new Map<string, PaneCacheState>()
  private readonly runTmux: TmuxRunner
  private readonly runHelper: HelperRunner
  private readonly helperPath?: string
  private readonly now: () => number
  private readonly hostname: () => string

  constructor(
    private readonly settings: () => LocalSessionSettings,
    options: LocalSessionSourceOptions = {},
  ) {
    this.runTmux = options.runTmux ?? executeTmux
    this.runHelper = options.runHelper ?? executeBunHelper
    this.helperPath = options.helperPath
    this.now = options.now ?? Date.now
    this.hostname = options.hostname ?? os.hostname
  }

  async sessions(): Promise<SessionSnapshot> {
    const settings = this.settings()
    const tmuxSession = settings.tmuxSession.trim() || 'agentboard'
    const [windows, database] = await Promise.all([
      this.listWindows(tmuxSession, settings.commandTimeoutMs),
      this.listDatabaseRecords(settings),
    ])
    const records = database.records ?? []
    const recordsByWindow = new Map(
      records
        .filter((record) => record.currentWindow)
        .map((record) => [record.currentWindow!, record]),
    )
    const sessions = await Promise.all(
      windows.map((window) => {
        const tmuxWindow = `${tmuxSession}:${window.id}`
        return this.toSession(
          tmuxSession,
          window,
          settings,
          // `current_window` used to store `${session}:${window_index}`. Newer
          // records use the stable tmux window ID (`@...`). Keep both forms
          // readable so the sidebar retains existing titles and lifecycle data.
          recordsByWindow.get(tmuxWindow) ??
            recordsByWindow.get(`${tmuxSession}:${window.index}`),
        )
      }),
    )
    const currentWindows = new Set(sessions.map((session) => session.tmuxWindow))
    for (const target of this.paneCache.keys()) {
      if (!currentWindows.has(target)) this.paneCache.delete(target)
    }
    const host = this.hostname()
    return {
      sessions,
      sleeping: records
        .filter((record) => !record.currentWindow && record.isPinned)
        .map((record) => toDormantSession(record, host)),
      history: records
        .filter((record) => !record.currentWindow && !record.isPinned)
        .map((record) => toDormantSession(record, host)),
      tmuxSession,
      host,
      lifecycleAvailable: database.available === true,
      ...(database.error ? { lifecycleError: database.error } : {}),
    }
  }

  async hibernate(session: Session): Promise<void> {
    if (!session.agentSessionId) {
      throw new LocalSessionError(
        'lifecycle-error',
        'This tmux window is not linked to an Agentboard history record yet.',
      )
    }
    await this.runDatabaseAction('hibernate', [
      session.agentSessionId,
      session.tmuxWindow,
      session.command || '',
    ])
  }

  async close(session: Session): Promise<void> {
    if (!session.agentSessionId) {
      try {
        await this.runTmux(
          ['-u', 'kill-window', '-t', session.tmuxWindow],
          this.settings().commandTimeoutMs,
        )
        return
      } catch (error) {
        throw mapTmuxError(error)
      }
    }
    await this.runDatabaseAction('close', [session.agentSessionId, session.tmuxWindow])
  }

  async wake(sessionId: string): Promise<void> {
    await this.runDatabaseAction('wake', [sessionId, this.settings().tmuxSession])
  }

  async moveToHistory(sessionId: string): Promise<void> {
    await this.runDatabaseAction('move-history', [sessionId])
  }

  private async listDatabaseRecords(
    settings: LocalSessionSettings,
  ): Promise<DatabaseListResult> {
    if (!this.helperPath) {
      return {
        ok: false,
        available: false,
        error: 'Session history helper is not available in this extension build.',
      }
    }
    try {
      const output = await this.runHelper(this.helperPath, [
        'list',
        settings.databasePath,
        String(settings.historyMaxAgeHours),
      ], settings.commandTimeoutMs)
      const result = parseHelperResult<DatabaseListResult>(output)
      if (!result.ok) {
        return { ...result, available: false, error: result.error || 'Unable to read session history.' }
      }
      return result
    } catch (error) {
      return {
        ok: false,
        available: false,
        error: helperErrorMessage(error),
      }
    }
  }

  private async runDatabaseAction(action: string, args: string[]): Promise<void> {
    if (!this.helperPath) {
      throw new LocalSessionError(
        'lifecycle-unavailable',
        'Session lifecycle helper is not available in this extension build.',
      )
    }
    let output: string
    try {
      const settings = this.settings()
      output = await this.runHelper(this.helperPath, [
        action,
        settings.databasePath,
        ...args,
      ], Math.max(settings.commandTimeoutMs, 15_000))
    } catch (error) {
      throw new LocalSessionError('lifecycle-unavailable', helperErrorMessage(error))
    }
    const result = parseHelperResult<DatabaseActionResult>(output)
    if (!result.ok) {
      throw new LocalSessionError(
        'lifecycle-error',
        result.error || 'Agentboard session operation failed.',
      )
    }
  }

  private async listWindows(tmuxSession: string, timeoutMs: number): Promise<TmuxWindow[]> {
    let output: string
    try {
      output = await this.runTmux([
        '-u', 'list-windows', '-t', tmuxSession, '-F', WINDOW_FORMAT,
      ], timeoutMs)
    } catch (error) {
      if (isMissingTmuxSession(error)) return []
      throw mapTmuxError(error)
    }

    return splitLines(output).flatMap((line) => {
      const fields = line.split(FIELD_SEPARATOR)
      if (fields.length !== 7) return []
      const [id, index, name, projectPath, activity, creation, command] = fields
      if (!id || name === BOOTSTRAP_WINDOW_NAME) return []
      return [{
        id,
        index: numberOrZero(index),
        name: name || 'unknown',
        projectPath: projectPath || '',
        activitySeconds: numberOrZero(activity),
        creationSeconds: numberOrZero(creation),
        command: normalizePaneStartCommand(command || ''),
      }]
    })
  }

  private async toSession(
    tmuxSession: string,
    window: TmuxWindow,
    settings: LocalSessionSettings,
    record?: SessionDatabaseRecord,
  ): Promise<Session> {
    const tmuxWindow = `${tmuxSession}:${window.id}`
    const pane = await this.capturePane(tmuxWindow, settings.commandTimeoutMs)
    const currentTime = this.now()
    const previous = this.paneCache.get(tmuxWindow)
    let status: Session['status'] = 'unknown'
    let lastChanged = window.activitySeconds > 0
      ? window.activitySeconds * 1000
      : currentTime
    let content: string | undefined

    if (pane) {
      const result = inferSessionStatus({
        prev: previous,
        next: pane,
        now: currentTime,
        workingGracePeriodMs: settings.workingGracePeriodMs,
      })
      this.paneCache.set(tmuxWindow, result.nextCache)
      status = result.status
      lastChanged = result.lastChanged
      content = pane.content
    }

    const agentType = record?.agentType ?? inferAgentType(window.command)
    const tuiMetadata = agentType === 'codex'
      ? parseCodexTuiMetadata(content)
      : null
    const projectPath = record?.projectPath || window.projectPath
    return {
      id: tmuxWindow,
      name: record?.displayName || window.name,
      tmuxWindow,
      projectPath: projectPath ? path.normalize(projectPath) : projectPath,
      status,
      lastActivity: new Date(lastChanged).toISOString(),
      createdAt: record?.createdAt || new Date(
        window.creationSeconds > 0 ? window.creationSeconds * 1000 : currentTime,
      ).toISOString(),
      agentType,
      source: 'managed',
      host: this.hostname(),
      command: window.command || record?.launchCommand,
      model: tuiMetadata?.model,
      reasoningEffort: tuiMetadata?.reasoningEffort,
      serviceTier: tuiMetadata?.serviceTier,
      agentSessionId: record?.sessionId,
      agentSessionName: record?.displayName,
      logFilePath: record?.logFilePath,
      lastUserMessage: record?.lastUserMessage,
      activitySummary: summarizeCompletionOutput(content),
      isPinned: record?.isPinned,
    }
  }

  private async capturePane(
    tmuxWindow: string,
    timeoutMs: number,
  ): Promise<PaneSnapshot | null> {
    try {
      const dimensions = await this.runTmux([
        '-u', 'display-message', '-t', tmuxWindow, '-p', DIMENSIONS_FORMAT,
      ], timeoutMs)
      const [widthText, heightText] = dimensions.trim().split(FIELD_SEPARATOR)
      if (!widthText || !heightText) return null
      const content = await this.runTmux([
        '-u', 'capture-pane', '-t', tmuxWindow, '-p', '-J',
      ], timeoutMs)
      const lines = content.split('\n')
      while (lines.at(-1)?.trim() === '') lines.pop()
      return {
        content: lines.slice(-30).join('\n'),
        width: Number.parseInt(widthText, 10) || 80,
        height: Number.parseInt(heightText, 10) || 24,
      }
    } catch {
      return null
    }
  }
}

export function userMessageForLocalSessionError(error: unknown): string {
  if (!(error instanceof LocalSessionError)) {
    return 'Unable to inspect tmux in the remote VS Code environment.'
  }
  switch (error.kind) {
    case 'tmux-unavailable':
      return 'tmux is not installed or is not available in the remote extension host PATH.'
    case 'tmux-timeout':
      return 'tmux did not respond in time. Check the remote tmux server and refresh.'
    default:
      return error.message
  }
}

function toDormantSession(record: SessionDatabaseRecord, host: string): AgentSession {
  return {
    sessionId: record.sessionId,
    logFilePath: record.logFilePath,
    projectPath: record.projectPath,
    agentType: record.agentType,
    displayName: record.displayName || record.fallbackName || record.sessionId.slice(0, 8),
    createdAt: record.createdAt,
    lastActivityAt: record.lastActivityAt,
    isActive: false,
    host,
    lastUserMessage: record.lastUserMessage,
    isPinned: record.isPinned,
    lastResumeError: record.lastResumeError,
  }
}

function executeTmux(args: string[], timeoutMs: number): Promise<string> {
  return executeFile('tmux', args, timeoutMs)
}

function executeBunHelper(
  helperPath: string,
  args: string[],
  timeoutMs: number,
): Promise<string> {
  return executeFirstAvailable(
    bunExecutables(),
    [helperPath, ...args],
    timeoutMs,
  )
}

async function executeFirstAvailable(
  executables: string[],
  args: string[],
  timeoutMs: number,
): Promise<string> {
  let lastError: unknown
  for (const executable of executables) {
    try {
      return await executeFile(executable, args, timeoutMs)
    } catch (error) {
      lastError = error
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
    }
  }
  throw lastError ?? new Error('Bun executable was not found.')
}

function bunExecutables(): string[] {
  const candidates = [
    process.env.BUN_INSTALL ? path.join(process.env.BUN_INSTALL, 'bin', 'bun') : '',
    path.join(os.homedir(), '.bun', 'bin', 'bun'),
    'bun',
  ]
  return [...new Set(candidates.filter(Boolean))]
}

function executeFile(executable: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(executable, args, {
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: MAX_PROCESS_OUTPUT_BYTES,
    }, (error, stdout, stderr) => {
      if (!error) {
        resolve(stdout)
        return
      }
      const failure = error as NodeJS.ErrnoException & { killed?: boolean; stderr?: string }
      failure.stderr = stderr
      reject(failure)
    })
  })
}

function parseHelperResult<T extends { ok: boolean }>(output: string): T {
  try {
    const value = JSON.parse(output) as T
    if (typeof value?.ok !== 'boolean') throw new Error('Missing result status')
    return value
  } catch {
    throw new LocalSessionError(
      'lifecycle-error',
      'The session history helper returned an invalid response.',
    )
  }
}

function helperErrorMessage(error: unknown): string {
  const failure = error as NodeJS.ErrnoException & { stderr?: string }
  if (failure?.code === 'ENOENT') {
    return 'Bun is required on the remote host to load history and manage session lifecycle.'
  }
  return failure?.stderr?.trim() || failure?.message || 'Unable to run the session history helper.'
}

function mapTmuxError(error: unknown): LocalSessionError {
  const failure = error as NodeJS.ErrnoException & { killed?: boolean; stderr?: string }
  if (failure?.code === 'ENOENT') {
    return new LocalSessionError('tmux-unavailable', 'tmux executable was not found.')
  }
  if (failure?.killed || failure?.code === 'ETIMEDOUT') {
    return new LocalSessionError('tmux-timeout', 'tmux command timed out.')
  }
  const message = [failure?.stderr, failure?.message]
    .find((value) => typeof value === 'string' && value.trim())
  return new LocalSessionError(
    'tmux-error',
    message?.trim() || 'Unable to inspect the remote tmux session.',
  )
}

function isMissingTmuxSession(error: unknown): boolean {
  const failure = error as NodeJS.ErrnoException & { stderr?: string }
  const message = `${failure?.stderr || ''} ${failure?.message || ''}`.toLowerCase()
  return (
    message.includes("can't find session") ||
    message.includes('session not found') ||
    message.includes('no server running') ||
    message.includes('failed to connect to server')
  )
}

function splitLines(output: string): string[] {
  return output
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter(Boolean)
}

function numberOrZero(value: string | undefined): number {
  const result = Number.parseInt(value || '0', 10)
  return Number.isFinite(result) ? result : 0
}
