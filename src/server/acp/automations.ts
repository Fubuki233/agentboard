/**
 * automations.ts - Cross-Agent scheduled automations backed by SQLite and
 * powered directly by the open-source `croner` scheduler (MIT). Supports
 * 5/6-field Cron expressions with timezone, fixed intervals (>=60s), and
 * one-shot ISO schedules, delivering prompts into either an existing chat or
 * a freshly created chat across Claude, Codex, Antigravity, and dsh.
 */
import crypto from 'node:crypto'
import type { Database as SQLiteDatabase } from 'bun:sqlite'
import { Cron } from 'croner'
import type {
  AutomationRunStatus,
  AutomationScheduleKind,
  AutomationTargetMode,
  ScheduledAutomation,
  ScheduledAutomationRun,
} from '../../shared/acp'
import { logger } from '../logger'

export const MIN_INTERVAL_SECONDS = 60

export type AutomationErrorCode = 'invalid_input' | 'not_found'

export class AutomationError extends Error {
  constructor(
    readonly code: AutomationErrorCode,
    message: string,
    readonly status: 400 | 404 = code === 'not_found' ? 404 : 400
  ) {
    super(message)
    this.name = 'AutomationError'
  }
}

const CREATE_AUTOMATIONS_SQL = `
CREATE TABLE IF NOT EXISTS acp_automations (
  id TEXT PRIMARY KEY,
  system_user TEXT NOT NULL,
  slot TEXT,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  schedule_kind TEXT NOT NULL CHECK (schedule_kind IN ('cron', 'once', 'interval')),
  cron_expression TEXT,
  run_at TEXT,
  interval_seconds INTEGER,
  timezone TEXT,
  target_mode TEXT NOT NULL CHECK (target_mode IN ('existing_chat', 'new_chat')),
  target_chat_id TEXT,
  agent_id TEXT NOT NULL,
  cwd TEXT NOT NULL,
  next_run_at TEXT,
  last_run_at TEXT,
  last_run_status TEXT,
  last_error TEXT,
  run_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_acp_automations_user_updated
  ON acp_automations (system_user, updated_at DESC);

CREATE TABLE IF NOT EXISTS acp_automation_runs (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL REFERENCES acp_automations(id) ON DELETE CASCADE,
  chat_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'skipped')),
  triggered_by TEXT NOT NULL CHECK (triggered_by IN ('schedule', 'manual')),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_acp_automation_runs_auto_started
  ON acp_automation_runs (automation_id, started_at DESC);
`

interface AutomationRow {
  id: string
  system_user: string
  slot: string | null
  name: string
  prompt: string
  enabled: number
  schedule_kind: AutomationScheduleKind
  cron_expression: string | null
  run_at: string | null
  interval_seconds: number | null
  timezone: string | null
  target_mode: AutomationTargetMode
  target_chat_id: string | null
  agent_id: string
  cwd: string
  next_run_at: string | null
  last_run_at: string | null
  last_run_status: AutomationRunStatus | null
  last_error: string | null
  run_count: number
  created_at: string
  updated_at: string
}

interface AutomationRunRow {
  id: string
  automation_id: string
  chat_id: string | null
  status: AutomationRunStatus
  triggered_by: 'schedule' | 'manual'
  started_at: string
  finished_at: string | null
  error: string | null
}

