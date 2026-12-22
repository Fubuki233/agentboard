/**
 * SubagentSessionView.tsx - Full-pane nested session view for inspecting a
 * live or completed ACP subagent conversation (prompt, thoughts, tool calls
 * with diffs, and Markdown replies) with live polling and back navigation.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeftIcon,
  CpuChip01Icon,
  RefreshCw01Icon,
  StopCircleIcon,
} from '@untitledui-icons/react/line'
import type { ChatBackgroundTask, ChatBackgroundTaskStatus } from '@shared/acp'
import { fetchChatTaskOutputApi, type BackgroundTaskOutputResponse } from '../../lib/chatApi'
import {
  formatElapsedDuration,
  formatFullTimestamp,
  formatMessageTime,
  getTaskElapsedMs,
} from '../../utils/time'
import ChatPartsView from './ChatPartsView'

export interface SubagentSessionViewProps {
  chatId: string
  systemUser: string
  parentTitle: string
  task: ChatBackgroundTask
  /** See ChatPartsView: Claude's thinking text is progress written for the user. */
  thoughtsAsText?: boolean
  onBack: () => void
  onStopTask?: (taskId: string) => Promise<void> | void
  onOpenFile?: (path: string, line?: number) => void
}

function isRunning(status: ChatBackgroundTaskStatus): boolean {
  return status === 'running' || status === 'paused'
}

