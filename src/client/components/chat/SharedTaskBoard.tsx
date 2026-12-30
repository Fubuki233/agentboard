/**
 * SharedTaskBoard.tsx - Compact cross-Agent shared task DAG board mounted under
 * a chat's subagent/background tasks bar. Supports creating tasks with blocker
 * dependencies, cycling status, assigning owner/subagent, and deleting tasks.
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import {
  CheckSquareIcon,
  PlusIcon,
  Trash01Icon,
} from '@untitledui-icons/react/line'
import type { SharedTaskItem, SharedTaskStatus } from '@shared/acp'
import {
  createSharedTaskApi,
  deleteSharedTaskApi,
  fetchSharedTasksApi,
  updateSharedTaskApi,
} from '../../lib/automationAndTaskApi'

export interface SharedTaskBoardProps {
  chatId: string
  systemUser: string
  /** Optional externally managed list (when embedded inside ChatBackgroundTasksBar). */
  tasks?: SharedTaskItem[]
  onTasksChange?: (tasks: SharedTaskItem[]) => void
}

function nextTaskStatus(current: SharedTaskStatus): SharedTaskStatus {
  switch (current) {
    case 'pending':
      return 'in_progress'
    case 'in_progress':
      return 'completed'
    case 'completed':
      return 'pending'
    case 'failed':
      return 'in_progress'
    case 'cancelled':
      return 'pending'
  }
}

function abnormalStatusBadge(task: SharedTaskItem): { label: string; cls: string } | null {
  if (task.blocked) {
    return { label: '等待前置', cls: 'bg-approval/15 text-approval' }
  }
  if (task.status === 'failed') {
    return { label: '失败', cls: 'bg-danger/15 text-danger' }
  }
  if (task.status === 'cancelled') {
    return { label: '已取消', cls: 'bg-surface text-muted' }
  }
  return null
}

function statusDotClass(task: SharedTaskItem): string {
  if (task.status === 'completed') return 'bg-waiting'
  if (task.status === 'in_progress') return 'bg-working animate-pulse'
  if (task.status === 'failed') return 'bg-danger'
  if (task.blocked) return 'bg-approval'
  return 'bg-muted/70'
}

