/**
 * AcpProcess manages one running ACP agent subprocess for a given (systemUser, agentId).
 * Multiple chats for the same agent share one process, multiplexed by ACP sessionId.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Subprocess } from 'bun'
import type {
  AcpConfigOption,
  AcpModesState,
  AcpRemoteSession,
  AcpSlashCommand,
  ChatBackgroundTask,
  ChatLoginMethod,
  ChatPart,
  ChatSessionUsage,
  ChatTokenUsage,
} from '../../shared/acp'
import { logger } from '../logger'
import {
  hasLiveDescendantShells,
  listLiveDescendantShells,
  SessionTaskTracker,
} from './backgroundTasks'
import {
  applyPromptUsage,
  applyUsageUpdate,
  emptySessionUsage,
  parseTerminalAuthMethods,
  RewindCursorCollector,
  type ReplayedUserMessage,
  type SessionUsageTracker,
} from './cliSupport'
import {
  deriveModes,
  flattenOptionChoices,
  parseConfigOptions,
  parseSessionOptionsFromResult,
  parseSlashCommands,
} from './options'
import {
  buildAcpSpawnArgs,
  buildDshModesState,
  isDshPermissionMode,
  type AcpAgentSpec,
} from './registry'
import { AcpRpc, RpcError } from './rpc'
import { isProcessExecutableReplaced } from './staleBinary'
import { ActiveTurn } from './turns'

const ACP_PROTOCOL_VERSION = 1
const DRAIN_SHELL_COMMS = new Set(['bash', 'sh', 'zsh', 'dash'])

export type AcpSteeringMode = 'protocol' | 'concurrent_prompt' | 'none'

export type AcpSteerOutcome = 'injected' | 'prompt_required' | 'unsupported' | 'failed'

export interface ActiveTurnRef {
  current: ActiveTurn
}

export class AcpAgentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AcpAgentError'
  }
}

export interface AcpReplayedMessage {
  role: 'user' | 'assistant'
  content: string
  parts: ChatPart[]
}

function extractChunkText(content: unknown): string {
  if (typeof content === 'string') return content
  if (content && typeof content === 'object') {
    const rec = content as Record<string, unknown>
    if (typeof rec.text === 'string') return rec.text
  }
  return ''
}

class HistoryReplayCollector {
  private readonly messages: AcpReplayedMessage[] = []
  private currentUserText: string | null = null
  private currentAssistantTurn: ActiveTurn | null = null

  apply(update: Record<string, unknown>): void {
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
    if (kind === 'user_message_chunk') {
      const text = extractChunkText(update.content)
      if (!text) return
      this.flushAssistant()
      this.currentUserText = (this.currentUserText ?? '') + text
      return
    }
    if (
      kind === 'agent_message_chunk' ||
      kind === 'agent_thought_chunk' ||
      kind === 'tool_call' ||
      kind === 'tool_call_update' ||
      kind === 'plan'
    ) {
      this.flushUser()
      if (!this.currentAssistantTurn) {
        this.currentAssistantTurn = new ActiveTurn('replay')
      }
      this.currentAssistantTurn.applyUpdate(update)
    }
  }

  finish(): AcpReplayedMessage[] {
    this.flushUser()
    this.flushAssistant()
    return this.messages
  }

  private flushUser(): void {
    if (this.currentUserText === null) return
    const trimmed = this.currentUserText.trim()
    this.currentUserText = null
    if (!trimmed) return
    this.messages.push({
      role: 'user',
      content: trimmed,
      parts: [{ type: 'text', id: `replay-user-${this.messages.length + 1}`, text: trimmed }],
    })
  }

  private flushAssistant(): void {
    if (!this.currentAssistantTurn) return
    const turn = this.currentAssistantTurn
    this.currentAssistantTurn = null
    if (turn.parts.length === 0) return
    this.messages.push({
      role: 'assistant',
      content: turn.plainText,
      parts: [...turn.parts],
    })
  }
}

export interface LiveAcpSession {
  sessionId: string
  cwd: string
  turn: ActiveTurn | null
  loading: boolean
  replayCollector?: HistoryReplayCollector | null
  modes: AcpModesState | null
  configOptions: AcpConfigOption[]
  legacyModel: boolean
  commands: AcpSlashCommand[]
  title?: string
  tasks: SessionTaskTracker
  /** Cost and tokens from `usage_update` notifications and prompt responses. */
  usage?: SessionUsageTracker
  /** Cost delta accumulated from `usage_update` during the current turn, flushed on prompt completion. */
  pendingCostDelta?: number
  pendingCostCurrency?: string | null
  /** Set while a `session/load` of the live session collects rewind cursors. */
  rewindScan?: RewindCursorCollector | null
}

