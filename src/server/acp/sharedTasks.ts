/**
 * sharedTasks.ts - Cross-Agent shared task DAG persisted in SQLite under each
 * ACP chat (and its subagent tree). Enforces same-chat blocker integrity and
 * DAG acyclicity (inspired by dsh-agent-team's task graph) across Claude,
 * Codex, Antigravity, and DeepSeek Harness.
 */
import crypto from 'node:crypto'
import type { Database as SQLiteDatabase } from 'bun:sqlite'
import type { SharedTaskItem, SharedTaskStatus } from '../../shared/acp'

export const SHARED_TASK_STATUSES: readonly SharedTaskStatus[] = [
  'pending',
  'in_progress',
  'completed',
  'failed',
  'cancelled',
]

export function isSharedTaskStatus(value: unknown): value is SharedTaskStatus {
  return typeof value === 'string' && (SHARED_TASK_STATUSES as readonly string[]).includes(value)
}

export type SharedTaskErrorCode = 'invalid_input' | 'cycle' | 'not_found'

export class SharedTaskError extends Error {
  constructor(
    readonly code: SharedTaskErrorCode,
    message: string,
    readonly status: 400 | 404 = code === 'not_found' ? 404 : 400
  ) {
    super(message)
    this.name = 'SharedTaskError'
  }
}

const CREATE_SHARED_TASKS_SQL = `
CREATE TABLE IF NOT EXISTS acp_shared_tasks (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES acp_chats(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed', 'failed', 'cancelled')),
  blocked_by_json TEXT NOT NULL DEFAULT '[]',
  owner TEXT,
  subagent_task_id TEXT,
  write_scopes_json TEXT,
  result_summary TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_acp_shared_tasks_chat_created
  ON acp_shared_tasks (chat_id, created_at ASC);
`

interface SharedTaskRow {
  id: string
  chat_id: string
  title: string
  description: string | null
  status: SharedTaskStatus
  blocked_by_json: string
  owner: string | null
  subagent_task_id: string | null
  write_scopes_json: string | null
  result_summary: string | null
  revision: number
  created_at: string
  updated_at: string
}

function parseStringArray(raw: string | null): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
  } catch {
    return []
  }
}