function rowToAutomation(row: AutomationRow): ScheduledAutomation {
  return {
    id: row.id,
    systemUser: row.system_user,
    slot: row.slot,
    name: row.name,
    prompt: row.prompt,
    enabled: row.enabled === 1,
    scheduleKind: row.schedule_kind,
    cronExpression: row.cron_expression,
    runAt: row.run_at,
    intervalSeconds: row.interval_seconds,
    timezone: row.timezone,
    targetMode: row.target_mode,
    targetChatId: row.target_chat_id,
    agentId: row.agent_id,
    cwd: row.cwd,
    nextRunAt: row.next_run_at,
    lastRunAt: row.last_run_at,
    lastRunStatus: row.last_run_status,
    lastError: row.last_error,
    runCount: row.run_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function rowToRun(row: AutomationRunRow): ScheduledAutomationRun {
  return {
    id: row.id,
    automationId: row.automation_id,
    chatId: row.chat_id,
    status: row.status,
    triggeredBy: row.triggered_by,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    error: row.error,
  }
}

export interface ScheduleValidationInput {
  scheduleKind: AutomationScheduleKind
  cronExpression?: string | null
  runAt?: string | null
  intervalSeconds?: number | null
  timezone?: string | null
  enabled?: boolean
}

/**
 * Validates schedule parameters using `croner` directly and computes the next
 * scheduled ISO timestamp (`null` when disabled or one-shot already passed).
 */
export function validateAutomationSchedule(
  input: ScheduleValidationInput,
  now: Date = new Date()
): {
  scheduleKind: AutomationScheduleKind
  cronExpression: string | null
  runAt: string | null
  intervalSeconds: number | null
  timezone: string | null
  nextRunAt: string | null
} {
  const timezone = input.timezone?.trim() || null
  const enabled = input.enabled !== false

  if (input.scheduleKind === 'cron') {
    const expr = input.cronExpression?.trim() ?? ''
    if (!expr) {
      throw new AutomationError('invalid_input', 'Cron 表达式不能为空')
    }
    let job: Cron
    try {
      job = new Cron(expr, { timezone: timezone ?? undefined, paused: true })
    } catch (err) {
      throw new AutomationError(
        'invalid_input',
        `无效的 Cron 表达式：${err instanceof Error ? err.message : String(err)}`
      )
    }
    const next = enabled ? job.nextRun(now) : null
    job.stop()
    return {
      scheduleKind: 'cron',
      cronExpression: expr,
      runAt: null,
      intervalSeconds: null,
      timezone,
      nextRunAt: next ? next.toISOString() : null,
    }
  }

  if (input.scheduleKind === 'once') {
    const raw = input.runAt?.trim() ?? ''
    if (!raw) {
      throw new AutomationError('invalid_input', '一次性定时任务必须指定执行时间')
    }
    const parsed = new Date(raw)
    if (Number.isNaN(parsed.getTime())) {
      throw new AutomationError('invalid_input', `无效的执行时间：${raw}`)
    }
    if (enabled && parsed.getTime() <= now.getTime()) {
      throw new AutomationError('invalid_input', '一次性定时任务的执行时间必须晚于当前时间')
    }
    return {
      scheduleKind: 'once',
      cronExpression: null,
      runAt: parsed.toISOString(),
      intervalSeconds: null,
      timezone,
      nextRunAt: enabled ? parsed.toISOString() : null,
    }
  }

  if (input.scheduleKind === 'interval') {
    const seconds = Number(input.intervalSeconds)
    if (!Number.isFinite(seconds) || seconds < MIN_INTERVAL_SECONDS) {
      throw new AutomationError(
        'invalid_input',
        `固定间隔时间不能少于 ${MIN_INTERVAL_SECONDS} 秒`
      )
    }
    const rounded = Math.round(seconds)
    const next = enabled ? new Date(now.getTime() + rounded * 1000).toISOString() : null
    return {
      scheduleKind: 'interval',
      cronExpression: null,
      runAt: null,
      intervalSeconds: rounded,
      timezone,
      nextRunAt: next,
    }
  }

  throw new AutomationError('invalid_input', `不支持的调度类型：${String(input.scheduleKind)}`)
}

export interface CreateAutomationInput {
  systemUser: string
  slot?: string | null
  name: string
  prompt: string
  enabled?: boolean
  scheduleKind: AutomationScheduleKind
  cronExpression?: string | null
  runAt?: string | null
  intervalSeconds?: number | null
  timezone?: string | null
  targetMode: AutomationTargetMode
  targetChatId?: string | null
  agentId: string
  cwd: string
}

export interface UpdateAutomationInput {
  name?: string
  prompt?: string
  enabled?: boolean
  scheduleKind?: AutomationScheduleKind
  cronExpression?: string | null
  runAt?: string | null
  intervalSeconds?: number | null
  timezone?: string | null
  targetMode?: AutomationTargetMode
  targetChatId?: string | null
  agentId?: string
  cwd?: string
}

export interface AutomationDeliveryAdapter {
  hasOwnedChat: (chatId: string, systemUser: string) => boolean
  createChat: (input: {
    systemUser: string
    slot?: string | null
    agentId: string
    cwd: string
    title: string
  }) => { id: string }
  sendMessage: (
    chatId: string,
    systemUser: string,
    input: { text: string }
  ) => Promise<unknown>
}

export class AutomationScheduler {
  private readonly cronJobs = new Map<string, Cron>()
  private readonly intervalTimers = new Map<string, ReturnType<typeof setInterval>>()
  private readonly onceTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly inFlight = new Set<string>()
  private paused = false

  constructor(
    private readonly db: SQLiteDatabase,
    private readonly delivery: AutomationDeliveryAdapter,
    options: { autoStart?: boolean } = {}
  ) {
    this.db.exec('PRAGMA foreign_keys = ON')
    this.db.exec(CREATE_AUTOMATIONS_SQL)
    if (options.autoStart === false) {
      this.paused = true
    } else {
      this.armAll()
    }
  }

  get isPaused(): boolean {
    return this.paused
  }

  listAutomations(systemUser: string): ScheduledAutomation[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM acp_automations WHERE system_user = $systemUser ORDER BY updated_at DESC'
      )
      .all({ $systemUser: systemUser }) as AutomationRow[]
    return rows.map(rowToAutomation)
  }

  getAutomation(id: string, systemUser: string): ScheduledAutomation | null {
    const row = this.db
      .prepare('SELECT * FROM acp_automations WHERE id = $id AND system_user = $systemUser')
      .get({ $id: id, $systemUser: systemUser }) as AutomationRow | undefined
    return row ? rowToAutomation(row) : null
  }

  listRuns(automationId: string, systemUser: string, limit = 30): ScheduledAutomationRun[] | null {
    const auto = this.getAutomation(automationId, systemUser)
    if (!auto) return null
    const rows = this.db
      .prepare(
        'SELECT * FROM acp_automation_runs WHERE automation_id = $id ORDER BY started_at DESC, rowid DESC LIMIT $limit'
      )
      .all({ $id: automationId, $limit: Math.max(1, Math.min(limit, 100)) }) as AutomationRunRow[]
    return rows.map(rowToRun)
  }

  createAutomation(input: CreateAutomationInput): ScheduledAutomation {
    const name = input.name?.trim() ?? ''
    const prompt = input.prompt?.trim() ?? ''
    const agentId = input.agentId?.trim() || 'agy'
    const cwd = input.cwd?.trim() ?? ''
    if (!name) throw new AutomationError('invalid_input', '定时任务名称不能为空')
    if (!prompt) throw new AutomationError('invalid_input', '定时任务提示词不能为空')
    if (!cwd) throw new AutomationError('invalid_input', '工作目录不能为空')

    const targetMode: AutomationTargetMode =
      input.targetMode === 'existing_chat' ? 'existing_chat' : 'new_chat'
    const targetChatId =
      targetMode === 'existing_chat' ? input.targetChatId?.trim() || null : null
    if (targetMode === 'existing_chat') {
      if (!targetChatId || !this.delivery.hasOwnedChat(targetChatId, input.systemUser)) {
        throw new AutomationError('invalid_input', '指定的目标会话不存在或无权访问')
      }
    }

    const enabled = input.enabled !== false
    const schedule = validateAutomationSchedule({
      scheduleKind: input.scheduleKind,
      cronExpression: input.cronExpression,
      runAt: input.runAt,
      intervalSeconds: input.intervalSeconds,
      timezone: input.timezone,
      enabled,
    })

    const id = crypto.randomUUID()
    const now = new Date().toISOString()

    this.db
      .prepare(
        `INSERT INTO acp_automations
          (id, system_user, slot, name, prompt, enabled, schedule_kind, cron_expression, run_at, interval_seconds, timezone, target_mode, target_chat_id, agent_id, cwd, next_run_at, last_run_at, last_run_status, last_error, run_count, created_at, updated_at)
         VALUES ($id, $systemUser, $slot, $name, $prompt, $enabled, $scheduleKind, $cronExpression, $runAt, $intervalSeconds, $timezone, $targetMode, $targetChatId, $agentId, $cwd, $nextRunAt, NULL, NULL, NULL, 0, $now, $now)`
      )
      .run({
        $id: id,
        $systemUser: input.systemUser,
        $slot: input.slot ?? null,
        $name: name.slice(0, 120),
        $prompt: prompt,
        $enabled: enabled ? 1 : 0,
        $scheduleKind: schedule.scheduleKind,
        $cronExpression: schedule.cronExpression,
        $runAt: schedule.runAt,
        $intervalSeconds: schedule.intervalSeconds,
        $timezone: schedule.timezone,
        $targetMode: targetMode,
        $targetChatId: targetChatId,
        $agentId: agentId,
        $cwd: cwd,
        $nextRunAt: schedule.nextRunAt,
        $now: now,
      })

    const created = this.getAutomation(id, input.systemUser)!
    if (!this.paused) this.armAutomation(created)
    return created
  }

  updateAutomation(
    id: string,
    systemUser: string,
    patch: UpdateAutomationInput
  ): ScheduledAutomation | null {
    const existing = this.getAutomation(id, systemUser)
    if (!existing) return null

    const name = patch.name !== undefined ? patch.name.trim() : existing.name
    const prompt = patch.prompt !== undefined ? patch.prompt.trim() : existing.prompt
    const agentId = patch.agentId !== undefined ? patch.agentId.trim() : existing.agentId
    const cwd = patch.cwd !== undefined ? patch.cwd.trim() : existing.cwd
    if (!name) throw new AutomationError('invalid_input', '定时任务名称不能为空')
    if (!prompt) throw new AutomationError('invalid_input', '定时任务提示词不能为空')
    if (!cwd) throw new AutomationError('invalid_input', '工作目录不能为空')

    const enabled = patch.enabled !== undefined ? patch.enabled : existing.enabled
    const targetMode = patch.targetMode ?? existing.targetMode
    const targetChatId =
      targetMode === 'existing_chat'
        ? (patch.targetChatId !== undefined ? patch.targetChatId : existing.targetChatId)?.trim() ||
          null
        : null
    if (targetMode === 'existing_chat') {
      if (!targetChatId || !this.delivery.hasOwnedChat(targetChatId, systemUser)) {
        throw new AutomationError('invalid_input', '指定的目标会话不存在或无权访问')
      }
    }

    const scheduleKind = patch.scheduleKind ?? existing.scheduleKind
    const schedule = validateAutomationSchedule({
      scheduleKind,
      cronExpression:
        patch.cronExpression !== undefined ? patch.cronExpression : existing.cronExpression,
      runAt: patch.runAt !== undefined ? patch.runAt : existing.runAt,
      intervalSeconds:
        patch.intervalSeconds !== undefined ? patch.intervalSeconds : existing.intervalSeconds,
      timezone: patch.timezone !== undefined ? patch.timezone : existing.timezone,
      enabled,
    })

    const now = new Date().toISOString()
    this.db
      .prepare(
        `UPDATE acp_automations
         SET name = $name,
             prompt = $prompt,
             enabled = $enabled,
             schedule_kind = $scheduleKind,
             cron_expression = $cronExpression,
             run_at = $runAt,
             interval_seconds = $intervalSeconds,
             timezone = $timezone,
             target_mode = $targetMode,
             target_chat_id = $targetChatId,
             agent_id = $agentId,
             cwd = $cwd,
             next_run_at = $nextRunAt,
             updated_at = $now
         WHERE id = $id AND system_user = $systemUser`
      )
      .run({
        $id: id,
        $systemUser: systemUser,
        $name: name.slice(0, 120),
        $prompt: prompt,
        $enabled: enabled ? 1 : 0,
        $scheduleKind: schedule.scheduleKind,
        $cronExpression: schedule.cronExpression,
        $runAt: schedule.runAt,
        $intervalSeconds: schedule.intervalSeconds,
        $timezone: schedule.timezone,
        $targetMode: targetMode,
        $targetChatId: targetChatId,
        $agentId: agentId,
        $cwd: cwd,
        $nextRunAt: schedule.nextRunAt,
        $now: now,
      })

    const updated = this.getAutomation(id, systemUser)!
    this.disarmAutomation(id)
    if (!this.paused && updated.enabled) this.armAutomation(updated)
    return updated
  }

  deleteAutomation(id: string, systemUser: string): boolean {
    this.disarmAutomation(id)
    const result = this.db
      .prepare('DELETE FROM acp_automations WHERE id = $id AND system_user = $systemUser')
      .run({ $id: id, $systemUser: systemUser })
    return result.changes > 0
  }

  async runNow(
    id: string,
    systemUser: string,
    triggeredBy: 'schedule' | 'manual' = 'manual'
  ): Promise<{ automation: ScheduledAutomation; run: ScheduledAutomationRun } | null> {
    const auto = this.getAutomation(id, systemUser)
    if (!auto) return null

    const runId = crypto.randomUUID()
    const startedAt = new Date().toISOString()

    if (this.inFlight.has(id)) {
      this.db
        .prepare(
          `INSERT INTO acp_automation_runs (id, automation_id, chat_id, status, triggered_by, started_at, finished_at, error)
           VALUES ($id, $autoId, NULL, 'skipped', $triggeredBy, $now, $now, '上一次执行尚未结束')`
        )
        .run({ $id: runId, $autoId: id, $triggeredBy: triggeredBy, $now: startedAt })
      const runRow = this.db
        .prepare('SELECT * FROM acp_automation_runs WHERE id = $id')
        .get({ $id: runId }) as AutomationRunRow
      return { automation: auto, run: rowToRun(runRow) }
    }

    this.inFlight.add(id)
    this.db
      .prepare(
        `INSERT INTO acp_automation_runs (id, automation_id, chat_id, status, triggered_by, started_at, finished_at, error)
         VALUES ($id, $autoId, NULL, 'running', $triggeredBy, $startedAt, NULL, NULL)`
      )
      .run({ $id: runId, $autoId: id, $triggeredBy: triggeredBy, $startedAt: startedAt })

    let resolvedChatId: string | null = null
    let status: AutomationRunStatus = 'succeeded'
    let errorMessage: string | null = null

    try {
      if (auto.targetMode === 'existing_chat') {
        if (!auto.targetChatId || !this.delivery.hasOwnedChat(auto.targetChatId, auto.systemUser)) {
          throw new Error('目标会话不存在或已被删除')
        }
        resolvedChatId = auto.targetChatId
      } else {
        const created = this.delivery.createChat({
          systemUser: auto.systemUser,
          slot: auto.slot ?? null,
          agentId: auto.agentId,
          cwd: auto.cwd,
          title: `[定时] ${auto.name}`,
        })
        resolvedChatId = created.id
      }

      await this.delivery.sendMessage(resolvedChatId, auto.systemUser, {
        text: auto.prompt,
      })
    } catch (err) {
      status = 'failed'
      errorMessage = err instanceof Error ? err.message : String(err)
      logger.warn('acp_automation_run_failed', {
        automationId: id,
        triggeredBy,
        error: errorMessage,
      })
    } finally {
      this.inFlight.delete(id)
    }

    const finishedAt = new Date().toISOString()
    this.db
      .prepare(
        `UPDATE acp_automation_runs
         SET chat_id = $chatId, status = $status, finished_at = $finishedAt, error = $error
         WHERE id = $id`
      )
      .run({
        $id: runId,
        $chatId: resolvedChatId,
        $status: status,
        $finishedAt: finishedAt,
        $error: errorMessage,
      })

    // Disable one-shot automations after execution; recompute nextRunAt for recurring ones.
    const nextEnabled = auto.scheduleKind === 'once' ? false : auto.enabled
    let nextRunAt: string | null = null
    if (nextEnabled) {
      try {
        if (auto.scheduleKind === 'cron' && auto.cronExpression) {
          const probe = new Cron(auto.cronExpression, {
            timezone: auto.timezone ?? undefined,
            paused: true,
          })
          const next = probe.nextRun(new Date())
          probe.stop()
          nextRunAt = next ? next.toISOString() : null
        } else if (auto.scheduleKind === 'interval' && auto.intervalSeconds) {
          nextRunAt = new Date(Date.now() + auto.intervalSeconds * 1000).toISOString()
        } else if (auto.scheduleKind === 'once' && auto.runAt) {
          const parsed = new Date(auto.runAt)
          nextRunAt = parsed.getTime() > Date.now() ? parsed.toISOString() : null
        }
      } catch {
        nextRunAt = null
      }
    }

    this.db
      .prepare(
        `UPDATE acp_automations
         SET enabled = $enabled,
             next_run_at = $nextRunAt,
             last_run_at = $finishedAt,
             last_run_status = $status,
             last_error = $error,
             run_count = run_count + 1,
             updated_at = $finishedAt
         WHERE id = $id`
      )
      .run({
        $id: id,
        $enabled: nextEnabled ? 1 : 0,
        $nextRunAt: nextRunAt,
        $finishedAt: finishedAt,
        $status: status,
        $error: errorMessage,
      })

    if (!nextEnabled) this.disarmAutomation(id)

    const updated = this.getAutomation(id, systemUser)!
    const runRow = this.db
      .prepare('SELECT * FROM acp_automation_runs WHERE id = $id')
      .get({ $id: runId }) as AutomationRunRow

    return { automation: updated, run: rowToRun(runRow) }
  }

  pause(): void {
    this.paused = true
    for (const job of this.cronJobs.values()) job.stop()
    this.cronJobs.clear()
    for (const timer of this.intervalTimers.values()) clearInterval(timer)
    this.intervalTimers.clear()
    for (const timer of this.onceTimers.values()) clearTimeout(timer)
    this.onceTimers.clear()
  }

  shutdown(): void {
    this.pause()
  }

  private disarmAutomation(id: string): void {
    const job = this.cronJobs.get(id)
    if (job) {
      job.stop()
      this.cronJobs.delete(id)
    }
    const interval = this.intervalTimers.get(id)
    if (interval) {
      clearInterval(interval)
      this.intervalTimers.delete(id)
    }
    const once = this.onceTimers.get(id)
    if (once) {
      clearTimeout(once)
      this.onceTimers.delete(id)
    }
  }

  private armAll(): void {
    if (this.paused) return
    const rows = this.db
      .prepare('SELECT * FROM acp_automations WHERE enabled = 1')
      .all() as AutomationRow[]
    for (const row of rows) {
      this.armAutomation(rowToAutomation(row))
    }
  }

  private armAutomation(auto: ScheduledAutomation): void {
    this.disarmAutomation(auto.id)
    if (this.paused || !auto.enabled) return

    if (auto.scheduleKind === 'cron' && auto.cronExpression) {
      try {
        const job = new Cron(
          auto.cronExpression,
          { timezone: auto.timezone ?? undefined, unref: true },
          () => {
            if (this.paused) return
            void this.runNow(auto.id, auto.systemUser, 'schedule')
          }
        )
        this.cronJobs.set(auto.id, job)
      } catch (err) {
        logger.warn('acp_automation_arm_failed', {
          automationId: auto.id,
          error: err instanceof Error ? err.message : String(err),
        })
      }
      return
    }

    if (auto.scheduleKind === 'interval' && auto.intervalSeconds) {
      const ms = Math.max(MIN_INTERVAL_SECONDS, auto.intervalSeconds) * 1000
      const timer = setInterval(() => {
        if (this.paused) return
        void this.runNow(auto.id, auto.systemUser, 'schedule')
      }, ms)
      if (typeof timer.unref === 'function') timer.unref()
      this.intervalTimers.set(auto.id, timer)
      return
    }

    if (auto.scheduleKind === 'once' && auto.runAt) {
      const delayMs = new Date(auto.runAt).getTime() - Date.now()
      if (delayMs <= 0) return
      // Cap setTimeout to 24h chunks so 32-bit timer overflow never fires prematurely.
      const MAX_DELAY_MS = 24 * 60 * 60 * 1000
      const timer = setTimeout(() => {
        this.onceTimers.delete(auto.id)
        if (this.paused) return
        if (delayMs > MAX_DELAY_MS) {
          const fresh = this.getAutomation(auto.id, auto.systemUser)
          if (fresh) this.armAutomation(fresh)
          return
        }
        void this.runNow(auto.id, auto.systemUser, 'schedule')
      }, Math.min(delayMs, MAX_DELAY_MS))
      if (typeof timer.unref === 'function') timer.unref()
      this.onceTimers.set(auto.id, timer)
    }
  }
}
