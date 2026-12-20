/**
 * backgroundTasks.ts - Tracks per-session ACP background shells, monitors,
 * subagents, and live OS descendant shell processes so Agentboard can display
 * live progress/output and avoid reaping agent processes with active work.
 */
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type {
  ChatBackgroundTask,
  ChatBackgroundTaskKind,
  ChatBackgroundTaskStatus,
  ChatMessage,
  ChatPart,
} from '../../shared/acp'
import { ActiveTurn, compactChatParts } from './turns'

const MAX_TASKS_PER_SESSION = 30
const MAX_SUBAGENT_LOG_CHARS = 24_000
const MAX_SUBAGENT_MESSAGES = 80
const MAX_PREVIEW_CHARS = 240
const MAX_OUTPUT_READ_BYTES = 32_768

interface TrackedTask extends ChatBackgroundTask {
  logBuffer: string
  promptText?: string
  messages: ChatMessage[]
  liveTurn?: ActiveTurn | null
  pendingUserText?: string | null
  /** True when inferred heuristically from tool_call output without native lifecycle events. */
  fromFallback?: boolean
}

function normalizeKind(rawType: unknown, taskId?: string): ChatBackgroundTaskKind {
  if (typeof taskId === 'string' && /^autonomous[-_]/i.test(taskId.trim())) {
    return 'autonomous'
  }
  const s = typeof rawType === 'string' ? rawType.toLowerCase() : ''
  if (s === 'monitor') return 'monitor'
  if (s === 'autonomous_turn' || s === 'autonomous') return 'autonomous'
  if (s.includes('agent') || s.includes('subagent')) return 'subagent'
  return 'shell'
}

function normalizeStatus(rawState: unknown): ChatBackgroundTaskStatus {
  const s = typeof rawState === 'string' ? rawState.toLowerCase() : ''
  switch (s) {
    case 'running':
    case 'in_progress':
    case 'active':
      return 'running'
    case 'paused':
      return 'paused'
    case 'completed':
    case 'done':
    case 'success':
      return 'completed'
    case 'failed':
    case 'error':
      return 'failed'
    case 'stopped':
      return 'stopped'
    case 'cancelled':
    case 'canceled':
    case 'disconnected':
      return 'cancelled'
    default:
      return 'running'
  }
}

export function isActiveTaskStatus(status: ChatBackgroundTaskStatus): boolean {
  return status === 'running' || status === 'paused'
}

function parseUsage(
  raw: unknown
): { totalTokens: number; toolUses: number; durationMs: number } | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const rec = raw as Record<string, unknown>
  const totalTokens = Number(rec.totalTokens ?? rec.total_tokens ?? 0)
  const toolUses = Number(rec.toolUses ?? rec.tool_uses ?? 0)
  const durationMs = Number(rec.durationMs ?? rec.duration_ms ?? 0)
  if (!Number.isFinite(totalTokens) && !Number.isFinite(toolUses)) return undefined
  return {
    totalTokens: Number.isFinite(totalTokens) ? totalTokens : 0,
    toolUses: Number.isFinite(toolUses) ? toolUses : 0,
    durationMs: Number.isFinite(durationMs) ? durationMs : 0,
  }
}

function trimLogTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return `…(仅显示最近输出)\n${text.slice(text.length - maxChars)}`
}

function extractText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!content || typeof content !== 'object') return ''
  const rec = content as Record<string, unknown>
  if (typeof rec.text === 'string') return rec.text
  if (rec.content && typeof rec.content === 'object') {
    return extractText(rec.content)
  }
  return ''
}

function toPublicTask(item: TrackedTask): ChatBackgroundTask {
  return {
    id: item.id,
    kind: item.kind,
    name: item.name,
    description: item.description,
    status: item.status,
    canStop: item.canStop,
    outputFilePath: item.outputFilePath,
    toolCallId: item.toolCallId,
    summary: item.summary,
    lastToolName: item.lastToolName,
    previewText: item.previewText,
    startedAt: item.startedAt,
    updatedAt: item.updatedAt,
    usage: item.usage,
  }
}

export class SessionTaskTracker {
  private readonly tasks = new Map<string, TrackedTask>()

