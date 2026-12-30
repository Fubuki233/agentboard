/**
 * AutomationsPanel.tsx - Sidebar panel for managing cross-Agent scheduled
 * automations (powered by croner on the ACP daemon). Uses a centered modal
 * dialog for creation, supports pause/resume, manual trigger, and delivery
 * history inspection.
 */
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  ClockIcon,
  PauseCircleIcon,
  PlayIcon,
  PlusIcon,
  RefreshCw01Icon,
  Trash01Icon,
  XCloseIcon,
} from '@untitledui-icons/react/line'
import type {
  AutomationScheduleKind,
  AutomationTargetMode,
  ScheduledAutomation,
  ScheduledAutomationRun,
} from '@shared/acp'
import type { AgentType } from '@shared/types'
import {
  createAutomationApi,
  deleteAutomationApi,
  fetchAutomationRunsApi,
  fetchAutomationsApi,
  runAutomationNowApi,
  updateAutomationApi,
} from '../lib/automationAndTaskApi'
import { useChatStore } from '../stores/chatStore'
import AgentIcon from './AgentIcon'
import { PanelHeader, PanelIconButton } from './PanelHeader'

export interface AutomationsPanelProps {
  systemUser: string
  defaultCwd?: string
  onOpenChat?: (chatId: string) => void
}

const CRON_PRESETS: Array<{ label: string; expr: string }> = [
  { label: '每小时', expr: '0 * * * *' },
  { label: '每天 09:00', expr: '0 9 * * *' },
  { label: '工作日 09:30', expr: '30 9 * * 1-5' },
]

function formatScheduleText(auto: ScheduledAutomation): string {
  if (auto.scheduleKind === 'cron') {
    return auto.cronExpression || 'Cron'
  }
  if (auto.scheduleKind === 'interval') {
    const secs = auto.intervalSeconds ?? 60
    if (secs % 3600 === 0) return `每 ${secs / 3600} 小时`
    if (secs % 60 === 0) return `每 ${secs / 60} 分钟`
    return `每 ${secs} 秒`
  }
  return auto.runAt ? `定时 ${formatShortTime(auto.runAt)}` : '一次性定时'
}

function formatShortTime(iso: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hours = String(date.getHours()).padStart(2, '0')
  const mins = String(date.getMinutes()).padStart(2, '0')
  return `${month}-${day} ${hours}:${mins}`
}

function runStatusLabel(status: ScheduledAutomationRun['status']): string {
  switch (status) {
    case 'succeeded':
      return '成功'
    case 'failed':
      return '失败'
    case 'running':
      return '执行中'
    case 'skipped':
      return '已跳过'
  }
}

