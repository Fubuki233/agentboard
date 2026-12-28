/**
 * ChatProgress.tsx - Progress of the chat's long-running scripts (barkeep):
 * rows above the composer (hover one for its details), the ring inside the
 * composer once the rows are collapsed, and the /progress dialog. Polling state
 * lives in chatProgressStore, so an update re-renders only these parts.
 */
import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { PreviewCard } from '@base-ui/react/preview-card'
import { Progress } from '@base-ui/react/progress'
import { ChevronDownIcon, XCloseIcon } from '@untitledui-icons/react/line'
import {
  formatProgressDuration,
  isBarProgressJob,
  isLiveProgressJob,
  progressAmount,
  progressCurrent,
  progressRingSummary,
  progressStatus,
  type ChatProgressJob,
  type ChatProgressSnapshot,
  type ChatProgressStatus,
} from '@shared/chatProgress'
import { useEscapeToClose } from '../../hooks/useEscapeToClose'
import { fetchChatProgressApi } from '../../lib/chatApi'
import { useChatProgressStore } from '../../stores/chatProgressStore'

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

const STROKE_CLASS: Record<ChatProgressStatus['tone'], string> = {
  normal: 'text-working',
  success: 'text-waiting',
  warning: 'text-approval',
  danger: 'text-danger',
}

const RING_RADIUS = 8
const RING_LENGTH = 2 * Math.PI * RING_RADIUS

function useProgressSnapshot(
  chatId: string,
  systemUser: string,
  scope: ChatProgressScope,
  enabled: boolean,
  busy: boolean
): { snapshot: ChatProgressSnapshot | null; error: string | null } {
  const shared = scope === 'session'
  const stored = useChatProgressStore((state) => (shared ? state.snapshots[chatId] : undefined))
  const [own, setOwn] = useState<ChatProgressSnapshot | null>(null)
  const snapshot = shared ? stored ?? null : own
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
        // An empty list again changes nothing on screen, so it is not stored again.
        if (shared) {
          const prev = useChatProgressStore.getState().snapshots[chatId]
          if (!(prev?.jobs.length === 0 && next.jobs.length === 0)) {
            useChatProgressStore.getState().setSnapshot(chatId, next)
          }
        } else {
          setOwn((prev) => (prev?.jobs.length === 0 && next.jobs.length === 0 ? prev : next))
        }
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
  }, [chatId, systemUser, scope, shared, enabled, intervalMs])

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

/** Opens a floating card with `children` while the pointer rests on `trigger`; a click still reaches it. */
function HoverDetails({
  trigger,
  align,
  children,
}: {
  trigger: ReactElement
  align: 'start' | 'end'
  children: React.ReactNode
}) {
  return (
    <PreviewCard.Root>
      <PreviewCard.Trigger delay={250} closeDelay={150} render={trigger} />
      <PreviewCard.Portal>
        <PreviewCard.Positioner side="top" align={align} sideOffset={8} collisionPadding={12} className="z-50">
          <PreviewCard.Popup
            data-testid="chat-progress-preview"
            className="max-h-[min(60dvh,480px)] w-[340px] max-w-[calc(100vw-24px)] space-y-4 overflow-y-auto overscroll-contain rounded-xl border border-border bg-elevated p-3.5 shadow-2xl"
          >
            {children}
          </PreviewCard.Popup>
        </PreviewCard.Positioner>
      </PreviewCard.Portal>
    </PreviewCard.Root>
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
  const row = (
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
  return (
    <HoverDetails trigger={row} align="start">
      <JobDetail job={job} now={now} />
    </HoverDetails>
  )
}

function ProgressBar({
  snapshot,
  onOpen,
  onCollapse,
}: {
  snapshot: ChatProgressSnapshot
  onOpen: () => void
  onCollapse: () => void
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
      <div className="mx-auto flex w-full max-w-[880px] items-start gap-1">
        <div className="min-w-0 flex-1">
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
        <button
          type="button"
          onClick={onCollapse}
          aria-label="收起进度"
          title="收起"
          data-testid="chat-progress-collapse"
          className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-hover hover:text-primary md:size-6"
        >
          <ChevronDownIcon className="h-4 w-4" />
        </button>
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

/** The collapsed bar: one ring in the composer's toolbar. Hover lists every job; a click brings the rows back. */
export function ChatProgressRing({ chatId }: { chatId: string }) {
  const collapsed = useChatProgressStore((state) => state.collapsed)
  const snapshot = useChatProgressStore((state) => state.snapshots[chatId])
  const summary = snapshot ? progressRingSummary(snapshot.jobs, snapshot.now) : null
  if (!collapsed || !snapshot || !summary) return null
  const jobs = snapshot.jobs.filter((job) => isBarProgressJob(job, snapshot.now))
  const value = summary.percent === null ? null : Math.floor(summary.percent)
  const ring = (
    <button
      type="button"
      onClick={() => useChatProgressStore.getState().setCollapsed(false)}
      aria-label="展开进度"
      data-testid="chat-progress-ring"
      className="flex size-[44px] shrink-0 items-center justify-center rounded-full transition-colors hover:bg-hover md:size-8"
    >
      <span className="relative flex">
        <Progress.Root value={value} aria-label="长任务进度" className={`flex ${STROKE_CLASS[summary.tone]}`}>
          <svg
            viewBox="0 0 20 20"
            aria-hidden="true"
            className={`size-5 -rotate-90 ${value === null ? 'animate-spin motion-reduce:animate-none' : ''}`}
          >
            <circle cx="10" cy="10" r={RING_RADIUS} fill="none" strokeWidth="2.5" className="stroke-border" />
            <circle
              cx="10"
              cy="10"
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeDasharray={RING_LENGTH}
              strokeDashoffset={RING_LENGTH * (1 - (value ?? 25) / 100)}
              className="transition-[stroke-dashoffset] duration-500 motion-reduce:transition-none"
            />
          </svg>
        </Progress.Root>
        {summary.count > 1 && (
          <span
            data-testid="chat-progress-ring-count"
            className="absolute -right-2 -top-2 min-w-[14px] rounded-full border border-border bg-elevated px-[3px] text-center text-[10px] leading-[12px] tabular-nums text-secondary"
          >
            {summary.count}
          </span>
        )}
      </span>
    </button>
  )
  return (
    <HoverDetails trigger={ring} align="end">
      {jobs.map((job) => (
        <JobDetail key={job.key} job={job} now={snapshot.now} />
      ))}
    </HoverDetails>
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
  const collapsed = useChatProgressStore((state) => state.collapsed)
  const open = useCallback(() => onScopeChange('session'), [onScopeChange])
  const close = useCallback(() => onScopeChange(null), [onScopeChange])
  const collapse = useCallback(() => useChatProgressStore.getState().setCollapsed(true), [])
  return (
    <>
      {own.snapshot && !collapsed && (
        <ProgressBar snapshot={own.snapshot} onOpen={open} onCollapse={collapse} />
      )}
      {scope && <ProgressDialog scope={scope} {...(scope === 'all' ? all : own)} onClose={close} />}
    </>
  )
}