  list(): ChatBackgroundTask[] {
    const items = Array.from(this.tasks.values()).map(toPublicTask)
    // Running/paused tasks first, then most recently updated
    items.sort((a, b) => {
      const aActive = isActiveTaskStatus(a.status) ? 0 : 1
      const bActive = isActiveTaskStatus(b.status) ? 0 : 1
      if (aActive !== bActive) return aActive - bActive
      return b.updatedAt.localeCompare(a.updatedAt)
    })
    return items
  }

  get(taskId: string): ChatBackgroundTask | null {
    const item = this.tasks.get(taskId)
    return item ? toPublicTask(item) : null
  }

  getLogBuffer(taskId: string): string {
    return this.tasks.get(taskId)?.logBuffer ?? ''
  }

  getSubagentTranscript(taskId: string): {
    messages: ChatMessage[]
    activeParts: ChatPart[]
  } | null {
    const task = this.tasks.get(taskId)
    if (!task) return null
    const messages = task.messages.map((m) => ({
      ...m,
      parts: compactChatParts(m.parts),
    }))
    if (task.pendingUserText?.trim()) {
      const text = task.pendingUserText.trim()
      messages.push({
        id: `${task.id}-u-pending`,
        chatId: task.id,
        role: 'user',
        content: text,
        parts: [{ type: 'text', id: `${task.id}-up-1`, text }],
        createdAt: task.updatedAt,
      })
    }
    const activeParts = task.liveTurn ? compactChatParts([...task.liveTurn.parts]) : []
    return { messages, activeParts }
  }

  get activeCount(): number {
    let count = 0
    for (const task of this.tasks.values()) {
      if (isActiveTaskStatus(task.status)) count += 1
    }
    return count
  }

  applyAsyncTaskSpawned(update: Record<string, unknown>): ChatBackgroundTask | null {
    const id = typeof update.asyncTaskId === 'string' ? update.asyncTaskId.trim() : ''
    if (!id) return null
    const now = new Date().toISOString()
    const existing = this.tasks.get(id)
    const kind = normalizeKind(update.taskType, id)
    const name =
      (typeof update.name === 'string' && update.name.trim()) ||
      (kind === 'monitor'
        ? '后台监视器'
        : kind === 'autonomous'
          ? '后台自主回复'
          : '后台 Shell')
    const task: TrackedTask = {
      id,
      kind,
      name,
      description:
        typeof update.description === 'string' && update.description.trim()
          ? update.description.trim()
          : existing?.description,
      status: existing && !isActiveTaskStatus(existing.status) ? existing.status : 'running',
      canStop: typeof update.canStop === 'boolean' ? update.canStop : existing?.canStop ?? true,
      outputFilePath:
        typeof update.outputFilePath === 'string' && update.outputFilePath.trim()
          ? update.outputFilePath.trim()
          : existing?.outputFilePath,
      toolCallId:
        typeof update.toolCallId === 'string' && update.toolCallId.trim()
          ? update.toolCallId.trim()
          : existing?.toolCallId,
      summary: existing?.summary,
      lastToolName: existing?.lastToolName,
      previewText: existing?.previewText,
      usage: existing?.usage,
      startedAt: existing?.startedAt ?? now,
      updatedAt: now,
      logBuffer: existing?.logBuffer ?? '',
      messages: existing?.messages ?? [],
      liveTurn: existing?.liveTurn ?? null,
    }
    this.tasks.set(id, task)
    this.prune()
    return this.get(id)
  }

  applyAsyncTaskProgress(update: Record<string, unknown>): ChatBackgroundTask | null {
    const id = typeof update.asyncTaskId === 'string' ? update.asyncTaskId.trim() : ''
    if (!id) return null
    const now = new Date().toISOString()
    const existing = this.tasks.get(id)
    const inferredKind = normalizeKind(update.taskType, id)
    const task: TrackedTask = existing ?? {
      id,
      kind: inferredKind,
      name: inferredKind === 'autonomous' ? '后台自主回复' : '后台任务',
      status: 'running',
      canStop: true,
      startedAt: now,
      updatedAt: now,
      logBuffer: '',
      messages: [],
      liveTurn: null,
    }
    if (inferredKind === 'autonomous') {
      task.kind = 'autonomous'
    }
    if (typeof update.description === 'string' && update.description.trim()) {
      task.description = update.description.trim()
    }
    if (typeof update.summary === 'string' && update.summary.trim()) {
      task.summary = update.summary.trim()
    }
    if (typeof update.lastToolName === 'string' && update.lastToolName.trim()) {
      task.lastToolName = update.lastToolName.trim()
    }
    if (typeof update.outputFilePath === 'string' && update.outputFilePath.trim()) {
      task.outputFilePath = update.outputFilePath.trim()
    }
    if (typeof update.toolCallId === 'string' && update.toolCallId.trim()) {
      task.toolCallId = update.toolCallId.trim()
    }
    const usage = parseUsage(update.usage)
    if (usage) task.usage = usage
    task.updatedAt = now
    this.tasks.set(id, task)
    this.prune()
    return this.get(id)
  }