function normalizeStringArray(values: readonly string[] | undefined): string[] {
  if (!values?.length) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of values) {
    const trimmed = raw.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

/**
 * Checks whether adding `nodeId -> blockers` creates a directed cycle in the
 * dependency graph (`blockedBy` edges). Returns true when a cycle exists.
 */
export function hasDependencyCycle(
  edgesById: ReadonlyMap<string, readonly string[]>,
  nodeId: string,
  nextBlockers: readonly string[]
): boolean {
  if (nextBlockers.includes(nodeId)) return true
  const visited = new Set<string>()
  const stack = [...nextBlockers]
  while (stack.length > 0) {
    const current = stack.pop()!
    if (current === nodeId) return true
    if (visited.has(current)) continue
    visited.add(current)
    const deps = edgesById.get(current)
    if (deps) {
      for (const dep of deps) stack.push(dep)
    }
  }
  return false
}

export interface CreateSharedTaskInput {
  chatId: string
  title: string
  description?: string
  status?: SharedTaskStatus
  blockedBy?: string[]
  owner?: string
  subagentTaskId?: string
  writeScopes?: string[]
}

export interface UpdateSharedTaskInput {
  title?: string
  description?: string | null
  status?: SharedTaskStatus
  blockedBy?: string[]
  owner?: string | null
  subagentTaskId?: string | null
  writeScopes?: string[] | null
  resultSummary?: string | null
}

export class SharedTaskStore {
  constructor(private readonly db: SQLiteDatabase) {
    this.db.exec('PRAGMA foreign_keys = ON')
    this.db.exec(CREATE_SHARED_TASKS_SQL)
  }

  private rawRows(chatId: string): SharedTaskRow[] {
    return this.db
      .prepare('SELECT * FROM acp_shared_tasks WHERE chat_id = $chatId ORDER BY created_at ASC, rowid ASC')
      .all({ $chatId: chatId }) as SharedTaskRow[]
  }

  private hydrateRows(rows: readonly SharedTaskRow[]): SharedTaskItem[] {
    const statusById = new Map<string, SharedTaskStatus>()
    for (const row of rows) statusById.set(row.id, row.status)

    return rows.map((row) => {
      const blockedBy = parseStringArray(row.blocked_by_json).filter((id) => statusById.has(id))
      const blocked =
        row.status === 'pending' &&
        blockedBy.some((depId) => statusById.get(depId) !== 'completed')
      const writeScopes = parseStringArray(row.write_scopes_json)
      return {
        id: row.id,
        chatId: row.chat_id,
        title: row.title,
        ...(row.description ? { description: row.description } : {}),
        status: row.status,
        blocked,
        blockedBy,
        ...(row.owner ? { owner: row.owner } : {}),
        ...(row.subagent_task_id ? { subagentTaskId: row.subagent_task_id } : {}),
        ...(writeScopes.length > 0 ? { writeScopes } : {}),
        ...(row.result_summary ? { resultSummary: row.result_summary } : {}),
        revision: row.revision,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }
    })
  }

  listTasks(chatId: string): SharedTaskItem[] {
    return this.hydrateRows(this.rawRows(chatId))
  }

  getTask(chatId: string, taskId: string): SharedTaskItem | null {
    return this.listTasks(chatId).find((item) => item.id === taskId) ?? null
  }

  createTask(input: CreateSharedTaskInput): SharedTaskItem {
    const title = input.title?.trim() ?? ''
    if (!title) {
      throw new SharedTaskError('invalid_input', '任务标题不能为空')
    }
    const status: SharedTaskStatus = input.status ?? 'pending'
    if (!isSharedTaskStatus(status)) {
      throw new SharedTaskError('invalid_input', `无效的任务状态：${String(status)}`)
    }

    const existingRows = this.rawRows(input.chatId)
    const existingIds = new Set(existingRows.map((row) => row.id))
    const blockedBy = normalizeStringArray(input.blockedBy)
    for (const depId of blockedBy) {
      if (!existingIds.has(depId)) {
        throw new SharedTaskError('invalid_input', `前置依赖任务不存在：${depId}`)
      }
    }

    const id = crypto.randomUUID()
    const now = new Date().toISOString()
    const writeScopes = normalizeStringArray(input.writeScopes)

    this.db
      .prepare(
        `INSERT INTO acp_shared_tasks
          (id, chat_id, title, description, status, blocked_by_json, owner, subagent_task_id, write_scopes_json, result_summary, revision, created_at, updated_at)
         VALUES ($id, $chatId, $title, $description, $status, $blockedBy, $owner, $subagentTaskId, $writeScopes, NULL, 1, $now, $now)`
      )
      .run({
        $id: id,
        $chatId: input.chatId,
        $title: title.slice(0, 200),
        $description: input.description?.trim() || null,
        $status: status,
        $blockedBy: JSON.stringify(blockedBy),
        $owner: input.owner?.trim() || null,
        $subagentTaskId: input.subagentTaskId?.trim() || null,
        $writeScopes: writeScopes.length > 0 ? JSON.stringify(writeScopes) : null,
        $now: now,
      })

    return this.getTask(input.chatId, id)!
  }

  updateTask(chatId: string, taskId: string, patch: UpdateSharedTaskInput): SharedTaskItem {
    const rows = this.rawRows(chatId)
    const current = rows.find((row) => row.id === taskId)
    if (!current) {
      throw new SharedTaskError('not_found', '共享任务不存在', 404)
    }

    const sets: string[] = []
    const params: Record<string, string | number | null> = {
      $id: taskId,
      $chatId: chatId,
    }

    if (patch.title !== undefined) {
      const title = patch.title.trim()
      if (!title) throw new SharedTaskError('invalid_input', '任务标题不能为空')
      sets.push('title = $title')
      params.$title = title.slice(0, 200)
    }
    if (patch.description !== undefined) {
      sets.push('description = $description')
      params.$description = patch.description?.trim() || null
    }
    if (patch.status !== undefined) {
      if (!isSharedTaskStatus(patch.status)) {
        throw new SharedTaskError('invalid_input', `无效的任务状态：${String(patch.status)}`)
      }
      sets.push('status = $status')
      params.$status = patch.status
    }
    if (patch.owner !== undefined) {
      sets.push('owner = $owner')
      params.$owner = patch.owner?.trim() || null
    }
    if (patch.subagentTaskId !== undefined) {
      sets.push('subagent_task_id = $subagentTaskId')
      params.$subagentTaskId = patch.subagentTaskId?.trim() || null
    }
    if (patch.writeScopes !== undefined) {
      const scopes = patch.writeScopes ? normalizeStringArray(patch.writeScopes) : []
      sets.push('write_scopes_json = $writeScopes')
      params.$writeScopes = scopes.length > 0 ? JSON.stringify(scopes) : null
    }
    if (patch.resultSummary !== undefined) {
      sets.push('result_summary = $resultSummary')
      params.$resultSummary = patch.resultSummary?.trim() || null
    }
    if (patch.blockedBy !== undefined) {
      const nextBlockers = normalizeStringArray(patch.blockedBy)
      const edges = new Map<string, string[]>()
      for (const row of rows) {
        edges.set(row.id, parseStringArray(row.blocked_by_json))
      }
      for (const depId of nextBlockers) {
        if (!edges.has(depId)) {
          throw new SharedTaskError('invalid_input', `前置依赖任务不存在：${depId}`)
        }
      }
      if (hasDependencyCycle(edges, taskId, nextBlockers)) {
        throw new SharedTaskError('cycle', '任务依赖存在循环，无法保存')
      }
      sets.push('blocked_by_json = $blockedBy')
      params.$blockedBy = JSON.stringify(nextBlockers)
    }

    if (sets.length === 0) {
      return this.getTask(chatId, taskId)!
    }

    sets.push('revision = revision + 1')
    sets.push('updated_at = $updatedAt')
    params.$updatedAt = new Date().toISOString()

    this.db
      .prepare(`UPDATE acp_shared_tasks SET ${sets.join(', ')} WHERE id = $id AND chat_id = $chatId`)
      .run(params)

    return this.getTask(chatId, taskId)!
  }

  deleteTask(chatId: string, taskId: string): boolean {
    const result = this.db
      .prepare('DELETE FROM acp_shared_tasks WHERE id = $id AND chat_id = $chatId')
      .run({ $id: taskId, $chatId: chatId })
    if (result.changes === 0) return false

    // Strip the deleted task id from any remaining tasks' blocked_by_json lists.
    const remaining = this.rawRows(chatId)
    const now = new Date().toISOString()
    for (const row of remaining) {
      const deps = parseStringArray(row.blocked_by_json)
      if (!deps.includes(taskId)) continue
      const filtered = deps.filter((id) => id !== taskId)
      this.db
        .prepare(
          'UPDATE acp_shared_tasks SET blocked_by_json = $deps, revision = revision + 1, updated_at = $now WHERE id = $id'
        )
        .run({ $deps: JSON.stringify(filtered), $now: now, $id: row.id })
    }
    return true
  }
}