export default function SharedTaskBoard({
  chatId,
  systemUser,
  tasks: externalTasks,
  onTasksChange,
}: SharedTaskBoardProps) {
  const [internalTasks, setInternalTasks] = useState<SharedTaskItem[]>([])
  const [loading, setLoading] = useState(!externalTasks)
  const [error, setError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [title, setTitle] = useState('')
  const [owner, setOwner] = useState('')
  const [selectedBlockers, setSelectedBlockers] = useState<string[]>([])
  const [submitting, setSubmitting] = useState(false)

  const tasks = externalTasks ?? internalTasks
  const setTasks = useCallback(
    (next: SharedTaskItem[]) => {
      if (onTasksChange) onTasksChange(next)
      else setInternalTasks(next)
    },
    [onTasksChange]
  )

  const reload = useCallback(async () => {
    setError(null)
    try {
      const list = await fetchSharedTasksApi(chatId, systemUser)
      setTasks(list)
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载共享任务失败')
    } finally {
      setLoading(false)
    }
  }, [chatId, systemUser, setTasks])

  useEffect(() => {
    if (externalTasks !== undefined) {
      setLoading(false)
      return
    }
    void reload()
  }, [externalTasks, reload])

  const taskTitleById = useMemo(() => {
    const map = new Map<string, string>()
    for (const item of tasks) map.set(item.id, item.title)
    return map
  }, [tasks])

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault()
    const trimmed = title.trim()
    if (!trimmed || submitting) return
    setSubmitting(true)
    setError(null)
    try {
      await createSharedTaskApi(chatId, {
        systemUser,
        title: trimmed,
        owner: owner.trim() || undefined,
        blockedBy: selectedBlockers,
      })
      setTitle('')
      setOwner('')
      setSelectedBlockers([])
      setAdding(false)
      await reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建任务失败')
    } finally {
      setSubmitting(false)
    }
  }

  const handleCycleStatus = async (task: SharedTaskItem) => {
    setError(null)
    try {
      await updateSharedTaskApi(chatId, task.id, {
        systemUser,
        status: nextTaskStatus(task.status),
      })
      await reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新状态失败')
    }
  }

  const handleDelete = async (taskId: string) => {
    setError(null)
    try {
      await deleteSharedTaskApi(chatId, taskId, systemUser)
      await reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除任务失败')
    }
  }

  const toggleBlocker = (id: string) => {
    setSelectedBlockers((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    )
  }

  return (
    <div
      data-testid="shared-task-board"
      className="mt-1.5 rounded-lg border border-border bg-elevated text-xs"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border-subtle px-2.5 py-1.5">
        <div className="flex items-center gap-1.5">
          <CheckSquareIcon className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
          <span className="font-medium text-primary">共享任务板</span>
          {tasks.length > 0 && (
            <span className="font-mono text-[11px] tabular-nums text-muted">
              {tasks.filter((t) => t.status === 'completed').length}/{tasks.length}
            </span>
          )}
        </div>
        <button
          type="button"
          data-testid="shared-task-add-toggle"
          onClick={() => setAdding((v) => !v)}
          className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-secondary transition-colors hover:bg-hover hover:text-primary"
        >
          <PlusIcon className="h-3 w-3" aria-hidden="true" />
          <span>{adding ? '收起' : '新增任务'}</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="border-b border-danger/30 bg-danger/10 px-2.5 py-1 text-[11px] text-danger"
        >
          {error}
        </div>
      )}

      {adding && (
        <form
          onSubmit={(e) => void handleCreate(e)}
          data-testid="shared-task-create-form"
          className="space-y-2 border-b border-border-subtle bg-surface/40 p-2.5"
        >
          <div className="flex flex-wrap gap-1.5">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="输入任务标题"
              data-testid="shared-task-title-input"
              className="min-w-[180px] flex-1 rounded border border-border bg-base px-2 py-1 text-xs text-primary outline-none focus:border-secondary"
            />
            <input
              type="text"
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
              placeholder="负责人或子 Agent（选填）"
              data-testid="shared-task-owner-input"
              className="w-[150px] rounded border border-border bg-base px-2 py-1 text-xs text-primary outline-none focus:border-secondary"
            />
            <button
              type="submit"
              disabled={!title.trim() || submitting}
              data-testid="shared-task-submit"
              className="rounded bg-accent px-2.5 py-1 text-xs font-medium text-accent-foreground transition-colors hover:bg-accent/90 disabled:opacity-50"
            >
              添加
            </button>
          </div>
          {tasks.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-secondary">
              <span className="text-muted">前置依赖</span>
              {tasks.map((candidate) => (
                <label
                  key={candidate.id}
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-border bg-base px-1.5 py-0.5 hover:bg-hover"
                >
                  <input
                    type="checkbox"
                    checked={selectedBlockers.includes(candidate.id)}
                    onChange={() => toggleBlocker(candidate.id)}
                    data-testid={`shared-task-blocker-${candidate.id}`}
                    className="h-3 w-3 accent-accent"
                  />
                  <span className="max-w-[140px] truncate">{candidate.title}</span>
                </label>
              ))}
            </div>
          )}
        </form>
      )}

      <div className="max-h-52 overflow-y-auto overscroll-contain">
        {loading && tasks.length === 0 ? (
          <div className="px-3 py-3 text-center text-muted">加载中</div>
        ) : tasks.length === 0 ? (
          <div className="px-3 py-3 text-center text-muted">暂无共享任务</div>
        ) : (
          <ul className="divide-y divide-border-subtle/70">
            {tasks.map((task) => {
              const badge = abnormalStatusBadge(task)
              const blockerNames = task.blockedBy
                .map((depId) => taskTitleById.get(depId))
                .filter((name): name is string => Boolean(name))
              return (
                <li
                  key={task.id}
                  data-testid={`shared-task-row-${task.id}`}
                  className="flex items-center gap-2 px-2.5 py-1.5 transition-colors hover:bg-hover/60"
                >
                  <button
                    type="button"
                    data-testid={`shared-task-toggle-${task.id}`}
                    onClick={() => void handleCycleStatus(task)}
                    title="切换任务状态"
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <span className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass(task)}`} />
                    <span
                      className={`min-w-0 truncate ${
                        task.status === 'completed' ? 'text-muted line-through' : 'text-primary'
                      }`}
                    >
                      {task.title}
                    </span>
                    {task.owner && (
                      <span className="shrink-0 rounded bg-surface px-1.5 py-0.5 text-[10px] text-secondary">
                        {task.owner}
                      </span>
                    )}
                    {blockerNames.length > 0 && (
                      <span
                        className="hidden shrink-0 truncate text-[10px] text-muted sm:inline"
                        title={`前置：${blockerNames.join('、')}`}
                      >
                        依赖 {blockerNames.join('、')}
                      </span>
                    )}
                  </button>
                  {badge && (
                    <span
                      data-testid={`shared-task-badge-${task.id}`}
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${badge.cls}`}
                    >
                      {badge.label}
                    </span>
                  )}
                  <button
                    type="button"
                    aria-label={`删除任务 ${task.title}`}
                    data-testid={`shared-task-delete-${task.id}`}
                    onClick={() => void handleDelete(task.id)}
                    className="flex size-6 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-surface hover:text-danger"
                  >
                    <Trash01Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}