  applyAsyncTaskState(update: Record<string, unknown>): ChatBackgroundTask | null {
    const id = typeof update.asyncTaskId === 'string' ? update.asyncTaskId.trim() : ''
    if (!id) return null
    const now = new Date().toISOString()
    const existing = this.tasks.get(id)
    const inferredKind = normalizeKind(update.taskType, id)
    const status = normalizeStatus(update.state)
    const task: TrackedTask = existing ?? {
      id,
      kind: inferredKind,
      name: inferredKind === 'autonomous' ? '后台自主回复' : '后台任务',
      status,
      canStop: isActiveTaskStatus(status),
      startedAt: now,
      updatedAt: now,
      logBuffer: '',
      messages: [],
      liveTurn: null,
    }
    if (inferredKind === 'autonomous') {
      task.kind = 'autonomous'
    }
    task.status = status
    if (!isActiveTaskStatus(status)) {
      task.canStop = false
    }
    if (typeof update.summary === 'string' && update.summary.trim()) {
      task.summary = update.summary.trim()
    }
    if (typeof update.outputFilePath === 'string' && update.outputFilePath.trim()) {
      task.outputFilePath = update.outputFilePath.trim()
    }
    if (typeof update.toolCallId === 'string' && update.toolCallId.trim()) {
      task.toolCallId = update.toolCallId.trim()
    }
    task.updatedAt = now
    this.tasks.set(id, task)
    this.prune()
    return this.get(id)
  }

  applySubagentSpawned(update: Record<string, unknown>): ChatBackgroundTask | null {
    const id =
      (typeof update.subagentSessionId === 'string' && update.subagentSessionId.trim()) ||
      (typeof update.sessionId === 'string' && update.sessionId.trim()) ||
      ''
    if (!id) return null
    const now = new Date().toISOString()
    const existing = this.tasks.get(id)
    const name =
      (typeof update.name === 'string' && update.name.trim()) ||
      (typeof update.title === 'string' && update.title.trim()) ||
      existing?.name ||
      '子 Agent'
    const description =
      (typeof update.task === 'string' && update.task.trim()) ||
      (typeof update.description === 'string' && update.description.trim()) ||
      (typeof update.prompt === 'string' && update.prompt.trim().slice(0, 200)) ||
      existing?.description
    const caps =
      update.capabilities && typeof update.capabilities === 'object'
        ? (update.capabilities as Record<string, unknown>)
        : null
    const status =
      typeof update.state === 'string'
        ? normalizeStatus(update.state)
        : typeof update.status === 'string'
          ? normalizeStatus(update.status)
          : existing?.status ?? 'running'

    let logBuffer = existing?.logBuffer ?? ''
    const promptText =
      typeof update.prompt === 'string' && update.prompt.trim()
        ? update.prompt.trim()
        : existing?.promptText
    const messages = existing?.messages ? [...existing.messages] : []
    if (promptText && messages.length === 0) {
      messages.push({
        id: `${id}-prompt`,
        chatId: id,
        role: 'user',
        content: promptText,
        parts: [{ type: 'text', id: `${id}-prompt-text`, text: promptText }],
        createdAt: existing?.startedAt ?? now,
      })
      if (!logBuffer) {
        logBuffer = `[任务指令]\n${promptText}\n`
      }
    }

    const task: TrackedTask = {
      id,
      kind: 'subagent',
      name,
      description,
      status,
      canStop:
        isActiveTaskStatus(status) && (caps ? caps.cancel !== false : existing?.canStop ?? true),
      summary: existing?.summary,
      lastToolName: existing?.lastToolName,
      previewText: existing?.previewText,
      usage: existing?.usage,
      startedAt: existing?.startedAt ?? now,
      updatedAt: now,
      logBuffer: trimLogTail(logBuffer, MAX_SUBAGENT_LOG_CHARS),
      promptText,
      messages,
      liveTurn: existing?.liveTurn ?? null,
      pendingUserText: existing?.pendingUserText ?? null,
    }
    this.tasks.set(id, task)
    this.prune()
    return this.get(id)
  }