export default function AutomationsPanel({
  systemUser,
  defaultCwd = '',
  onOpenChat,
}: AutomationsPanelProps) {
  const chats = useChatStore((state) => state.chats)
  const [automations, setAutomations] = useState<ScheduledAutomation[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [runsByAutoId, setRunsByAutoId] = useState<Record<string, ScheduledAutomationRun[]>>({})
  const [runningIds, setRunningIds] = useState<Record<string, true>>({})
  const [modalOpen, setModalOpen] = useState(false)

  // Modal form state
  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState('')
  const [scheduleKind, setScheduleKind] = useState<AutomationScheduleKind>('cron')
  const [cronExpression, setCronExpression] = useState('0 9 * * *')
  const [intervalMinutes, setIntervalMinutes] = useState('30')
  const [runAt, setRunAt] = useState('')
  const [targetMode, setTargetMode] = useState<AutomationTargetMode>('new_chat')
  const [targetChatId, setTargetChatId] = useState('')
  const [agentId, setAgentId] = useState('claude')
  const [cwd, setCwd] = useState(defaultCwd || '/shared/agentboard')
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const loadList = useCallback(async () => {
    setError(null)
    try {
      const list = await fetchAutomationsApi(systemUser)
      setAutomations(list)
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载定时任务失败')
    } finally {
      setLoading(false)
    }
  }, [systemUser])

  useEffect(() => {
    void loadList()
  }, [loadList])

  useEffect(() => {
    if (!modalOpen || typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setModalOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [modalOpen])

  const loadRuns = useCallback(
    async (automationId: string) => {
      try {
        const runs = await fetchAutomationRunsApi(automationId, systemUser)
        setRunsByAutoId((prev) => ({ ...prev, [automationId]: runs }))
      } catch {
        // ignore history fetch failure
      }
    },
    [systemUser]
  )

  const toggleExpand = (id: string) => {
    setExpandedId((prev) => {
      const next = prev === id ? null : id
      if (next) void loadRuns(next)
      return next
    })
  }

  const handleToggleEnabled = async (auto: ScheduledAutomation) => {
    setError(null)
    try {
      const updated = await updateAutomationApi(auto.id, {
        systemUser,
        enabled: !auto.enabled,
      })
      setAutomations((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新状态失败')
    }
  }

  const handleRunNow = async (auto: ScheduledAutomation) => {
    if (runningIds[auto.id]) return
    setRunningIds((prev) => ({ ...prev, [auto.id]: true }))
    setError(null)
    try {
      const { automation, run } = await runAutomationNowApi(auto.id, systemUser)
      setAutomations((prev) => prev.map((item) => (item.id === automation.id ? automation : item)))
      setRunsByAutoId((prev) => ({
        ...prev,
        [auto.id]: [run, ...(prev[auto.id] ?? []).filter((r) => r.id !== run.id)],
      }))
      setExpandedId(auto.id)
    } catch (err) {
      setError(err instanceof Error ? err.message : '触发失败')
    } finally {
      setRunningIds((prev) => {
        const next = { ...prev }
        delete next[auto.id]
        return next
      })
    }
  }

  const handleDelete = async (id: string) => {
    setError(null)
    try {
      await deleteAutomationApi(id, systemUser)
      setAutomations((prev) => prev.filter((item) => item.id !== id))
      if (expandedId === id) setExpandedId(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败')
    }
  }

  const handleCreateSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (submitting) return
    setFormError(null)
    setSubmitting(true)
    try {
      const created = await createAutomationApi({
        systemUser,
        name: name.trim(),
        prompt: prompt.trim(),
        scheduleKind,
        cronExpression: scheduleKind === 'cron' ? cronExpression.trim() : null,
        runAt: scheduleKind === 'once' ? new Date(runAt).toISOString() : null,
        intervalSeconds:
          scheduleKind === 'interval' ? Math.max(60, Math.round(Number(intervalMinutes) * 60)) : null,
        targetMode,
        targetChatId: targetMode === 'existing_chat' ? targetChatId : null,
        agentId,
        cwd: cwd.trim() || defaultCwd || '/shared/agentboard',
      })
      setAutomations((prev) => [created, ...prev])
      setName('')
      setPrompt('')
      setModalOpen(false)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '创建定时任务失败')
    } finally {
      setSubmitting(false)
    }
  }

  const modalContent = modalOpen ? (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={() => setModalOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="新建定时自动化"
        data-testid="automation-create-modal"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[460px] rounded-lg border border-border bg-elevated shadow-xl"
      >
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
          <h2 className="text-sm font-medium text-primary">新建定时自动化</h2>
          <button
            type="button"
            aria-label="关闭弹窗"
            onClick={() => setModalOpen(false)}
            className="flex size-7 items-center justify-center rounded text-muted hover:bg-hover hover:text-primary"
          >
            <XCloseIcon className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => void handleCreateSubmit(e)} className="space-y-3 p-4 text-xs">
          {formError && (
            <div role="alert" className="rounded border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-danger">
              {formError}
            </div>
          )}

          <div className="space-y-1">
            <label className="block text-secondary" htmlFor="auto-name">名称</label>
            <input
              id="auto-name"
              data-testid="automation-name-input"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：每日代码巡检"
              className="w-full rounded border border-border bg-base px-2.5 py-1.5 text-primary outline-none focus:border-secondary"
            />
          </div>

          <div className="space-y-1">
            <span className="block text-secondary">触发方式</span>
            <div className="flex gap-1.5">
              {(
                [
                  { id: 'cron', label: 'Cron 表达式' },
                  { id: 'interval', label: '固定间隔' },
                  { id: 'once', label: '一次性定时' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setScheduleKind(opt.id)}
                  className={`rounded border px-2.5 py-1 transition-colors ${
                    scheduleKind === opt.id
                      ? 'border-accent bg-accent/15 text-accent'
                      : 'border-border bg-base text-secondary hover:bg-hover'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {scheduleKind === 'cron' && (
            <div className="space-y-1.5">
              <input
                type="text"
                data-testid="automation-cron-input"
                value={cronExpression}
                onChange={(e) => setCronExpression(e.target.value)}
                placeholder="0 9 * * *"
                className="w-full rounded border border-border bg-base px-2.5 py-1.5 font-mono text-primary outline-none focus:border-secondary"
              />
              <div className="flex flex-wrap gap-1.5">
                {CRON_PRESETS.map((preset) => (
                  <button
                    key={preset.expr}
                    type="button"
                    onClick={() => setCronExpression(preset.expr)}
                    className="rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-secondary hover:bg-hover hover:text-primary"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {scheduleKind === 'interval' && (
            <div className="flex items-center gap-2">
              <span className="text-secondary">每隔</span>
              <input
                type="number"
                min={1}
                data-testid="automation-interval-input"
                value={intervalMinutes}
                onChange={(e) => setIntervalMinutes(e.target.value)}
                className="w-24 rounded border border-border bg-base px-2 py-1 text-primary outline-none focus:border-secondary"
              />
              <span className="text-secondary">分钟</span>
            </div>
          )}

          {scheduleKind === 'once' && (
            <input
              type="datetime-local"
              data-testid="automation-once-input"
              value={runAt}
              onChange={(e) => setRunAt(e.target.value)}
              className="w-full rounded border border-border bg-base px-2.5 py-1.5 text-primary outline-none focus:border-secondary"
            />
          )}

          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label className="block text-secondary" htmlFor="auto-target-mode">投递方式</label>
              <select
                id="auto-target-mode"
                value={targetMode}
                onChange={(e) => setTargetMode(e.target.value as AutomationTargetMode)}
                className="w-full rounded border border-border bg-base px-2 py-1.5 text-primary outline-none focus:border-secondary"
              >
                <option value="new_chat">新建会话</option>
                <option value="existing_chat">发往已有会话</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="block text-secondary" htmlFor="auto-agent">执行 Agent</label>
              <select
                id="auto-agent"
                value={agentId}
                onChange={(e) => setAgentId(e.target.value)}
                className="w-full rounded border border-border bg-base px-2 py-1.5 text-primary outline-none focus:border-secondary"
              >
                <option value="claude">Claude Code</option>
                <option value="codex">Codex</option>
                <option value="agy">Antigravity</option>
                <option value="dsh">DeepSeek Harness</option>
              </select>
            </div>
          </div>

          {targetMode === 'existing_chat' ? (
            <div className="space-y-1">
              <label className="block text-secondary" htmlFor="auto-chat">目标会话</label>
              <select
                id="auto-chat"
                value={targetChatId}
                onChange={(e) => setTargetChatId(e.target.value)}
                className="w-full rounded border border-border bg-base px-2 py-1.5 text-primary outline-none focus:border-secondary"
              >
                <option value="">选择会话</option>
                {chats
                  .filter((c) => !c.archived)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
              </select>
            </div>
          ) : (
            <div className="space-y-1">
              <label className="block text-secondary" htmlFor="auto-cwd">工作目录</label>
              <input
                id="auto-cwd"
                type="text"
                value={cwd}
                onChange={(e) => setCwd(e.target.value)}
                className="w-full rounded border border-border bg-base px-2.5 py-1.5 font-mono text-primary outline-none focus:border-secondary"
              />
            </div>
          )}

          <div className="space-y-1">
            <label className="block text-secondary" htmlFor="auto-prompt">定时提示词</label>
            <textarea
              id="auto-prompt"
              data-testid="automation-prompt-input"
              required
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="输入到点自动发送给 Agent 的指令"
              className="w-full rounded border border-border bg-base px-2.5 py-1.5 text-primary outline-none focus:border-secondary"
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded border border-border bg-base px-3 py-1.5 text-secondary hover:bg-hover hover:text-primary"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting || !name.trim() || !prompt.trim()}
              data-testid="automation-submit-btn"
              className="rounded bg-accent px-3 py-1.5 font-medium text-accent-foreground hover:bg-accent/90 disabled:opacity-50"
            >
              创建
            </button>
          </div>
        </form>
      </div>
    </div>
  ) : null

  return (
    <aside
      data-testid="automations-panel"
      className="flex h-full w-full flex-col bg-sidebar"
    >
      <PanelHeader title="定时自动化">
        <PanelIconButton
          icon={PlusIcon}
          label="新建定时自动化"
          onClick={() => {
            setFormError(null)
            setModalOpen(true)
          }}
        />
        <PanelIconButton
          icon={RefreshCw01Icon}
          label="刷新定时自动化"
          onClick={() => void loadList()}
        />
      </PanelHeader>

      {error && (
        <p role="alert" className="shrink-0 px-3 py-2 text-xs text-danger">
          {error}
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
        {loading && automations.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-muted">加载中</div>
        ) : automations.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-xs text-muted">
            <ClockIcon className="h-6 w-6 text-muted/70" aria-hidden="true" />
            <span>暂无定时自动化任务</span>
            <button
              type="button"
              data-testid="automation-empty-create-btn"
              onClick={() => {
                setFormError(null)
                setModalOpen(true)
              }}
              className="mt-1 rounded border border-border bg-elevated px-3 py-1 text-primary hover:bg-hover"
            >
              新建任务
            </button>
          </div>
        ) : (
          <ul className="space-y-1.5">
            {automations.map((auto) => {
              const isExpanded = expandedId === auto.id
              const runs = runsByAutoId[auto.id] ?? []
              const running = Boolean(runningIds[auto.id])
              return (
                <li
                  key={auto.id}
                  data-testid={`automation-item-${auto.id}`}
                  className="overflow-hidden rounded-lg border border-border bg-elevated text-xs"
                >
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => toggleExpand(auto.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        toggleExpand(auto.id)
                      }
                    }}
                    className="flex cursor-pointer items-start justify-between gap-2 px-2.5 py-2 transition-colors hover:bg-hover/60"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-1.5">
                        <AgentIcon agentType={auto.agentId as AgentType} className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate font-medium text-primary">{auto.name}</span>
                        {!auto.enabled && (
                          <span className="shrink-0 rounded bg-surface px-1.5 py-0.5 text-[10px] text-muted">
                            已暂停
                          </span>
                        )}
                        {auto.lastRunStatus === 'failed' && (
                          <span className="shrink-0 rounded bg-danger/15 px-1.5 py-0.5 text-[10px] text-danger">
                            上次失败
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted">
                        <span>{formatScheduleText(auto)}</span>
                        {auto.nextRunAt && auto.enabled && (
                          <span>下次 {formatShortTime(auto.nextRunAt)}</span>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        aria-label={auto.enabled ? '暂停定时任务' : '启用定时任务'}
                        title={auto.enabled ? '暂停' : '启用'}
                        data-testid={`automation-toggle-${auto.id}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleToggleEnabled(auto)
                        }}
                        className="flex size-6 items-center justify-center rounded text-muted hover:bg-surface hover:text-primary"
                      >
                        {auto.enabled ? (
                          <PauseCircleIcon className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <PlayIcon className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </button>
                      <button
                        type="button"
                        aria-label="立即执行"
                        title="立即执行"
                        disabled={running}
                        data-testid={`automation-run-${auto.id}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleRunNow(auto)
                        }}
                        className="flex size-6 items-center justify-center rounded text-muted hover:bg-surface hover:text-accent disabled:opacity-50"
                      >
                        <PlayIcon className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label="删除定时任务"
                        title="删除"
                        data-testid={`automation-delete-${auto.id}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleDelete(auto.id)
                        }}
                        className="flex size-6 items-center justify-center rounded text-muted hover:bg-surface hover:text-danger"
                      >
                        <Trash01Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {isExpanded && (
                    <div
                      data-testid={`automation-runs-${auto.id}`}
                      className="space-y-1.5 border-t border-border-subtle bg-surface/40 px-2.5 py-2"
                    >
                      <div className="line-clamp-2 text-[11px] text-secondary">{auto.prompt}</div>
                      <div className="text-[11px] font-medium text-muted">最近执行记录</div>
                      {runs.length === 0 ? (
                        <div className="text-[11px] text-muted">暂无执行记录</div>
                      ) : (
                        <ul className="space-y-1">
                          {runs.slice(0, 6).map((run) => (
                            <li
                              key={run.id}
                              className="flex items-center justify-between gap-2 text-[11px]"
                            >
                              <span className="font-mono text-muted">
                                {formatShortTime(run.startedAt)}
                              </span>
                              <span
                                className={
                                  run.status === 'failed'
                                    ? 'text-danger'
                                    : run.status === 'succeeded'
                                      ? 'text-waiting'
                                      : 'text-secondary'
                                }
                              >
                                {runStatusLabel(run.status)}
                              </span>
                              {run.chatId && onOpenChat && (
                                <button
                                  type="button"
                                  onClick={() => onOpenChat(run.chatId!)}
                                  className="text-accent hover:underline"
                                >
                                  查看会话
                                </button>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {modalContent && typeof document !== 'undefined' && document.body
        ? createPortal(modalContent, document.body)
        : modalContent}
    </aside>
  )
}
