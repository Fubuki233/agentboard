/**
 * ChatProgress.tsx - Progress of the chat's long-running scripts (barkeep):
 * rows beside the composer, and the /progress dialog with every detail. Keeps
 * its polling state here so an update does not re-render the whole chat.
 */
import { useCallback, useEffect, useState } from 'react'
import { Progress } from '@base-ui/react/progress'
import { XCloseIcon } from '@untitledui-icons/react/line'
import {
  formatProgressDuration,
  isBarProgressJob,
  isLiveProgressJob,
  progressAmount,
  progressCurrent,
  progressStatus,
  type ChatProgressJob,
  type ChatProgressSnapshot,
  type ChatProgressStatus,
} from '@shared/chatProgress'
import { useEscapeToClose } from '../../hooks/useEscapeToClose'
import { fetchChatProgressApi } from '../../lib/chatApi'

export type ChatProgressScope = 'session' | 'all'

const ACTIVE_POLL_MS = 2000
const IDLE_POLL_MS = 15_000
const BAR_LINES = 4

const FILL_CLASS: Record<ChatProgressStatus['tone'], string> = {
  normal: 'bg-working',
  success: 'bg-waiting',
  warning: 'bg-approval',
  danger: 'bg-danger',
}

function useProgressSnapshot(
  chatId: string,
  systemUser: string,
  scope: ChatProgressScope,
  enabled: boolean,
  busy: boolean
): { snapshot: ChatProgressSnapshot | null; error: string | null } {
  const [snapshot, setSnapshot] = useState<ChatProgressSnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  const live = snapshot?.jobs.some((job) => isLiveProgressJob(job, snapshot.now)) ?? false
  const intervalMs = busy || live ? ACTIVE_POLL_MS : IDLE_POLL_MS

  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return
    let disposed = false
    let inFlight = false
    const load = async () => {
      if (inFlight || document.visibilityState === 'hidden') return
      inFlight = true
      try {
        const next = await fetchChatProgressApi(chatId, systemUser, scope)
        if (disposed) return
        setSnapshot((prev) => (prev?.jobs.length === 0 && next.jobs.length === 0 ? prev : next))
        setError(null)
      } catch (err) {
        // What was read before stays on screen; the next poll tries again.
        if (!disposed) setError(err instanceof Error ? err.message : '无法读取任务进度')
      } finally {
        inFlight = false
      }
    }
    void load()
    const timer = setInterval(() => void load(), intervalMs)
    const onVisible = () => void load()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      disposed = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [chatId, systemUser, scope, enabled, intervalMs])

  return { snapshot, error }
}

function JobMeter({ job, now, className }: { job: ChatProgressJob; now: number; className?: string }) {
  return (
    <Progress.Root value={job.percent} aria-label={job.name} className={className}>
      <Progress.Track className="h-1.5 overflow-hidden rounded-full bg-border">
        <Progress.Indicator
          className={`h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none ${
            FILL_CLASS[progressStatus(job, now).tone]
          }`}
        />
      </Progress.Track>
    </Progress.Root>
  )
}

/** One job on one line; columns line up between rows. */
function BarRow({
  job,
  now,
  showCurrent,
  onOpen,
}: {
  job: ChatProgressJob
  now: number
  showCurrent: boolean
  onOpen: () => void
}) {
  const status = progressStatus(job, now)
  const live = isLiveProgressJob(job, now)
  const [amount, speed] = progressAmount(job, now)
  let right = status.label.split(' ')[0]
  if (live && job.percent === null) right = job.rate === null ? '' : speed
  else if (live) right = job.etaSeconds === null ? '' : `剩${formatProgressDuration(job.etaSeconds)}`
  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid="chat-progress-row"
      className="flex min-h-[32px] w-full flex-col justify-center rounded-md px-1 py-0.5 text-left text-xs transition-colors hover:bg-hover md:min-h-[24px]"
    >
      <span className="flex w-full items-center gap-2 md:gap-3">
        <span className="w-[35%] max-w-[220px] shrink-0 truncate font-medium text-primary">
          {job.name}
        </span>
        {job.percent === null ? (
          <span className="min-w-0 flex-1 truncate text-right tabular-nums text-secondary">
            {amount}
          </span>
        ) : (
          <>
            <JobMeter job={job} now={now} className="min-w-0 flex-1" />
            <span className="w-9 shrink-0 text-right tabular-nums text-primary">
              {Math.floor(job.percent)}%
            </span>
          </>
        )}
        <span
          className={`w-[5.5rem] shrink-0 truncate tabular-nums ${
            status.tone === 'danger' ? 'text-danger' : 'text-secondary'
          }`}
        >
          {right}
        </span>
      </span>
      {showCurrent && (
        <span className="w-full truncate text-[11px] text-muted">{progressCurrent(job)}</span>
      )}
    </button>
  )
}