  applySubagentState(update: Record<string, unknown>): ChatBackgroundTask | null {
    const id =
      (typeof update.subagentSessionId === 'string' && update.subagentSessionId.trim()) ||
      (typeof update.sessionId === 'string' && update.sessionId.trim()) ||
      ''
    if (!id) return null
    const now = new Date().toISOString()
    const existing = this.tasks.get(id)
    const status = normalizeStatus(update.state ?? update.status)
    const task: TrackedTask = existing ?? {
      id,
      kind: 'subagent',
      name: '子 Agent',
      status,
      canStop: isActiveTaskStatus(status),
      startedAt: now,
      updatedAt: now,
      logBuffer: '',
      messages: [],
      liveTurn: null,
    }
    task.status = status
    if (!isActiveTaskStatus(status)) {
      task.canStop = false
      this.flushSubagentLiveTurn(task)
    }
    task.updatedAt = now
    this.tasks.set(id, task)
    this.prune()
    return this.get(id)
  }

  applySubagentChildUpdate(subagentId: string, update: Record<string, unknown>): boolean {
    const task = this.tasks.get(subagentId)
    if (!task) return false
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
    let changed = false

    if (kind === 'user_message_chunk') {
      const text = extractText(update.content)
      if (text) {
        this.flushSubagentLiveTurn(task)
        task.pendingUserText = (task.pendingUserText ?? '') + text
        changed = true
      }
    } else if (
      kind === 'agent_message_chunk' ||
      kind === 'agent_thought_chunk' ||
      kind === 'tool_call' ||
      kind === 'tool_call_update' ||
      kind === 'plan'
    ) {
      this.flushSubagentPendingUser(task)
      if (!task.liveTurn) {
        task.liveTurn = new ActiveTurn(subagentId)
      }
      task.liveTurn.applyUpdate(update)
      changed = true

      if (kind === 'agent_message_chunk') {
        const text = extractText(update.content)
        if (text) {
          task.logBuffer = trimLogTail(task.logBuffer + text, MAX_SUBAGENT_LOG_CHARS)
          const lines = task.logBuffer
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
          task.previewText = (lines[lines.length - 1] ?? text).slice(0, MAX_PREVIEW_CHARS)
        }
      } else if (kind === 'tool_call' || kind === 'tool_call_update') {
        const title =
          (typeof update.title === 'string' && update.title.trim()) ||
          (typeof update.kind === 'string' && update.kind.trim()) ||
          ''
        const status = typeof update.status === 'string' ? update.status : ''
        if (title) {
          task.lastToolName = title.slice(0, 80)
          if (kind === 'tool_call') {
            task.logBuffer = trimLogTail(`${task.logBuffer}\n▶ ${title}\n`, MAX_SUBAGENT_LOG_CHARS)
          } else if (status === 'completed' || status === 'failed') {
            task.logBuffer = trimLogTail(
              `${task.logBuffer}[${status}] ${title}\n`,
              MAX_SUBAGENT_LOG_CHARS
            )
          }
        }
      }
    }

    if (changed) {
      task.updatedAt = new Date().toISOString()
    }
    return changed
  }

  private flushSubagentPendingUser(task: TrackedTask): void {
    const pending = task.pendingUserText?.trim()
    task.pendingUserText = null
    if (!pending) return
    if (
      task.messages.length === 1 &&
      task.messages[0]?.role === 'user' &&
      task.messages[0].content === pending
    ) {
      return
    }
    task.messages.push({
      id: `${task.id}-u-${task.messages.length + 1}`,
      chatId: task.id,
      role: 'user',
      content: pending,
      parts: [{ type: 'text', id: `${task.id}-ut-${task.messages.length + 1}`, text: pending }],
      createdAt: new Date().toISOString(),
    })
    if (task.messages.length > MAX_SUBAGENT_MESSAGES) {
      task.messages.splice(0, task.messages.length - MAX_SUBAGENT_MESSAGES)
    }
  }

