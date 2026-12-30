/**
 * ChatBackgroundTasksBar.tsx - Collapsible status strip above the chat composer
 * for live & recent ACP subagents, background shells, and monitors. Clicking a
 * subagent enters its full conversation view; clicking a shell/monitor opens a
 * centered live-output inspector modal.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ActivityIcon,
  CheckSquareIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CpuChip01Icon,
  File02Icon,
  RefreshCw01Icon,
  StopCircleIcon,
  TerminalIcon,
  XCloseIcon,
} from '@untitledui-icons/react/line'
import type { ChatBackgroundTask, ChatBackgroundTaskKind, ChatBackgroundTaskStatus } from '@shared/acp'
import { fetchChatTaskOutputApi, type BackgroundTaskOutputResponse } from '../../lib/chatApi'
import { formatElapsedDuration, getTaskElapsedMs } from '../../utils/time'
import SharedTaskBoard from './SharedTaskBoard'

export interface ChatBackgroundTasksBarProps {
  chatId: string
  systemUser: string
  tasks: ChatBackgroundTask[]
  onEnterSubagent?: (taskId: string) => void
  onStopTask?: (taskId: string) => Promise<void> | void
  onOpenFile?: (path: string) => void
}

function isRunningStatus(status: ChatBackgroundTaskStatus): boolean {
  return status === 'running' || status === 'paused'
}

function kindLabel(kind: ChatBackgroundTaskKind): string {
  switch (kind) {
    case 'subagent':
      return '子 Agent'
    case 'monitor':
      return '监视器'
    case 'autonomous':
      return '后台响应'
    default:
      return '后台 Shell'
  }
}

function statusLabel(status: ChatBackgroundTaskStatus): string {
  switch (status) {
    case 'running':
      return '运行中'
    case 'paused':
      return '已暂停'
    case 'completed':
      return '已完成'
    case 'failed':
      return '失败'
    case 'stopped':
      return '已停止'
    case 'cancelled':
      return '已取消'
    default:
      return status
  }
}

function statusDotClass(status: ChatBackgroundTaskStatus): string {
  switch (status) {
    case 'running':
      return 'bg-working animate-pulse'
    case 'paused':
      return 'bg-approval'
    case 'completed':
      return 'bg-waiting'
    case 'failed':
      return 'bg-danger'
    default:
      return 'bg-muted'
  }
}

function TaskKindIcon({ kind, className }: { kind: ChatBackgroundTaskKind; className?: string }) {
  switch (kind) {
    case 'subagent':
      return <CpuChip01Icon className={className} />
    case 'monitor':
      return <ActivityIcon className={className} />
    default:
      return <TerminalIcon className={className} />
  }
}

export default function ChatBackgroundTasksBar({
  chatId,
  systemUser,
  tasks,
  onEnterSubagent,
  onStopTask,
  onOpenFile,
}: ChatBackgroundTasksBarProps) {
  const [collapsed, setCollapsed] = useState(false)
  const [showEnded, setShowEnded] = useState(false)
  const [showTaskBoard, setShowTaskBoard] = useState(false)
  const [inspectTaskId, setInspectTaskId] = useState<string | null>(null)
  const [outputState, setOutputState] = useState<BackgroundTaskOutputResponse | null>(null)
  const [loadingOutput, setLoadingOutput] = useState(false)
  const [outputError, setOutputError] = useState<string | null>(null)
  const [stoppingIds, setStoppingIds] = useState<Record<string, true>>({})
  const [nowMs, setNowMs] = useState(() => Date.now())

  const allVisible = useMemo(
    () => tasks.filter((t) => t.kind !== 'autonomous').slice(0, 12),
    [tasks]
  )
  const runningTasks = useMemo(
    () => allVisible.filter((t) => isRunningStatus(t.status)),
    [allVisible]
  )
  const endedTasks = useMemo(
    () => allVisible.filter((t) => !isRunningStatus(t.status)),
    [allVisible]
  )

  const displayedTasks = useMemo(() => {
    if (runningTasks.length === 0) return allVisible.slice(0, 8)
    return showEnded ? [...runningTasks, ...endedTasks].slice(0, 10) : runningTasks
  }, [allVisible, endedTasks, runningTasks, showEnded])

  const inspectedTask = useMemo(
    () => (inspectTaskId ? tasks.find((t) => t.id === inspectTaskId) ?? null : null),
    [inspectTaskId, tasks]
  )

  const hasActiveTasks = runningTasks.length > 0
  useEffect(() => {
    if (!hasActiveTasks) return
    setNowMs(Date.now())
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      setNowMs(Date.now())
    }, 1000)
    return () => clearInterval(timer)
  }, [hasActiveTasks])

  const loadOutput = useCallback(
    async (taskId: string, silent = false) => {
      if (!silent) {
        setLoadingOutput(true)
        setOutputError(null)
      }
      try {
        const res = await fetchChatTaskOutputApi(chatId, taskId, systemUser)
        setOutputState(res)
        setOutputError(null)
      } catch (err) {
        if (!silent) {
          setOutputError(err instanceof Error ? err.message : '读取任务输出失败')
        }
      } finally {
        if (!silent) setLoadingOutput(false)
      }
    },
    [chatId, systemUser]
  )

  useEffect(() => {
    if (!inspectTaskId) {
      setOutputState(null)
      setOutputError(null)
      return
    }
    void loadOutput(inspectTaskId, false)
  }, [inspectTaskId, loadOutput])

  useEffect(() => {
    if (!inspectTaskId || !inspectedTask || !isRunningStatus(inspectedTask.status)) return
    const timer = setInterval(() => {
      void loadOutput(inspectTaskId, true)
    }, 2000)
    return () => clearInterval(timer)
  }, [inspectTaskId, inspectedTask, loadOutput])

  useEffect(() => {
    if (!inspectTaskId) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setInspectTaskId(null)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [inspectTaskId])

  const handleStop = async (taskId: string) => {
    if (!onStopTask || stoppingIds[taskId]) return
    setStoppingIds((prev) => ({ ...prev, [taskId]: true }))
    try {
      await onStopTask(taskId)
      if (inspectTaskId === taskId) {
        void loadOutput(taskId, true)
      }
    } finally {
      setStoppingIds((prev) => {
        const next = { ...prev }
        delete next[taskId]
        return next
      })
    }
  }

  const handleOpenTask = (task: ChatBackgroundTask) => {
    if (task.kind === 'subagent' && onEnterSubagent) {
      onEnterSubagent(task.id)
      return
    }
    setInspectTaskId(task.id)
  }

  if (allVisible.length === 0) return null

  const activeCount = runningTasks.length
  const runningSubagents = runningTasks.filter((t) => t.kind === 'subagent').length
  const runningShells = activeCount - runningSubagents

  const summaryBits: string[] = []
  if (activeCount > 0) {
    if (runningSubagents > 0) summaryBits.push(`${runningSubagents} 子 Agent`)
    if (runningShells > 0) summaryBits.push(`${runningShells} Shell`)
  } else {
    summaryBits.push(`${allVisible.length} 条记录`)
  }

  return (
    <>
      <div
        className="shrink-0 border-t border-border-subtle bg-base px-4 pt-1.5 pb-1 md:px-10"
        data-testid="chat-background-tasks-bar"
      >
        <div className="mx-auto w-full max-w-[880px]">
          {/* Collapsible header row */}
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setCollapsed((v) => !v)}
              aria-expanded={!collapsed}
              data-testid="bg-tasks-toggle"
              className="inline-flex min-h-[32px] items-center gap-1.5 rounded-md px-1 text-xs font-medium text-secondary transition-colors hover:text-primary md:min-h-[28px]"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  activeCount > 0 ? 'bg-working animate-pulse' : 'bg-waiting'
                }`}
                aria-hidden="true"
              />
              <span>
                {activeCount > 0 ? `后台运行 ${activeCount}` : '后台任务'}
              </span>
              {collapsed && summaryBits.length > 0 && (
                <span className="text-muted">({summaryBits.join(' / ')})</span>
              )}
              {collapsed ? (
                <ChevronUpIcon className="h-3.5 w-3.5 text-muted" />
              ) : (
                <ChevronDownIcon className="h-3.5 w-3.5 text-muted" />
              )}
            </button>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setCollapsed(false)
                  setShowTaskBoard((v) => !v)
                }}
                data-testid="bg-tasks-board-toggle"
                className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition-colors ${
                  showTaskBoard
                    ? 'bg-hover font-medium text-primary'
                    : 'text-muted hover:bg-hover hover:text-primary'
                }`}
              >
                <CheckSquareIcon className="h-3 w-3" aria-hidden="true" />
                <span>共享任务板</span>
              </button>
              {!collapsed && runningTasks.length > 0 && endedTasks.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowEnded((v) => !v)}
                  data-testid="bg-tasks-history-toggle"
                  className="rounded-md px-1.5 py-0.5 text-[11px] text-muted transition-colors hover:bg-hover hover:text-primary"
                >
                  {showEnded ? '隐藏已结束' : `历史 ${endedTasks.length}`}
                </button>
              )}
              <button
                type="button"
                onClick={() => setCollapsed((v) => !v)}
                className="rounded-md px-1.5 py-0.5 text-[11px] text-muted transition-colors hover:bg-hover hover:text-primary"
              >
                {collapsed ? '展开' : '收起'}
              </button>
            </div>
          </div>

          {/* Expandable pills list */}
          {!collapsed && (
            <div
              className="mt-1 flex flex-wrap items-center gap-1.5 pb-0.5"
              data-testid="bg-tasks-list"
            >
              {displayedTasks.map((task) => {
                const running = isRunningStatus(task.status)
                const isSubagent = task.kind === 'subagent'
                const titleText = isSubagent
                  ? task.name || task.description || '子 Agent'
                  : task.description || task.name
                const elapsedMs = getTaskElapsedMs(task, nowMs)
                const durationText = elapsedMs !== null ? formatElapsedDuration(elapsedMs) : ''
                const stopping = Boolean(stoppingIds[task.id])
                return (
                  <div
                    key={task.id}
                    data-testid={`bg-task-pill-${task.id}`}
                    className="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-elevated pl-2.5 pr-1.5 py-1 text-xs shadow-sm"
                  >
                    <button
                      type="button"
                      onClick={() => handleOpenTask(task)}
                      data-testid={`bg-task-open-${task.id}`}
                      className="inline-flex min-w-0 items-center gap-1.5 text-left text-primary hover:text-accent focus:outline-none"
                      title={
                        isSubagent
                          ? `进入子 Agent 会话：${task.description || task.name}`
                          : `${kindLabel(task.kind)}：${titleText}`
                      }
                    >
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusDotClass(task.status)}`}
                      />
                      <TaskKindIcon kind={task.kind} className="h-3.5 w-3.5 shrink-0 text-muted" />
                      <span className="shrink-0 text-[11px] font-medium text-secondary">
                        {kindLabel(task.kind)}
                      </span>
                      <span className="max-w-[150px] truncate text-xs text-primary sm:max-w-[210px]">
                        {titleText}
                      </span>
                      {durationText && (
                        <span
                          data-testid={`bg-task-duration-${task.id}`}
                          className="shrink-0 font-mono text-[11px] tabular-nums text-muted"
                        >
                          {durationText}
                        </span>
                      )}
                      {isSubagent && onEnterSubagent && (
                        <ChevronRightIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
                      )}
                    </button>
                    {running && task.canStop !== false && onStopTask && (
                      <button
                        type="button"
                        disabled={stopping}
                        onClick={() => void handleStop(task.id)}
                        aria-label={`停止 ${titleText}`}
                        title="停止任务"
                        data-testid={`bg-task-stop-${task.id}`}
                        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:bg-danger/15 hover:text-danger disabled:opacity-50"
                      >
                        <StopCircleIcon className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          )}

          {!collapsed && showTaskBoard && (
            <SharedTaskBoard chatId={chatId} systemUser={systemUser} />
          )}
        </div>
      </div>

      {inspectTaskId && inspectedTask && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          onClick={() => setInspectTaskId(null)}
          data-testid="chat-task-inspector-modal"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={inspectedTask.description || inspectedTask.name}
            className="flex max-h-[82dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-elevated shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <TaskKindIcon kind={inspectedTask.kind} className="h-4 w-4 shrink-0 text-muted" />
                  <span className="text-xs font-medium text-secondary">
                    {kindLabel(inspectedTask.kind)}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-surface px-2 py-0.5 text-[11px] font-medium text-primary">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${statusDotClass(inspectedTask.status)}`}
                    />
                    <span>{statusLabel(inspectedTask.status)}</span>
                  </span>
                  {(() => {
                    const ms = getTaskElapsedMs(inspectedTask, nowMs)
                    if (ms === null) return null
                    return (
                      <span
                        data-testid="chat-task-inspector-duration"
                        className="font-mono text-[11px] tabular-nums text-muted"
                      >
                        {formatElapsedDuration(ms)}
                      </span>
                    )
                  })()}
                </div>
                <div className="mt-1 truncate text-sm font-semibold text-primary">
                  {inspectedTask.description || inspectedTask.name}
                </div>
                {inspectedTask.lastToolName && (
                  <div className="mt-0.5 truncate font-mono text-[11px] text-muted">
                    当前工具：{inspectedTask.lastToolName}
                  </div>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => void loadOutput(inspectedTask.id, false)}
                  aria-label="刷新输出"
                  title="刷新输出"
                  className="flex h-8 w-8 items-center justify-center rounded-md text-secondary hover:bg-hover hover:text-primary"
                >
                  <RefreshCw01Icon className={`h-4 w-4 ${loadingOutput ? 'animate-spin' : ''}`} />
                </button>
                {isRunningStatus(inspectedTask.status) &&
                  inspectedTask.canStop !== false &&
                  onStopTask && (
                    <button
                      type="button"
                      disabled={Boolean(stoppingIds[inspectedTask.id])}
                      onClick={() => void handleStop(inspectedTask.id)}
                      className="inline-flex h-8 items-center gap-1 rounded-md border border-danger/40 px-2.5 text-xs font-medium text-danger hover:bg-danger/10 disabled:opacity-50"
                    >
                      <StopCircleIcon className="h-3.5 w-3.5" />
                      <span>停止</span>
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => setInspectTaskId(null)}
                  aria-label="关闭窗口"
                  className="flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-primary"
                >
                  <XCloseIcon className="h-4 w-4" />
                </button>
              </div>
            </div>

            {inspectedTask.outputFilePath && (
              <div className="flex items-center justify-between gap-2 border-b border-border-subtle bg-surface px-4 py-1.5 text-[11px]">
                <span className="truncate font-mono text-muted" title={inspectedTask.outputFilePath}>
                  {inspectedTask.outputFilePath}
                </span>
                {onOpenFile && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenFile(inspectedTask.outputFilePath!)
                      setInspectTaskId(null)
                    }}
                    className="inline-flex shrink-0 items-center gap-1 text-accent hover:underline"
                  >
                    <File02Icon className="h-3.5 w-3.5" />
                    <span>打开文件</span>
                  </button>
                )}
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto bg-base p-3.5">
              {outputError ? (
                <div className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
                  {outputError}
                </div>
              ) : loadingOutput && !outputState ? (
                <div className="py-6 text-center text-xs text-muted">正在读取实时输出...</div>
              ) : outputState?.output ? (
                <pre
                  className="font-mono text-xs leading-5 text-primary whitespace-pre-wrap break-all"
                  data-testid="chat-task-inspector-output"
                >
                  {outputState.output}
                </pre>
              ) : (
                <div className="py-6 text-center text-xs text-muted">
                  {isRunningStatus(inspectedTask.status)
                    ? '任务运行中，暂无新的输出内容（每 2 秒自动刷新）'
                    : inspectedTask.summary || '暂无输出记录'}
                </div>
              )}
            </div>

            {inspectedTask.usage && (
              <div className="flex flex-wrap items-center gap-3 border-t border-border-subtle bg-elevated px-4 py-2 font-mono text-[11px] tabular-nums text-muted">
                <span>工具调用 {inspectedTask.usage.toolUses}</span>
                <span>Tokens {inspectedTask.usage.totalTokens}</span>
                {inspectedTask.usage.durationMs > 0 && (
                  <span>耗时 {(inspectedTask.usage.durationMs / 1000).toFixed(1)}s</span>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}