function ProgressBar({
  snapshot,
  onOpen,
}: {
  snapshot: ChatProgressSnapshot
  onOpen: () => void
}) {
  const { now } = snapshot
  const jobs = snapshot.jobs.filter((job) => isBarProgressJob(job, now))
  if (jobs.length === 0) return null
  const shown = jobs.slice(0, jobs.length > BAR_LINES ? BAR_LINES - 1 : BAR_LINES)
  const hidden = jobs.length - shown.length
  // Lines the jobs leave free tell what the running ones work on.
  const spare = BAR_LINES - shown.length - (hidden > 0 ? 1 : 0)
  const withCurrent = new Set(
    shown
      .filter((job) => isLiveProgressJob(job, now) && progressCurrent(job))
      .slice(0, spare)
      .map((job) => job.key)
  )
  return (
    <div
      className="shrink-0 border-t border-border-subtle bg-base px-4 py-1 md:px-10"
      data-testid="chat-progress-bar"
    >
      <div className="mx-auto w-full max-w-[880px]">
        {shown.map((job) => (
          <BarRow
            key={job.key}
            job={job}
            now={now}
            showCurrent={withCurrent.has(job.key)}
            onOpen={onOpen}
          />
        ))}
        {hidden > 0 && (
          <button
            type="button"
            onClick={onOpen}
            data-testid="chat-progress-more"
            className="min-h-[32px] rounded-md px-1 text-xs text-secondary transition-colors hover:bg-hover hover:text-primary md:min-h-[24px]"
          >
            {`还有 ${hidden} 个`}
          </button>
        )}
      </div>
    </div>
  )
}

function JobDetail({ job, now }: { job: ChatProgressJob; now: number }) {
  const status = progressStatus(job, now)
  const current = progressCurrent(job)
  const details = job.state === 'running' || job.state === 'failed' ? job.details : []
  return (
    <section data-testid="chat-progress-job" className="space-y-1.5 text-xs">
      <div className="flex items-baseline justify-between gap-3">
        <h4 className="min-w-0 break-words text-sm font-medium text-primary">{job.name}</h4>
        {status.label && (
          <span
            className={`shrink-0 tabular-nums ${
              status.tone === 'danger' ? 'text-danger' : 'text-secondary'
            }`}
          >
            {status.label}
          </span>
        )}
      </div>
      {job.percent !== null && (
        <div className="flex items-center gap-3">
          <JobMeter job={job} now={now} className="min-w-0 flex-1" />
          <span className="shrink-0 tabular-nums text-primary">{job.percent.toFixed(1)}%</span>
        </div>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-0.5 tabular-nums text-secondary">
        {progressAmount(job, now).map((part) => (
          <span key={part}>{part}</span>
        ))}
      </div>
      {job.message && <div className="break-words text-secondary">{job.message}</div>}
      {current && <div className="break-words text-primary">{current}</div>}
      {details.length > 0 && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-0.5">
          {details.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-muted">{name}</dt>
              <dd className="break-words text-secondary">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  )
}

function ProgressDialog({
  scope,
  snapshot,
  error,
  onClose,
}: {
  scope: ChatProgressScope
  snapshot: ChatProgressSnapshot | null
  error: string | null
  onClose: () => void
}) {
  useEscapeToClose(true, onClose)
  const empty = scope === 'all' ? '没有长任务' : '本会话没有长任务'
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="chat-progress-title"
        data-testid="chat-progress-dialog"
        className="flex max-h-[80dvh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-border bg-elevated shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-border-subtle px-4 py-3">
          <h3 id="chat-progress-title" className="text-sm font-semibold text-primary">
            {scope === 'all' ? '长任务进度（所有会话）' : '长任务进度'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭进度弹窗"
            className="flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-primary"
          >
            <XCloseIcon className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain p-4">
          {snapshot ? (
            snapshot.jobs.length > 0 ? (
              snapshot.jobs.map((job) => <JobDetail key={job.key} job={job} now={snapshot.now} />)
            ) : (
              <div className="py-6 text-center text-xs text-muted">{empty}</div>
            )
          ) : error ? (
            <div className="py-6 text-center text-xs text-danger">{error}</div>
          ) : (
            <div className="animate-pulse space-y-3">
              {[0, 1].map((i) => (
                <div key={i} className="h-12 rounded-lg bg-surface" />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export default function ChatProgress({
  chatId,
  systemUser,
  busy,
  scope,
  onScopeChange,
}: {
  chatId: string
  systemUser: string
  /** A reply or background work is running, so a script may start any moment. */
  busy: boolean
  /** Which jobs the open dialog shows; null while it is closed. */
  scope: ChatProgressScope | null
  onScopeChange: (scope: ChatProgressScope | null) => void
}) {
  const own = useProgressSnapshot(chatId, systemUser, 'session', true, busy || scope === 'session')
  const all = useProgressSnapshot(chatId, systemUser, 'all', scope === 'all', true)
  const open = useCallback(() => onScopeChange('session'), [onScopeChange])
  const close = useCallback(() => onScopeChange(null), [onScopeChange])
  return (
    <>
      {own.snapshot && <ProgressBar snapshot={own.snapshot} onOpen={open} />}
      {scope && <ProgressDialog scope={scope} {...(scope === 'all' ? all : own)} onClose={close} />}
    </>
  )
}