  private flushSubagentLiveTurn(task: TrackedTask): void {
    this.flushSubagentPendingUser(task)
    if (!task.liveTurn) return
    const turn = task.liveTurn
    task.liveTurn = null
    if (turn.parts.length === 0 && !turn.plainText) return
    task.messages.push({
      id: `${task.id}-a-${task.messages.length + 1}`,
      chatId: task.id,
      role: 'assistant',
      content: turn.plainText,
      parts: compactChatParts([...turn.parts]),
      meta: { seconds: turn.seconds },
      createdAt: new Date().toISOString(),
    })
    if (task.messages.length > MAX_SUBAGENT_MESSAGES) {
      task.messages.splice(0, task.messages.length - MAX_SUBAGENT_MESSAGES)
    }
  }

  /**
   * Fallback extraction from generic tool_call updates (e.g. agy / codex / legacy
   * Claude runs) when native asyncTasks/subagent capabilities are not active.
   */
  observeToolCall(update: Record<string, unknown>): ChatBackgroundTask | null {
    const rawOutput =
      typeof update.rawOutput === 'string'
        ? update.rawOutput
        : update.rawOutput && typeof update.rawOutput === 'object'
          ? JSON.stringify(update.rawOutput)
          : ''
    const rawInput =
      update.rawInput && typeof update.rawInput === 'object'
        ? (update.rawInput as Record<string, unknown>)
        : null
    const toolCallId = typeof update.toolCallId === 'string' ? update.toolCallId : undefined
    const title = typeof update.title === 'string' ? update.title : ''
    const now = new Date().toISOString()

    // Claude / generic background command output signature
    const bgMatch = rawOutput.match(
      /Command running in background with ID:\s*([a-zA-Z0-9_-]+)\.?\s*(?:Output is being written to:\s*(\S+))?/i
    )
    if (bgMatch) {
      const taskId = bgMatch[1]!
      if (this.tasks.has(taskId)) return null
      const outputPath = bgMatch[2]?.replace(/[.,;]+$/, '')
      const desc =
        (typeof rawInput?.description === 'string' && rawInput.description.trim()) ||
        (typeof rawInput?.command === 'string' && rawInput.command.trim().slice(0, 120)) ||
        title.slice(0, 120) ||
        '后台 Shell'
      const task: TrackedTask = {
        id: taskId,
        kind: 'shell',
        name: '后台 Shell',
        description: desc,
        status: 'running',
        canStop: true,
        outputFilePath: outputPath,
        toolCallId,
        startedAt: now,
        updatedAt: now,
        logBuffer: '',
        messages: [],
        liveTurn: null,
        fromFallback: true,
      }
      this.tasks.set(taskId, task)
      this.prune()
      return this.get(taskId)
    }

    const monMatch = rawOutput.match(/Monitor started \(task\s+([a-zA-Z0-9_-]+)/i)
    if (monMatch) {
      const taskId = monMatch[1]!
      if (this.tasks.has(taskId)) return null
      const desc =
        (typeof rawInput?.description === 'string' && rawInput.description.trim()) ||
        (typeof rawInput?.command === 'string' && rawInput.command.trim().slice(0, 120)) ||
        '后台监视器'
      const task: TrackedTask = {
        id: taskId,
        kind: 'monitor',
        name: '监视器',
        description: desc,
        status: 'running',
        canStop: true,
        toolCallId,
        startedAt: now,
        updatedAt: now,
        logBuffer: '',
        messages: [],
        liveTurn: null,
        fromFallback: true,
      }
      this.tasks.set(taskId, task)
      this.prune()
      return this.get(taskId)
    }

    // Antigravity background task finished notification in tool output
    const agyFinishedMatch = rawOutput.match(/Task id "([^"]+)" finished/i)
    if (agyFinishedMatch) {
      const finishedId = agyFinishedMatch[1]!
      const existing = this.tasks.get(finishedId)
      if (existing && isActiveTaskStatus(existing.status)) {
        existing.status = 'completed'
        existing.canStop = false
        existing.updatedAt = now
        return this.get(finishedId)
      }
    }

    // Antigravity background task output signature: Task id "<id>" / Log: <path>
    const agyTaskMatch = rawOutput.match(/Task id "([^"]+)"/i)
    if (agyTaskMatch && /running in the background|background task/i.test(rawOutput)) {
      const taskId = agyTaskMatch[1]!
      if (this.tasks.has(taskId)) return null
      const logMatch = rawOutput.match(/file:\/\/(\S+\.log)/i)
      const desc =
        (typeof rawInput?.toolSummary === 'string' && rawInput.toolSummary.trim()) ||
        (typeof rawInput?.CommandLine === 'string' && rawInput.CommandLine.trim().slice(0, 120)) ||
        title.slice(0, 120) ||
        '后台命令'
      const task: TrackedTask = {
        id: taskId,
        kind: 'shell',
        name: '后台 Shell',
        description: desc,
        status: 'running',
        canStop: false,
        outputFilePath: logMatch?.[1],
        toolCallId,
        startedAt: now,
        updatedAt: now,
        logBuffer: '',
        messages: [],
        liveTurn: null,
        fromFallback: true,
      }
      this.tasks.set(taskId, task)
      this.prune()
      return this.get(taskId)
    }