function isPathInsideBase(baseDir: string, candidatePath: string): boolean {
  const resolvedBase = path.resolve(baseDir)
  const resolvedTarget = path.resolve(resolvedBase, candidatePath)
  const rel = path.relative(resolvedBase, resolvedTarget)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

export interface AcpProcessOptions {
  /** Whether the running subprocess's executable was replaced on disk; injectable for tests. */
  isExecutableReplaced?: (pid: number) => boolean
}

export class AcpProcess {
  readonly spec: AcpAgentSpec
  readonly systemUser: string
  private readonly isExecutableReplaced: (pid: number) => boolean

  private proc: Subprocess<'pipe', 'pipe', 'pipe'> | null = null
  private rpc: AcpRpc | null = null
  private startPromise: Promise<void> | null = null
  private capabilities: Record<string, unknown> = {}
  private initMeta: Record<string, unknown> = {}
  private authMethodsRaw: unknown = []
  private readonly sessions = new Map<string, LiveAcpSession>()
  private readonly subagentToParent = new Map<string, string>()
  private readonly earlyUpdates = new Map<string, Array<Record<string, unknown>>>()
  private readonly taskEmitTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private stderrChunks: string[] = []
  private lastUsedAt = Date.now()
  private isLocal = true

  onSessionMetaUpdate:
    | ((
        sessionId: string,
        patch: {
          configOptions?: AcpConfigOption[]
          modes?: AcpModesState | null
          commands?: AcpSlashCommand[]
          title?: string
        }
      ) => void)
    | null = null
  onAgentOptionsCached: ((agentId: string, configOptions: AcpConfigOption[], modes: AcpModesState | null) => void) | null = null
  onSessionTasksUpdate: ((sessionId: string, tasks: ChatBackgroundTask[]) => void) | null = null
  onAutonomousTurnEvent:
    | ((
        sessionId: string,
        event:
          | { kind: 'start'; cause?: string }
          | { kind: 'update'; update: Record<string, unknown> }
          | { kind: 'end'; failed?: boolean }
      ) => void)
    | null = null
  /** The turn that shows a question Claude asks while no prompt is open (background work woke it). */
  onAutonomousQuestion: ((sessionId: string) => ActiveTurn | null) | null = null
  /** Emitted when a turn finishes or an autonomous cost update arrives. */
  onUsageRecorded:
    | ((
        sessionId: string,
        delta: {
          kind: 'prompt' | 'usage_update'
          tokens: ChatTokenUsage
          costDelta: number | null
          costCurrency: string | null
          model?: string
        }
      ) => void)
    | null = null

  constructor(spec: AcpAgentSpec, systemUser: string, options?: AcpProcessOptions) {
    this.spec = spec
    this.systemUser = systemUser
    this.isExecutableReplaced = options?.isExecutableReplaced ?? ((pid) => isProcessExecutableReplaced(pid))
  }

  get running(): boolean {
    return this.rpc !== null && !this.rpc.closed
  }

  get busy(): boolean {
    for (const session of this.sessions.values()) {
      if (session.turn !== null) return true
    }
    return false
  }

  get idleMs(): number {
    return Date.now() - this.lastUsedAt
  }

  get isLocalProcess(): boolean {
    return this.isLocal
  }

  get supportsImagePrompt(): boolean {
    const promptCaps = this.capabilities.promptCapabilities
    return Boolean(
      promptCaps &&
        typeof promptCaps === 'object' &&
        (promptCaps as Record<string, unknown>).image === true
    )
  }

  /**
   * How this ACP agent supports non-destructive mid-turn steering (consistent
   * with CLI insertion without sending `session/cancel`):
   * - `protocol`: advertises `InitializeResponse._meta.steering.supported` and
   *   accepts `_session/steering` (Claude Code, Codex).
   * - `concurrent_prompt`: accepts a second `session/prompt` on a running
   *   session to steer without cancelling running tools/subagents (Antigravity).
   * - `none`: no native steering; callers should queue until the turn ends.
   */
  get steeringMode(): AcpSteeringMode {
    const steering = this.initMeta.steering
    if (
      steering &&
      typeof steering === 'object' &&
      (steering as Record<string, unknown>).supported === true
    ) {
      return 'protocol'
    }
    const capMeta = this.capabilities._meta
    if (
      this.spec.id === 'agy' ||
      (capMeta &&
        typeof capMeta === 'object' &&
        'antigravity' in (capMeta as Record<string, unknown>))
    ) {
      return 'concurrent_prompt'
    }
    return 'none'
  }

  touch(): void {
    this.lastUsedAt = Date.now()
  }

  getSession(sessionId: string): LiveAcpSession | undefined {
    return this.sessions.get(sessionId)
  }

  listOpenSessionIds(): string[] {
    return Array.from(this.sessions.keys())
  }

  hasTrackedBackgroundTasks(): boolean {
    for (const session of this.sessions.values()) {
      if (session.tasks.activeCount > 0) return true
    }
    return false
  }

  hasLiveShellDescendants(): boolean {
    if (!this.isLocal || !this.proc?.pid) return false
    return listLiveDescendantShells(this.proc.pid).some((proc) => DRAIN_SHELL_COMMS.has(proc.comm))
  }

  /**
   * True when this process is doing active work that must not be cut short
   * while draining an older daemon generation (active turns, tracked background
   * tasks/subagents, or live descendant shells — intentionally excluding idle
   * permanent MCP server processes).
   */
  hasActiveDrainWork(): boolean {
    return this.busy || this.hasTrackedBackgroundTasks() || this.hasLiveShellDescendants()
  }

  getSessionTasks(sessionId: string): ChatBackgroundTask[] {
    const session = this.sessions.get(sessionId)
    return session ? session.tasks.list() : []
  }

  getTaskLogBuffer(sessionId: string, taskId: string): string {
    return this.sessions.get(sessionId)?.tasks.getLogBuffer(taskId) ?? ''
  }

  getSubagentTranscript(sessionId: string, taskId: string) {
    return this.sessions.get(sessionId)?.tasks.getSubagentTranscript(taskId) ?? null
  }

  getActiveBackgroundTaskCount(): number {
    let tracked = 0
    for (const session of this.sessions.values()) {
      tracked += session.tasks.activeCount
    }
    if (tracked > 0) return tracked
    if (this.isLocal && this.proc?.pid) {
      return listLiveDescendantShells(this.proc.pid).length
    }
    return 0
  }

  hasActiveBackgroundWork(): boolean {
    for (const session of this.sessions.values()) {
      if (session.tasks.activeCount > 0) return true
    }
    if (this.isLocal && this.proc?.pid) {
      return hasLiveDescendantShells(this.proc.pid)
    }
    return false
  }

  async stopBackgroundTask(sessionId: string, taskId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId)
    if (!session || !this.rpc) return false
    const task = session.tasks.get(taskId)
    if (!task) return false
    this.touch()
    try {
      if (task.kind === 'subagent') {
        this.rpc.notify('session/cancel', { sessionId: taskId })
      } else {
        await this.rpc.request(
          '_session/async_task/stop',
          { sessionId, asyncTaskId: taskId },
          15_000
        )
      }
      session.tasks.markStopped(taskId)
      this.emitSessionTasks(session)
      return true
    } catch (err) {
      logger.warn('acp_stop_background_task_failed', {
        agentId: this.spec.id,
        sessionId,
        taskId,
        error: err instanceof Error ? err.message : String(err),
      })
      return false
    }
  }

  async ensureStarted(initialCwd: string): Promise<void> {
    if (this.startPromise) {
      await this.startPromise
      return
    }
    const recycle = this.running && this.shouldRecycleReplacedBinary()
    if (this.running && !recycle) {
      this.touch()
      return
    }
    this.startPromise = (async () => {
      if (recycle) {
        logger.warn('acp_agent_binary_replaced', {
          agentId: this.spec.id,
          systemUser: this.systemUser,
          pid: this.proc?.pid,
        })
        await this.stop()
      }
      await this.startInternal(initialCwd)
    })().finally(() => {
      this.startPromise = null
    })
    await this.startPromise
  }

  /**
   * An idle local agent whose binary was replaced (self-update) can no longer
   * fork workers from its deleted exe path; restart it from the new binary.
   * Busy processes are left alone so running turns and background work survive;
   * their sessions reload via `session/load` after the next recycle.
   */
  private shouldRecycleReplacedBinary(): boolean {
    const pid = this.proc?.pid
    if (!this.isLocal || !pid) return false
    if (this.busy || this.hasActiveBackgroundWork()) return false
    return this.isExecutableReplaced(pid)
  }

  private async startInternal(initialCwd: string): Promise<void> {
    const { cmd, cwd, env, isLocal } = buildAcpSpawnArgs(this.spec, this.systemUser, initialCwd)
    this.isLocal = isLocal
    this.stderrChunks = []

    let proc: Subprocess<'pipe', 'pipe', 'pipe'>
    try {
      proc = Bun.spawn(cmd, {
        cwd,
        ...(env ? { env } : {}),
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      throw new AcpAgentError(`${this.spec.name} failed to start: ${msg}`)
    }

    this.proc = proc
    void this.drainStderr(proc.stderr)

    const rpc = new AcpRpc(proc.stdout, proc.stdin)
    rpc.handlers.set('session/request_permission', (params) => this.handlePermissionRequest(params))
    rpc.handlers.set('elicitation/create', (params, signal) => this.handleQuestion(params, signal))
    if (isLocal) {
      rpc.handlers.set('fs/read_text_file', (params) => this.handleReadFile(params))
      rpc.handlers.set('fs/write_text_file', (params) => this.handleWriteFile(params))
    }
    rpc.onNotification = (method, params) => this.handleNotification(method, params)
    rpc.onClose = () => {
      for (const timer of this.taskEmitTimers.values()) {
        clearTimeout(timer)
      }
      this.taskEmitTimers.clear()
      for (const session of this.sessions.values()) {
        session.tasks.markAllDisconnected()
        this.emitSessionTasks(session)
      }
      for (const timer of this.taskEmitTimers.values()) {
      clearTimeout(timer)
    }
    this.taskEmitTimers.clear()
    this.sessions.clear()
      this.subagentToParent.clear()
      this.rpc = null
      this.proc = null
    }
    this.rpc = rpc
    for (const timer of this.taskEmitTimers.values()) {
      clearTimeout(timer)
    }
    this.taskEmitTimers.clear()
    this.sessions.clear()
    this.subagentToParent.clear()

    try {
      const clientCapabilities: Record<string, unknown> = {
        fs: { readTextFile: isLocal, writeTextFile: isLocal },
        terminal: false,
      }
      if (this.spec.id === 'claude') {
        // `auth.terminal` / `terminal-auth`: the adapter lists its terminal login
        // methods (used by /login). `session.cursors` + AIR `sessionRewind`: the
        // adapter announces rewind cursors and answers `_session/rewind` (/rewind).
        // `elicitation.form`: the adapter turns AskUserQuestion on and sends the questions as a form.
        clientCapabilities.elicitation = { form: {} }
        clientCapabilities.auth = { terminal: true }
        clientCapabilities.session = { cursors: {} }
        clientCapabilities._meta = {
          'terminal-auth': true,
          jetbrains: {
            air: {
              version: 1,
              capabilities: [
                'asyncTasks',
                'nativeSubagentSessions',
                'backgroundSubagents',
                'sessionRewind',
              ],
            },
          },
        }
      }

      const result = (await rpc.request(
        'initialize',
        {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities,
          clientInfo: { name: 'agentboard', version: '1.0.0' },
        },
        60_000
      )) as Record<string, unknown> | null

      const caps = result?.agentCapabilities
      this.capabilities = caps && typeof caps === 'object' ? (caps as Record<string, unknown>) : {}
      const meta = result?._meta
      this.initMeta = meta && typeof meta === 'object' ? (meta as Record<string, unknown>) : {}
      this.authMethodsRaw = result?.authMethods ?? []
      this.touch()
      logger.info('acp_agent_started', {
        agentId: this.spec.id,
        systemUser: this.systemUser,
        pid: proc.pid,
      })
    } catch (err) {
      await this.stop()
      throw new AcpAgentError(this.formatError(err))
    }
  }

  async stop(): Promise<void> {
    const rpc = this.rpc
    const proc = this.proc
    this.rpc = null
    this.proc = null
    for (const timer of this.taskEmitTimers.values()) {
      clearTimeout(timer)
    }
    this.taskEmitTimers.clear()
    this.sessions.clear()

    if (rpc) {
      rpc.close()
    }
    if (proc) {
      try {
        proc.stdin.end()
      } catch {
        // Ignore already-closed stdin.
      }
      try {
        proc.kill('SIGTERM')
      } catch {
        // Ignore already-exited process.
      }
      const exited = await Promise.race([
        proc.exited.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000)),
      ])
      if (!exited) {
        try {
          proc.kill('SIGKILL')
        } catch {
          // Ignore kill race.
        }
      }
    }
  }

  async listSessions(cwd?: string): Promise<AcpRemoteSession[]> {
    await this.ensureStarted(cwd || process.cwd())
    if (!this.rpc) return []
    this.touch()
    try {
      const listParams = cwd && path.isAbsolute(cwd) ? { cwd } : {}
      const result = (await this.rpc.request(
        'session/list',
        listParams,
        30_000
      )) as { sessions?: unknown } | null
      const rawList = Array.isArray(result?.sessions) ? result.sessions : []
      const sessions: AcpRemoteSession[] = []
      for (const item of rawList) {
        if (!item || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        const sessionId = typeof rec.sessionId === 'string' ? rec.sessionId.trim() : ''
        if (!sessionId) continue
        sessions.push({
          sessionId,
          cwd: typeof rec.cwd === 'string' ? rec.cwd : cwd || '',
          title:
            typeof rec.title === 'string' && rec.title.trim()
              ? rec.title.trim()
              : sessionId.slice(0, 12),
          updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : undefined,
        })
      }
      return sessions
    } catch {
      return []
    }
  }

  async openSession(
    cwd: string,
    existingSessionId?: string | null,
    options?: { captureHistory?: boolean }
  ): Promise<{
    sessionId: string
    session: LiveAcpSession
    contextLost: boolean
    reloaded: boolean
    historyMessages?: AcpReplayedMessage[]
  }> {
    await this.ensureStarted(cwd)
    if (!this.rpc) {
      throw new AcpAgentError(`${this.spec.name} is not running`)
    }
    this.touch()

    const sessionCaps =
      this.capabilities.sessionCapabilities && typeof this.capabilities.sessionCapabilities === 'object'
        ? (this.capabilities.sessionCapabilities as Record<string, unknown>)
        : null
    const canLoad = Boolean(this.capabilities.loadSession || sessionCaps?.load)
    const canResume = Boolean(sessionCaps?.resume)

    if (
      existingSessionId &&
      this.sessions.has(existingSessionId) &&
      (!options?.captureHistory || !canLoad)
    ) {
      return {
        sessionId: existingSessionId,
        session: this.sessions.get(existingSessionId)!,
        contextLost: false,
        reloaded: false,
      }
    }

    const baseParams = { cwd, mcpServers: [] }

    if (existingSessionId && canLoad) {
      const collector = options?.captureHistory ? new HistoryReplayCollector() : null
      const session: LiveAcpSession = {
        sessionId: existingSessionId,
        cwd,
        turn: null,
        loading: true,
        replayCollector: collector,
        modes: null,
        configOptions: [],
        legacyModel: false,
        commands: [],
        tasks: new SessionTaskTracker(),
      }
      this.sessions.set(existingSessionId, session)
      try {
        const loaded =
          ((await this.rpc.request(
            'session/load',
            { sessionId: existingSessionId, ...baseParams },
            60_000
          )) as Record<string, unknown> | null) ?? {}
        const parsed = parseSessionOptionsFromResult(loaded)
        session.configOptions = parsed.configOptions
        session.legacyModel = parsed.legacyModel
        session.modes = parsed.modes
        session.loading = false
        session.replayCollector = null
        this.notifyCachedOptions(session)
        return {
          sessionId: existingSessionId,
          session,
          contextLost: false,
          reloaded: true,
          historyMessages: collector ? collector.finish() : undefined,
        }
      } catch {
        this.sessions.delete(existingSessionId)
      } finally {
        session.loading = false
        session.replayCollector = null
      }
    } else if (existingSessionId && canResume) {
      const session: LiveAcpSession = {
        sessionId: existingSessionId,
        cwd,
        turn: null,
        loading: true,
        modes: null,
        configOptions: [],
        legacyModel: false,
        commands: [],
        tasks: new SessionTaskTracker(),
      }
      this.sessions.set(existingSessionId, session)
      try {
        const resumed =
          ((await this.rpc.request(
            'session/resume',
            { sessionId: existingSessionId, ...baseParams },
            60_000
          )) as Record<string, unknown> | null) ?? {}
        const parsed = parseSessionOptionsFromResult(resumed)
        session.configOptions = parsed.configOptions
        session.legacyModel = parsed.legacyModel
        session.modes =
          parsed.modes ??
          (this.spec.id === 'dsh'
            ? buildDshModesState(this.spec.env?.DSH_PERMISSION_MODE)
            : null)
        session.loading = false
        const queued = this.earlyUpdates.get(existingSessionId)
        if (queued) {
          this.earlyUpdates.delete(existingSessionId)
          for (const update of queued) {
            this.handleNotification('session/update', { sessionId: existingSessionId, update })
          }
        }
        this.notifyCachedOptions(session)
        return {
          sessionId: existingSessionId,
          session,
          contextLost: false,
          reloaded: true,
        }
      } catch {
        this.sessions.delete(existingSessionId)
      } finally {
        session.loading = false
      }
    }

    let result: Record<string, unknown>
    try {
      result =
        ((await this.rpc.request('session/new', baseParams, 60_000)) as Record<string, unknown> | null) ??
        {}
    } catch (err) {
      throw new AcpAgentError(this.formatError(err))
    }

    const newSessionId = typeof result.sessionId === 'string' ? result.sessionId : ''
    if (!newSessionId) {
      throw new AcpAgentError(`${this.spec.name} did not return a sessionId`)
    }

    const parsed = parseSessionOptionsFromResult(result)
    const session: LiveAcpSession = {
      sessionId: newSessionId,
      cwd,
      turn: null,
      loading: false,
      modes:
        parsed.modes ??
        (this.spec.id === 'dsh'
          ? buildDshModesState(this.spec.env?.DSH_PERMISSION_MODE)
          : null),
      configOptions: parsed.configOptions,
      legacyModel: parsed.legacyModel,
      commands: [],
      tasks: new SessionTaskTracker(),
    }
    this.sessions.set(newSessionId, session)

    const queued = this.earlyUpdates.get(newSessionId)
    if (queued) {
      this.earlyUpdates.delete(newSessionId)
      for (const update of queued) {
        this.handleNotification('session/update', { sessionId: newSessionId, update })
      }
    }

    this.notifyCachedOptions(session)
    return {
      sessionId: newSessionId,
      session,
      contextLost: Boolean(existingSessionId),
      reloaded: true,
    }
  }

  async prompt(
    sessionId: string,
    turn: ActiveTurn,
    blocks: Array<Record<string, unknown>>,
    turnRef?: ActiveTurnRef
  ): Promise<Record<string, unknown>> {
    if (!this.rpc) {
      throw new AcpAgentError(`${this.spec.name} is not running`)
    }
    const session = this.sessions.get(sessionId)
    if (!session) {
      throw new AcpAgentError(`Session ${sessionId} is not open`)
    }
    this.touch()
    session.turn = turn
    try {
      const result = (await this.rpc.request(
        'session/prompt',
        { sessionId, prompt: blocks },
        null
      )) as Record<string, unknown> | null
      const turnTokens = result ? applyPromptUsage(this.usageTracker(session), result) : null
      const costDelta =
        session.pendingCostDelta && session.pendingCostDelta > 0 ? session.pendingCostDelta : null
      const costCurrency = costDelta !== null ? session.pendingCostCurrency ?? 'USD' : null
      session.pendingCostDelta = 0
      session.pendingCostCurrency = null
      const modelOpt = session.configOptions.find(
        (o) => o.type === 'select' && (o.category === 'model' || o.id === 'model')
      )
      this.onUsageRecorded?.(sessionId, {
        kind: 'prompt',
        tokens: turnTokens ?? {
          inputTokens: 0,
          outputTokens: 0,
          cachedReadTokens: 0,
          cachedWriteTokens: 0,
          totalTokens: 0,
        },
        costDelta,
        costCurrency,
        model: modelOpt?.type === 'select' ? modelOpt.currentValue : undefined,
      })
      return result ?? {}
    } catch (err) {
      throw new AcpAgentError(this.formatError(err))
    } finally {
      if (session.pendingCostDelta && session.pendingCostDelta > 0) {
        const flushedCost = session.pendingCostDelta
        const flushedCurrency = session.pendingCostCurrency ?? 'USD'
        session.pendingCostDelta = 0
        session.pendingCostCurrency = null
        this.onUsageRecorded?.(sessionId, {
          kind: 'usage_update',
          tokens: {
            inputTokens: 0,
            outputTokens: 0,
            cachedReadTokens: 0,
            cachedWriteTokens: 0,
            totalTokens: 0,
          },
          costDelta: flushedCost,
          costCurrency: flushedCurrency,
        })
      }
      const ownedTurn = turnRef ? turnRef.current : turn
      if (session.turn === ownedTurn) {
        session.turn = null
        if (session.tasks.settleFallbackTasks(ownedTurn.cancelled ? 'cancelled' : 'completed')) {
          this.emitSessionTasks(session)
        }
      }
      this.touch()
    }
  }

  /**
   * Re-routes incoming `session/update` and permission requests for an active
   * session to `nextTurn` after a mid-turn steering handoff.
   */
  rebindTurn(sessionId: string, expectedTurn: ActiveTurn, nextTurn: ActiveTurn): boolean {
    const session = this.sessions.get(sessionId)
    if (!session || session.turn !== expectedTurn) return false
    session.turn = nextTurn
    return true
  }

  /**
   * Injects a follow-up message into the currently running turn via the ACP
   * `_session/steering` extension without cancelling running subagents or scripts.
   */
  async steer(
    sessionId: string,
    blocks: Array<Record<string, unknown>>
  ): Promise<AcpSteerOutcome> {
    if (!this.rpc || !this.sessions.has(sessionId)) return 'failed'
    if (this.steeringMode !== 'protocol') return 'unsupported'
    this.touch()
    try {
      const res = (await this.rpc.request(
        '_session/steering',
        {
          sessionId,
          prompt: blocks,
          _meta: { steering: { idleBehavior: 'promptRequired' } },
        },
        30_000
      )) as Record<string, unknown> | null
      const outcome = typeof res?.outcome === 'string' ? res.outcome : ''
      if (outcome === 'injected' || outcome === 'startedNewTurn') {
        return 'injected'
      }
      if (outcome === 'promptRequired') {
        return 'prompt_required'
      }
      return 'failed'
    } catch (err) {
      if (err instanceof RpcError && err.code === -32601) {
        return 'unsupported'
      }
      logger.warn('acp_steer_failed', {
        agentId: this.spec.id,
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      })
      return 'failed'
    } finally {
      this.touch()
    }
  }

  cancel(sessionId: string, expectedTurn?: ActiveTurn): void {
    if (!this.rpc) return
    const session = this.sessions.get(sessionId)
    if (!session || !session.turn) return
    if (expectedTurn && session.turn !== expectedTurn) return
    session.turn.cancelled = true
    session.turn.cancelAllQuestions()
    this.rpc.notify('session/cancel', { sessionId })
  }

  async setMode(sessionId: string, modeId: string): Promise<AcpModesState | null> {
    const session = this.sessions.get(sessionId)
    if (!session || !this.rpc) {
      throw new AcpAgentError(`${this.spec.name} session is not active`)
    }
    this.touch()
    if (session.modes?.optionId) {
      await this.setConfigOption(sessionId, session.modes.optionId, modeId)
      return session.modes
    }
    if (this.spec.id === 'dsh' && isDshPermissionMode(modeId)) {
      session.modes = buildDshModesState(modeId)
      this.notifyCachedOptions(session)
      return session.modes
    }
    try {
      await this.rpc.request('session/set_mode', { sessionId, modeId }, 30_000)
      if (session.modes) {
        session.modes = { ...session.modes, current: modeId }
      }
      return session.modes
    } catch (err) {
      throw new AcpAgentError(this.formatError(err))
    }
  }

  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string | boolean
  ): Promise<{ configOptions: AcpConfigOption[]; modes: AcpModesState | null }> {
    const session = this.sessions.get(sessionId)
    if (!session || !this.rpc) {
      throw new AcpAgentError(`${this.spec.name} session is not active`)
    }
    this.touch()
    const option = session.configOptions.find((o) => o.id === configId)
    if (!option) {
      throw new AcpAgentError(`${this.spec.name} does not expose option ${configId}`)
    }

    try {
      if (session.legacyModel && configId === 'model') {
        const strVal = String(value)
        await this.rpc.request('session/set_model', { sessionId, modelId: strVal }, 30_000)
        if (option.type === 'select') option.currentValue = strVal
      } else {
        const params: Record<string, unknown> =
          option.type === 'boolean'
            ? { sessionId, configId, type: 'boolean', value: Boolean(value) }
            : { sessionId, configId, value: String(value) }
        const res =
          ((await this.rpc.request('session/set_config_option', params, 30_000)) as Record<
            string,
            unknown
          > | null) ?? {}
        const updated = parseConfigOptions(res.configOptions)
        if (updated !== null) {
          session.configOptions = updated
          session.legacyModel = false
        } else if (option.type === 'boolean') {
          option.currentValue = Boolean(value)
        } else {
          const validValues = new Set(flattenOptionChoices(option.options).map((c) => c.value))
          if (!validValues.has(String(value))) {
            throw new AcpAgentError(`Invalid choice ${String(value)} for ${option.name}`)
          }
          option.currentValue = String(value)
        }
      }
    } catch (err) {
      if (err instanceof AcpAgentError) throw err
      throw new AcpAgentError(this.formatError(err))
    }

    session.modes = deriveModes(session.configOptions, session.modes)
    this.notifyCachedOptions(session)
    return { configOptions: session.configOptions, modes: session.modes }
  }

  async closeSession(sessionId: string): Promise<void> {
    const timer = this.taskEmitTimers.get(sessionId)
    if (timer) {
      clearTimeout(timer)
      this.taskEmitTimers.delete(sessionId)
    }
    const hadSession = this.sessions.delete(sessionId)
    this.earlyUpdates.delete(sessionId)
    if (!hadSession || !this.rpc || this.rpc.closed) return

    const sessionCaps =
      this.capabilities.sessionCapabilities && typeof this.capabilities.sessionCapabilities === 'object'
        ? (this.capabilities.sessionCapabilities as Record<string, unknown>)
        : null
    if (!sessionCaps?.close) return

    this.touch()
    try {
      await this.rpc.request('session/close', { sessionId }, 15_000)
    } catch (err) {
      logger.warn('acp_close_session_failed', {
        agentId: this.spec.id,
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  async forkSession(sessionId: string, cwd: string): Promise<string | null> {
    if (!this.running || !this.rpc) return null
    try {
      const result = (await this.rpc.request(
        'session/fork',
        { sessionId, cwd, mcpServers: [] },
        30_000
      )) as Record<string, unknown> | null
      return typeof result?.sessionId === 'string' ? result.sessionId : null
    } catch {
      return null
    }
  }

  /** The `agentCapabilities` of the agent's `initialize` answer. */
  get agentCapabilities(): Readonly<Record<string, unknown>> {
    return this.capabilities
  }

  /** The terminal login methods of the agent's `initialize` answer (claude: `auth-methods.js`). */
  get loginMethods(): ChatLoginMethod[] {
    return parseTerminalAuthMethods(this.authMethodsRaw, this.spec.command)
  }

  /**
   * Sends one ACP request to the running agent as it is (`auth/status`,
   * `quota/status`, `session/status`, `logout`, `_session/rewind`). Errors come
   * back as AcpAgentError with the agent's own message.
   */
  async requestAgent(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 30_000
  ): Promise<Record<string, unknown>> {
    if (!this.rpc) {
      throw new AcpAgentError(`${this.spec.name} is not running`)
    }
    this.touch()
    try {
      const result = await this.rpc.request(method, params, timeoutMs)
      return result && typeof result === 'object' ? (result as Record<string, unknown>) : {}
    } catch (err) {
      throw new AcpAgentError(err instanceof Error ? err.message : String(err))
    } finally {
      this.touch()
    }
  }

  getSessionUsage(sessionId: string): ChatSessionUsage | null {
    const session = this.sessions.get(sessionId)
    return session?.usage ? { ...session.usage.usage, tokens: { ...session.usage.usage.tokens } } : null
  }

  /**
   * Loads the live session again (`session/load` with its own params, which the
   * adapter answers from the held query) and collects the user messages and the
   * rewind cursors of the replay. The replay goes to the collector only, so the
   * chat's live turn, tasks and subagents do not see it.
   */
  async collectRewindCursors(sessionId: string): Promise<ReplayedUserMessage[]> {
    const session = this.sessions.get(sessionId)
    if (!session || !this.rpc) {
      throw new AcpAgentError(`${this.spec.name} session is not active`)
    }
    if (session.turn || session.loading || session.rewindScan) {
      throw new AcpAgentError(`${this.spec.name} is busy`)
    }
    const collector = new RewindCursorCollector()
    session.rewindScan = collector
    try {
      await this.requestAgent(
        'session/load',
        { sessionId, cwd: session.cwd, mcpServers: [] },
        60_000
      )
    } finally {
      session.rewindScan = null
    }
    return collector.messages
  }

  private usageTracker(session: LiveAcpSession): SessionUsageTracker {
    if (!session.usage) {
      session.usage = { usage: emptySessionUsage(), lastCostAmount: null }
    }
    return session.usage
  }

  private notifyCachedOptions(session: LiveAcpSession): void {
    if (session.configOptions.length > 0 || session.modes) {
      this.onAgentOptionsCached?.(this.spec.id, session.configOptions, session.modes)
    }
  }

  private emitSessionTasks(session: LiveAcpSession): void {
    const existingTimer = this.taskEmitTimers.get(session.sessionId)
    if (existingTimer) {
      clearTimeout(existingTimer)
      this.taskEmitTimers.delete(session.sessionId)
    }
    const tasks = session.tasks.list()
    session.turn?.emit({ type: 'tasks', tasks })
    this.onSessionTasksUpdate?.(session.sessionId, tasks)
  }

  private scheduleEmitSessionTasks(session: LiveAcpSession): void {
    if (this.taskEmitTimers.has(session.sessionId)) return
    const timer = setTimeout(() => {
      this.taskEmitTimers.delete(session.sessionId)
      if (!this.sessions.has(session.sessionId)) return
      this.emitSessionTasks(session)
    }, 250)
    if (typeof timer.unref === 'function') timer.unref()
    this.taskEmitTimers.set(session.sessionId, timer)
  }

  private handleNotification(method: string, params: Record<string, unknown>): void {
    if (method !== 'session/update') return
    this.touch()
    const sessionId = String(params.sessionId ?? '')
    const update = params.update
    if (!update || typeof update !== 'object') return
    const updateRec = update as Record<string, unknown>
    const kind = typeof updateRec.sessionUpdate === 'string' ? updateRec.sessionUpdate : ''

    // Route child subagent session updates into the parent session's task tracker
    const parentSessionId = this.subagentToParent.get(sessionId)
    // A rewind scan replays the history: its subagent output must not reach the live trackers.
    if (parentSessionId && this.sessions.get(parentSessionId)?.rewindScan) return
    if (parentSessionId && !this.sessions.has(sessionId)) {
      const parentSession = this.sessions.get(parentSessionId)
      if (parentSession) {
        if (parentSession.tasks.applySubagentChildUpdate(sessionId, updateRec) && !parentSession.loading) {
          this.scheduleEmitSessionTasks(parentSession)
        }
      }
      return
    }

    const session = this.sessions.get(sessionId)
    if (session?.rewindScan) {
      session.rewindScan.apply(updateRec)
      return
    }
    if (!session) {
      if (
        kind === 'available_commands_update' ||
        kind === 'config_option_update' ||
        kind === 'current_mode_update' ||
        kind === 'session_info_update'
      ) {
        const list = this.earlyUpdates.get(sessionId) ?? []
        list.push(updateRec)
        this.earlyUpdates.set(sessionId, list)
        if (this.earlyUpdates.size > 32) {
          const oldest = this.earlyUpdates.keys().next().value
          if (oldest !== undefined) this.earlyUpdates.delete(oldest)
        }
      }
      return
    }

    if (kind === 'current_mode_update' && session.modes) {
      session.modes = {
        ...session.modes,
        current: String(updateRec.currentModeId || session.modes.current),
      }
      session.turn?.emit({ type: 'modes', modes: session.modes })
      this.onSessionMetaUpdate?.(sessionId, { modes: session.modes })
      return
    }

    if (kind === 'config_option_update') {
      const parsed = parseConfigOptions(updateRec.configOptions)
      if (parsed !== null) {
        session.configOptions = parsed
        session.legacyModel = false
        session.modes = deriveModes(parsed, session.modes)
        this.notifyCachedOptions(session)
        session.turn?.emit({ type: 'config', config: parsed, modes: session.modes })
        this.onSessionMetaUpdate?.(sessionId, {
          configOptions: parsed,
          modes: session.modes,
        })
      }
      return
    }

    if (kind === 'usage_update') {
      if (!session.loading) {
        const { costDelta, costCurrency } = applyUsageUpdate(this.usageTracker(session), updateRec)
        if (costDelta > 0) {
          if (session.turn) {
            session.pendingCostDelta = (session.pendingCostDelta ?? 0) + costDelta
            session.pendingCostCurrency = costCurrency ?? session.pendingCostCurrency ?? 'USD'
          } else {
            this.onUsageRecorded?.(sessionId, {
              kind: 'usage_update',
              tokens: {
                inputTokens: 0,
                outputTokens: 0,
                cachedReadTokens: 0,
                cachedWriteTokens: 0,
                totalTokens: 0,
              },
              costDelta,
              costCurrency,
            })
          }
        }
      }
      return
    }

    if (kind === 'available_commands_update') {
      session.commands = parseSlashCommands(updateRec.availableCommands)
      session.turn?.emit({ type: 'commands', commands: session.commands })
      this.onSessionMetaUpdate?.(sessionId, { commands: session.commands })
      return
    }

    if (kind === 'session_info_update') {
      const rawTitle = typeof updateRec.title === 'string' ? updateRec.title.replace(/\s+/g, ' ').trim() : ''
      if (rawTitle && rawTitle !== session.title) {
        session.title = rawTitle
        if (!session.loading) {
          this.onSessionMetaUpdate?.(sessionId, { title: rawTitle })
        }
      }
      return
    }

    // Native async background shells, monitors, and autonomous turns
    // Also populate during session/load replay so reloaded sessions retain subagents/tasks
    if (kind === 'async_task_spawned') {
      const task = session.tasks.applyAsyncTaskSpawned(updateRec)
      if (task && !session.loading) {
        this.emitSessionTasks(session)
        if (task.kind === 'autonomous' && !session.turn) {
          this.onAutonomousTurnEvent?.(sessionId, { kind: 'start', cause: task.description })
        }
      }
      return
    }

    if (kind === 'async_task_progress') {
      if (session.tasks.applyAsyncTaskProgress(updateRec) && !session.loading) {
        this.emitSessionTasks(session)
      }
      return
    }

    if (kind === 'async_task_state_update') {
      const task = session.tasks.applyAsyncTaskState(updateRec)
      if (task && !session.loading) {
        this.emitSessionTasks(session)
        if (
          task.kind === 'autonomous' &&
          (task.status === 'completed' || task.status === 'failed' || task.status === 'stopped')
        ) {
          this.onAutonomousTurnEvent?.(sessionId, {
            kind: 'end',
            failed: task.status === 'failed',
          })
        }
      }
      return
    }

    // Native subagents (both AIR draft `subagent_spawned` / `subagent_state_update` and RFD `subagent_update`)
    if (kind === 'subagent_spawned' || kind === 'subagent_update') {
      const task = session.tasks.applySubagentSpawned(updateRec)
      if (task) {
        this.subagentToParent.set(task.id, sessionId)
        if (!session.loading) {
          this.emitSessionTasks(session)
        }
      }
      return
    }

    if (kind === 'subagent_state_update') {
      if (session.tasks.applySubagentState(updateRec) && !session.loading) {
        this.emitSessionTasks(session)
      }
      return
    }

    if (session.loading && session.replayCollector) {
      session.replayCollector.apply(updateRec)
      return
    }

    if (session.loading) {
      return
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      if (session.tasks.observeToolCall(updateRec)) {
        this.emitSessionTasks(session)
      }
    }

    if (session.turn) {
      session.turn.applyUpdate(updateRec)
      return
    }

    // Unsolicited autonomous agent output (e.g. triggered by Monitor or background task completion)
    if (
      kind === 'agent_message_chunk' ||
      kind === 'agent_thought_chunk' ||
      kind === 'tool_call' ||
      kind === 'tool_call_update' ||
      kind === 'plan'
    ) {
      this.onAutonomousTurnEvent?.(sessionId, { kind: 'update', update: updateRec })
    }
  }

  private async handlePermissionRequest(params: Record<string, unknown>): Promise<unknown> {
    const sessionId = String(params.sessionId ?? '')
    const parentSessionId = this.subagentToParent.get(sessionId)
    const session =
      this.sessions.get(sessionId) ??
      (parentSessionId ? this.sessions.get(parentSessionId) : undefined)
    if (!session?.turn) {
      return { outcome: { outcome: 'cancelled' } }
    }
    if (this.spec.id === 'dsh' && session.modes?.current === 'danger-full-access') {
      const rawOptions = Array.isArray(params.options) ? params.options : []
      const allowOption = rawOptions.find((o): o is Record<string, unknown> => {
        if (!o || typeof o !== 'object') return false
        const rec = o as Record<string, unknown>
        const kind = typeof rec.kind === 'string' ? rec.kind.toLowerCase() : ''
        const id = typeof rec.optionId === 'string' ? rec.optionId.toLowerCase() : ''
        return kind.includes('allow') || id.includes('allow')
      })
      const optionId =
        typeof allowOption?.optionId === 'string' && allowOption.optionId
          ? allowOption.optionId
          : null
      if (optionId) {
        return {
          outcome: {
            outcome: 'selected',
            optionId,
          },
        }
      }
    }
    const chosenOptionId = await session.turn.askPermission(params)
    if (!chosenOptionId) {
      return { outcome: { outcome: 'cancelled' } }
    }
    return {
      outcome: {
        outcome: 'selected',
        optionId: chosenOptionId,
      },
    }
  }

  private async handleQuestion(
    params: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<unknown> {
    const requestedId = String(params.sessionId ?? '')
    const sessionId = this.sessions.has(requestedId)
      ? requestedId
      : (this.subagentToParent.get(requestedId) ?? '')
    const session = this.sessions.get(sessionId)
    const turn = session ? (session.turn ?? this.onAutonomousQuestion?.(sessionId)) : null
    const result = await turn?.askQuestion(params, signal)
    // The adapter reads -32602 as "the user never saw this form".
    if (!result) throw new RpcError(-32602, 'This form cannot be shown')
    return result
  }

  private async handleReadFile(params: Record<string, unknown>): Promise<unknown> {
    const sessionId = String(params.sessionId ?? '')
    const session = this.sessions.get(sessionId)
    const rawPath = typeof params.path === 'string' ? params.path : ''
    if (!session || !rawPath) {
      throw new RpcError(-32602, 'Invalid session or path')
    }
    const resolved = path.resolve(session.cwd, rawPath)
    if (!isPathInsideBase(session.cwd, resolved)) {
      throw new RpcError(-32003, 'Path outside session workspace')
    }
    const content = await fs.readFile(resolved, 'utf8')
    const line = typeof params.line === 'number' ? Math.max(1, params.line) : undefined
    const limit = typeof params.limit === 'number' ? Math.max(1, params.limit) : undefined
    if (line !== undefined || limit !== undefined) {
      const lines = content.split('\n')
      const start = (line ?? 1) - 1
      const sliced = limit !== undefined ? lines.slice(start, start + limit) : lines.slice(start)
      return { content: sliced.join('\n') }
    }
    return { content }
  }

  private async handleWriteFile(params: Record<string, unknown>): Promise<unknown> {
    const sessionId = String(params.sessionId ?? '')
    const session = this.sessions.get(sessionId)
    const rawPath = typeof params.path === 'string' ? params.path : ''
    const content = typeof params.content === 'string' ? params.content : ''
    if (!session || !rawPath) {
      throw new RpcError(-32602, 'Invalid session or path')
    }
    const resolved = path.resolve(session.cwd, rawPath)
    if (!isPathInsideBase(session.cwd, resolved)) {
      throw new RpcError(-32003, 'Path outside session workspace')
    }
    await fs.mkdir(path.dirname(resolved), { recursive: true })
    await fs.writeFile(resolved, content, 'utf8')
    session.turn?.touchPath(resolved)
    return {}
  }

  private async drainStderr(stream: ReadableStream<Uint8Array>): Promise<void> {
    const reader = stream.getReader()
    const decoder = new TextDecoder()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value) continue
        const text = decoder.decode(value, { stream: true })
        if (text) {
          this.stderrChunks.push(text)
          if (this.stderrChunks.length > 40) {
            this.stderrChunks.splice(0, this.stderrChunks.length - 40)
          }
        }
      }
    } catch {
      // Ignore closed stderr stream.
    } finally {
      try {
        reader.releaseLock()
      } catch {
        // Ignore release race.
      }
    }
  }

  private formatError(err: unknown): string {
    const base = err instanceof Error ? err.message : String(err)
    if (err instanceof RpcError && /auth/i.test(base)) {
      return `${this.spec.name} requires sign-in. Run its CLI login once on the host, then retry.`
    }
    const tail = this.stderrChunks
      .join('')
      .trim()
      .split('\n')
      .slice(-3)
      .join(' / ')
    return tail && !this.running ? `${this.spec.name}: ${base} (${tail})` : `${this.spec.name}: ${base}`
  }
}