function statusText(status: ChatBackgroundTaskStatus): string {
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

export default function SubagentSessionView({
  chatId,
  systemUser,
  parentTitle,
  task,
  thoughtsAsText,
  onBack,
  onStopTask,
  onOpenFile,
}: SubagentSessionViewProps) {
  const [data, setData] = useState<BackgroundTaskOutputResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [stopping, setStopping] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const scrollRef = useRef<HTMLDivElement>(null)
  const pinnedBottomRef = useRef(true)

  const activeTask = data?.task ?? task
  const running = isRunning(activeTask.status)
  const elapsedMs = getTaskElapsedMs(activeTask, nowMs)
  const durationText = elapsedMs !== null ? formatElapsedDuration(elapsedMs) : ''

  useEffect(() => {
    if (!running) return
    setNowMs(Date.now())
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      setNowMs(Date.now())
    }, 1000)
    return () => clearInterval(timer)
  }, [running])

  const loadTranscript = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true)
        setError(null)
      }
      try {
        const res = await fetchChatTaskOutputApi(chatId, task.id, systemUser)
        setData(res)
        setError(null)
      } catch (err) {
        if (!silent) {
          setError(err instanceof Error ? err.message : '无法加载子 Agent 会话内容')
        }
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [chatId, systemUser, task.id]
  )

  useEffect(() => {
    void loadTranscript(false)
  }, [loadTranscript])

  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void loadTranscript(true)
    }, 2000)
    return () => clearInterval(timer)
  }, [running, loadTranscript])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onBack()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onBack])

  const messages = data?.messages ?? []
  const activeParts = data?.activeParts ?? []

  useEffect(() => {
    const el = scrollRef.current
    if (!el || !pinnedBottomRef.current) return
    el.scrollTop = el.scrollHeight
  }, [messages.length, activeParts.length, data?.output])

  const handleScroll = () => {
    const el = scrollRef.current
    if (!el) return
    pinnedBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
  }

  const handleStop = async () => {
    if (!onStopTask || stopping) return
    setStopping(true)
    try {
      await onStopTask(task.id)
      void loadTranscript(true)
    } finally {
      setStopping(false)
    }
  }

  const hasStructured = messages.length > 0 || activeParts.length > 0

  return (
    <div
      className="flex h-full flex-col overflow-hidden bg-base"
      data-testid="subagent-session-view"
    >
      {/* Header */}
      <header className="flex min-h-[56px] shrink-0 items-center justify-between gap-2 border-b border-border bg-base px-2 md:h-12 md:min-h-0 md:px-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            aria-label="返回主会话"
            data-testid="subagent-back-button"
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium text-secondary transition-colors hover:bg-hover hover:text-primary md:min-h-0 md:h-8 md:px-2 md:text-xs"
          >
            <ArrowLeftIcon className="h-4 w-4 shrink-0" />
            <span>返回</span>
          </button>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <CpuChip01Icon className="h-4 w-4 shrink-0 text-accent" />
              <span className="truncate text-sm font-semibold text-primary">
                {activeTask.name || '子 Agent'}
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-surface px-2 py-0.5 text-[11px] font-medium text-primary">
                <span className={`h-1.5 w-1.5 rounded-full ${statusDotClass(activeTask.status)}`} />
                <span>{statusText(activeTask.status)}</span>
              </span>
              {durationText && (
                <span
                  data-testid="subagent-duration"
                  className="shrink-0 font-mono text-[11px] tabular-nums text-muted"
                >
                  {durationText}
                </span>
              )}
            </div>
            <div className="truncate text-[11px] text-muted">
              主会话：{parentTitle}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => void loadTranscript(false)}
            aria-label="刷新子 Agent 会话"
            title="刷新"
            className="flex size-[40px] items-center justify-center rounded-md text-secondary hover:bg-hover hover:text-primary md:size-8"
          >
            <RefreshCw01Icon className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          {running && activeTask.canStop !== false && onStopTask && (
            <button
              type="button"
              disabled={stopping}
              onClick={() => void handleStop()}
              data-testid="subagent-stop-button"
              className="inline-flex h-8 items-center gap-1 rounded-md border border-danger/40 px-2.5 text-xs font-medium text-danger hover:bg-danger/10 disabled:opacity-50"
            >
              <StopCircleIcon className="h-3.5 w-3.5" />
              <span>停止</span>
            </button>
          )}
        </div>
      </header>

      {/* Task summary & usage strip */}
      {(activeTask.description || activeTask.lastToolName || activeTask.usage) && (
        <div className="shrink-0 border-b border-border-subtle bg-elevated px-4 py-2 text-xs md:px-10 md:text-[13px]">
          <div className="mx-auto flex w-full max-w-[880px] flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1 text-secondary">
              {activeTask.description && (
                <div className="line-clamp-2 text-primary">{activeTask.description}</div>
              )}
              {activeTask.lastToolName && running && (
                <div className="mt-0.5 truncate font-mono text-[11px] text-muted">
                  当前工具：{activeTask.lastToolName}
                </div>
              )}
            </div>
            {activeTask.usage && (
              <div className="flex shrink-0 items-center gap-3 font-mono text-[11px] tabular-nums text-muted">
                <span>工具 {activeTask.usage.toolUses}</span>
                <span>Tokens {activeTask.usage.totalTokens}</span>
                {activeTask.usage.durationMs > 0 && (
                  <span>{formatElapsedDuration(activeTask.usage.durationMs)}</span>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Messages */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-4 py-5 md:px-10 md:py-6"
      >
        <div className="mx-auto flex w-full max-w-[880px] flex-col gap-6">
          {error && (
            <div className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
              {error}
            </div>
          )}

          {loading && !data ? (
            <div className="space-y-4 py-4 animate-pulse">
              <div className="ml-auto h-12 w-2/3 rounded-2xl bg-surface" />
              <div className="h-20 w-4/5 rounded-2xl bg-surface" />
            </div>
          ) : hasStructured ? (
            <>
              {messages.map((msg) =>
                msg.role === 'user' ? (
                  <div key={msg.id} className="flex flex-col items-end gap-1">
                    <div className="max-w-[88%] rounded-[24px] rounded-br-md border border-border-subtle bg-surface px-4 py-2.5 text-[16px] leading-[1.65] text-primary whitespace-pre-wrap break-words md:max-w-[80%] md:rounded-2xl md:rounded-br-md md:text-[15px] md:leading-7">
                      {msg.content}
                    </div>
                    {msg.createdAt && (
                      <time
                        dateTime={msg.createdAt}
                        title={formatFullTimestamp(msg.createdAt)}
                        className="font-mono text-[11px] tabular-nums text-muted/80"
                      >
                        {formatMessageTime(msg.createdAt)}
                      </time>
                    )}
                  </div>
                ) : (
                  <div key={msg.id} className="min-w-0 space-y-2">
                    <div className="flex items-center gap-2 text-sm text-secondary">
                      <CpuChip01Icon className="h-4 w-4 text-accent" />
                      <span className="font-medium text-primary">
                        {activeTask.name || '子 Agent'}
                      </span>
                      {msg.meta?.seconds !== undefined && (
                        <span className="font-mono text-xs tabular-nums text-muted">
                          {msg.meta.seconds}s
                        </span>
                      )}
                    </div>
                    <ChatPartsView
                      parts={
                        msg.parts.length > 0
                          ? msg.parts
                          : msg.content
                            ? [{ type: 'text', id: `${msg.id}-t`, text: msg.content }]
                            : []
                      }
                      collapseToolsByDefault
                      thoughtsAsText={thoughtsAsText}
                      onOpenFile={onOpenFile}
                    />
                    {msg.createdAt && (
                      <div className="flex items-center gap-2 pt-0.5">
                        <time
                          dateTime={msg.createdAt}
                          title={formatFullTimestamp(msg.createdAt)}
                          data-testid="subagent-message-time"
                          className="font-mono text-[11px] tabular-nums text-muted/80"
                        >
                          {formatMessageTime(msg.createdAt)}
                        </time>
                      </div>
                    )}
                  </div>
                )
              )}

              {activeParts.length > 0 && (
                <div className="min-w-0 space-y-1.5" data-testid="subagent-live-parts">
                  <div className="flex items-center gap-2 text-xs text-secondary">
                    <CpuChip01Icon className="h-3.5 w-3.5 text-accent" />
                    <span className="font-medium text-primary">
                      {activeTask.name || '子 Agent'}
                    </span>
                    {running && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-working" />}
                  </div>
                  <ChatPartsView
                    parts={activeParts}
                    streaming={running}
                    thoughtsAsText={thoughtsAsText}
                    onOpenFile={onOpenFile}
                  />
                </div>
              )}
            </>
          ) : data?.output ? (
            <pre
              className="rounded-xl border border-border bg-elevated p-3.5 font-mono text-xs leading-5 text-primary whitespace-pre-wrap break-words"
              data-testid="subagent-fallback-output"
            >
              {data.output}
            </pre>
          ) : (
            <div className="py-10 text-center text-xs text-muted">
              {running
                ? '子 Agent 正在执行，输出将每 2 秒自动同步...'
                : '暂无子 Agent 会话记录'}
            </div>
          )}
        </div>
      </div>

      {/* Footer */}
      <div className="shrink-0 border-t border-border-subtle bg-elevated px-4 py-2.5 md:px-6">
        <div className="flex w-full items-center justify-between gap-2 text-xs text-muted">
          <span className="truncate">子 Agent 会话由主会话调度运行</span>
          <button
            type="button"
            onClick={onBack}
            className="shrink-0 rounded-md border border-border bg-surface px-3 py-1 text-xs font-medium text-primary hover:bg-hover"
          >
            返回主会话
          </button>
        </div>
      </div>
    </div>
  )
}