    // Antigravity invoke_subagent fallback detection
    if (/invoke_subagent/i.test(title) || (rawInput && typeof rawInput.Role === 'string' && typeof rawInput.Prompt === 'string')) {
      const convMatch = rawOutput.match(/"?conversationId"?\s*[:=]\s*"?([a-zA-Z0-9_-]{8,})"?/i)
      const taskId = convMatch?.[1] ?? toolCallId
      if (!taskId || this.tasks.has(taskId)) return null
      const name =
        (typeof rawInput?.Role === 'string' && rawInput.Role.trim()) ||
        (typeof rawInput?.TypeName === 'string' && rawInput.TypeName.trim()) ||
        '子 Agent'
      const prompt = typeof rawInput?.Prompt === 'string' ? rawInput.Prompt.trim() : ''
      const task: TrackedTask = {
        id: taskId,
        kind: 'subagent',
        name,
        description: prompt ? prompt.slice(0, 160) : title.slice(0, 120),
        status: 'running',
        canStop: false,
        toolCallId,
        startedAt: now,
        updatedAt: now,
        logBuffer: prompt ? `[任务指令]\n${prompt}\n` : '',
        promptText: prompt || undefined,
        messages: prompt
          ? [
              {
                id: `${taskId}-prompt`,
                chatId: taskId,
                role: 'user',
                content: prompt,
                parts: [{ type: 'text', id: `${taskId}-prompt-text`, text: prompt }],
                createdAt: now,
              },
            ]
          : [],
        liveTurn: null,
        fromFallback: true,
      }
      this.tasks.set(taskId, task)
      this.prune()
      return this.get(taskId)
    }

    return null
  }

  markStopped(taskId: string): ChatBackgroundTask | null {
    const task = this.tasks.get(taskId)
    if (!task) return null
    task.status = task.kind === 'subagent' ? 'cancelled' : 'stopped'
    task.canStop = false
    task.updatedAt = new Date().toISOString()
    return this.get(taskId)
  }

  /**
   * Heuristic fallback tasks (inferred from tool_call output when an agent lacks
   * native asyncTasks/subagent completion events) have no completion webhook and
   * would stay permanently stuck in `running` after the parent turn ends.
   * Native tasks (fromFallback !== true) are left untouched because they emit
   * authoritative state_update events across turns.
   */
  settleFallbackTasks(finalStatus: 'completed' | 'cancelled' = 'completed'): boolean {
    let changed = false
    const now = new Date().toISOString()
    for (const task of this.tasks.values()) {
      if (task.fromFallback && isActiveTaskStatus(task.status)) {
        task.status = finalStatus
        task.canStop = false
        task.updatedAt = now
        changed = true
      }
    }
    return changed
  }

  markAllDisconnected(): void {
    const now = new Date().toISOString()
    for (const task of this.tasks.values()) {
      if (isActiveTaskStatus(task.status)) {
        task.status = 'stopped'
        task.canStop = false
        task.updatedAt = now
      }
    }
  }

  private prune(): void {
    if (this.tasks.size <= MAX_TASKS_PER_SESSION) return
    const removable = Array.from(this.tasks.values())
      .filter((t) => !isActiveTaskStatus(t.status))
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
    while (this.tasks.size > MAX_TASKS_PER_SESSION && removable.length > 0) {
      const oldest = removable.shift()!
      this.tasks.delete(oldest.id)
    }
  }
}

export interface DescendantProcessInfo {
  pid: number
  ppid: number
  depth: number
  comm: string
  cmdline: string
}

/**
 * Inspects Linux `/proc` to find descendant processes at depth >= 2 under an ACP
 * agent root PID (depth 0 = adapter e.g. claude-agent-acp / agy front;
 * depth 1 = main agent worker e.g. cli.js / agy --worker;
 * depth >= 2 = live background shells, monitors, subagent commands, docker runs).
 */
export function listLiveDescendantShells(rootPid: number): DescendantProcessInfo[] {
  if (process.platform !== 'linux' || !Number.isInteger(rootPid) || rootPid <= 1) {
    return []
  }

  let entries: string[]
  try {
    entries = fsSync.readdirSync('/proc')
  } catch {
    return []
  }

  const childrenByParent = new Map<number, Array<{ pid: number; comm: string }>>()
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue
    const pid = Number(name)
    try {
      const stat = fsSync.readFileSync(`/proc/${pid}/stat`, 'utf8')
      const closeParen = stat.lastIndexOf(')')
      if (closeParen < 0) continue
      const openParen = stat.indexOf('(')
      const comm = openParen >= 0 ? stat.slice(openParen + 1, closeParen) : ''
      const rest = stat.slice(closeParen + 2).split(' ')
      const state = rest[0]
      if (state === 'Z' || state === 'X') continue
      const ppid = Number(rest[1])
      if (!Number.isInteger(ppid)) continue
      const list = childrenByParent.get(ppid)
      if (list) list.push({ pid, comm })
      else childrenByParent.set(ppid, [{ pid, comm }])
    } catch {
      // Process exited between readdir and readFileSync
    }
  }

  const out: DescendantProcessInfo[] = []
  const queue: Array<{ pid: number; ppid: number; depth: number; comm: string }> = [
    { pid: rootPid, ppid: 0, depth: 0, comm: '' },
  ]
  const seen = new Set<number>([rootPid])

  while (queue.length > 0) {
    const current = queue.shift()!
    const kids = childrenByParent.get(current.pid)
    if (!kids) continue
    for (const kid of kids) {
      if (seen.has(kid.pid)) continue
      seen.add(kid.pid)
      const nextDepth = current.depth + 1
      if (nextDepth >= 2) {
        let cmdline = kid.comm
        try {
          const raw = fsSync.readFileSync(`/proc/${kid.pid}/cmdline`, 'utf8')
          const cleaned = raw.split('\0').filter(Boolean).join(' ').trim()
          if (cleaned) cmdline = cleaned
        } catch {
          // fallback to comm
        }
        out.push({
          pid: kid.pid,
          ppid: current.pid,
          depth: nextDepth,
          comm: kid.comm,
          cmdline,
        })
      }
      queue.push({ pid: kid.pid, ppid: current.pid, depth: nextDepth, comm: kid.comm })
    }
  }

  return out
}

export function hasLiveDescendantShells(rootPid: number): boolean {
  return listLiveDescendantShells(rootPid).length > 0
}

function isAllowedTaskOutputPath(filePath: string, allowedCwd?: string): boolean {
  const resolved = path.resolve(filePath)
  const home = os.homedir()
  const roots = [
    '/tmp',
    os.tmpdir(),
    path.join(home, '.claude'),
    path.join(home, '.gemini'),
    path.join(home, '.codex'),
    path.join(home, '.agentboard'),
  ]
  if (allowedCwd) roots.push(path.resolve(allowedCwd))
  return roots.some((root) => {
    const normalizedRoot = path.resolve(root)
    return resolved === normalizedRoot || resolved.startsWith(`${normalizedRoot}${path.sep}`)
  })
}

export async function readTaskOutputTail(
  filePath: string,
  allowedCwd?: string,
  maxBytes = MAX_OUTPUT_READ_BYTES
): Promise<{ output: string; truncated: boolean; sizeBytes: number } | null> {
  if (!filePath || !isAllowedTaskOutputPath(filePath, allowedCwd)) return null
  try {
    const stat = await fs.stat(filePath)
    if (!stat.isFile()) return null
    const sizeBytes = stat.size
    if (sizeBytes === 0) return { output: '', truncated: false, sizeBytes: 0 }
    const start = Math.max(0, sizeBytes - maxBytes)
    const length = sizeBytes - start
    const handle = await fs.open(filePath, 'r')
    try {
      const buf = Buffer.alloc(length)
      await handle.read(buf, 0, length, start)
      return {
        output: buf.toString('utf8'),
        truncated: start > 0,
        sizeBytes,
      }
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

function claudeProjectSlug(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-')
}

/**
 * Fallback reader for Claude Code subagent JSONL transcripts stored under
 * `~/.claude/projects/<slug>/<sessionId>/subagents/agent-<agentId>.jsonl`.
 */
export async function readClaudeSubagentTranscript(
  cwd: string,
  acpSessionId: string,
  subagentId: string
): Promise<ChatMessage[] | null> {
  if (!cwd || !acpSessionId || !subagentId) return null
  const home = os.homedir()
  const subDir = path.join(
    home,
    '.claude',
    'projects',
    claudeProjectSlug(cwd),
    acpSessionId,
    'subagents'
  )
  let files: string[]
  try {
    files = await fs.readdir(subDir)
  } catch {
    return null
  }
  const cleanId = subagentId.replace(/^agent-/, '')
  const matched =
    files.find((f) => f === `agent-${cleanId}.jsonl` || f === `${subagentId}.jsonl`) ??
    files.find((f) => f.endsWith('.jsonl') && f.includes(cleanId))
  if (!matched) return null

  let raw: string
  try {
    raw = await fs.readFile(path.join(subDir, matched), 'utf8')
  } catch {
    return null
  }

  const messages: ChatMessage[] = []
  const toolById = new Map<string, Extract<ChatPart, { type: 'tool' }>>()
  const lines = raw.split('\n')

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]?.trim()
    if (!line) continue
    let entry: Record<string, unknown>
    try {
      entry = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    const type = entry.type
    const msg = entry.message as { role?: string; content?: unknown } | undefined
    const ts = typeof entry.timestamp === 'string' ? entry.timestamp : new Date().toISOString()
    if (!msg) continue

    if (type === 'user') {
      if (typeof msg.content === 'string') {
        const text = msg.content.trim()
        if (!text || text.startsWith('<system-reminder>')) continue
        messages.push({
          id: `sub-u-${i}`,
          chatId: subagentId,
          role: 'user',
          content: text,
          parts: [{ type: 'text', id: `sub-ut-${i}`, text }],
          createdAt: ts,
        })
      } else if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (!block || typeof block !== 'object') continue
          const rec = block as Record<string, unknown>
          if (rec.type === 'tool_result' && typeof rec.tool_use_id === 'string') {
            const toolPart = toolById.get(rec.tool_use_id)
            if (toolPart) {
              toolPart.status = rec.is_error ? 'failed' : 'completed'
              const outText =
                typeof rec.content === 'string'
                  ? rec.content
                  : Array.isArray(rec.content)
                    ? rec.content
                        .map((c) => (c && typeof c === 'object' ? extractText(c) : ''))
                        .filter(Boolean)
                        .join('\n')
                    : ''
              if (outText) toolPart.output = outText.slice(0, 6000)
            }
          }
        }
      }
      continue
    }

    if (type === 'assistant' && Array.isArray(msg.content)) {
      const parts: ChatPart[] = []
      const textParts: string[] = []
      let seq = 0
      for (const block of msg.content) {
        if (!block || typeof block !== 'object') continue
        const rec = block as Record<string, unknown>
        seq += 1
        if (rec.type === 'thinking' && typeof rec.thinking === 'string' && rec.thinking.trim()) {
          parts.push({ type: 'thought', id: `sub-th-${i}-${seq}`, text: rec.thinking })
        } else if (rec.type === 'text' && typeof rec.text === 'string' && rec.text.trim()) {
          parts.push({ type: 'text', id: `sub-tx-${i}-${seq}`, text: rec.text })
          textParts.push(rec.text)
        } else if (rec.type === 'tool_use') {
          const toolId = typeof rec.id === 'string' ? rec.id : `sub-tool-${i}-${seq}`
          const name = typeof rec.name === 'string' ? rec.name : 'Tool'
          const input = rec.input ? JSON.stringify(rec.input, null, 2).slice(0, 4000) : undefined
          const toolPart: Extract<ChatPart, { type: 'tool' }> = {
            type: 'tool',
            id: toolId,
            title: name,
            status: 'completed',
            input,
          }
          toolById.set(toolId, toolPart)
          parts.push(toolPart)
        }
      }
      if (parts.length > 0) {
        messages.push({
          id: `sub-a-${i}`,
          chatId: subagentId,
          role: 'assistant',
          content: textParts.join('\n\n').trim(),
          parts: compactChatParts(parts),
          createdAt: ts,
        })
      }
    }
  }

  return messages.length > 0 ? messages.slice(-MAX_SUBAGENT_MESSAGES) : null
}
