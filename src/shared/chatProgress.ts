/**
 * chatProgress.ts - Progress of long-running scripts reported through the
 * barkeep plugin (https://github.com/Fubuki233/barkeep, PROTOCOL.md contract v5).
 * The plugin draws them in Claude Code's terminal UI, which an ACP chat does not
 * have, so Agentboard reads the same state files and follows the same display
 * rules. Pure functions; all times are unix seconds.
 */
export type ChatProgressState = 'running' | 'done' | 'failed' | 'cancelled'

export interface ChatProgressJob {
  /** Unique within one snapshot; not for display. */
  key: string
  name: string
  unit: string
  state: ChatProgressState
  done: number
  total: number | null
  percent: number | null
  rate: number | null
  etaSeconds: number | null
  message: string
  label: string
  current: string
  details: [string, string][]
  startedAt: number
  progressAt: number
  heartbeatAt: number
  finishedAt: number | null
}

export interface ChatProgressSnapshot {
  jobs: ChatProgressJob[]
  /** Server clock when the files were read; ages are measured against it. */
  now: number
}

export interface ChatProgressStatus {
  label: string
  tone: 'normal' | 'success' | 'warning' | 'danger'
}

const STALE_HEARTBEAT_S = 30
const SLOW_PROGRESS_S = 600
const KEEP_FINISHED_S = 30 * 60
const KEEP_FAILED_S = 24 * 3600
const KEEP_IN_BAR_S = 10 * 60
const STATES: readonly string[] = ['running', 'done', 'failed', 'cancelled']

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function detailsOf(value: unknown): [string, string][] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  return Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string'
  )
}

/** One state file, or null when it is not a usable barkeep job. */
export function parseProgressJob(raw: string, key: string): ChatProgressJob | null {
  let data: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    data = parsed as Record<string, unknown>
  } catch {
    return null
  }
  const heartbeatAt = numberOrNull(data.heartbeat_at)
  if (heartbeatAt === null || typeof data.state !== 'string' || !STATES.includes(data.state)) {
    return null
  }
  return {
    key,
    name: textOf(data.name) || textOf(data.id) || '未命名任务',
    unit: textOf(data.unit),
    state: data.state as ChatProgressState,
    done: numberOrNull(data.done) ?? 0,
    total: numberOrNull(data.total),
    percent: numberOrNull(data.percent),
    rate: numberOrNull(data.rate),
    etaSeconds: numberOrNull(data.eta_seconds),
    message: textOf(data.message),
    label: textOf(data.label),
    current: textOf(data.current),
    details: detailsOf(data.details),
    startedAt: numberOrNull(data.started_at) ?? 0,
    progressAt: numberOrNull(data.progress_at) ?? heartbeatAt,
    heartbeatAt,
    finishedAt: numberOrNull(data.finished_at),
  }
}

/** Running, and its process still writes heartbeats. */
export function isLiveProgressJob(job: ChatProgressJob, now: number): boolean {
  return job.state === 'running' && now - job.heartbeatAt <= STALE_HEARTBEAT_S
}

function endedAgo(job: ChatProgressJob, now: number): number {
  return now - (job.finishedAt ?? job.heartbeatAt)
}

/** Whether the job still belongs beside the composer; the dialog keeps it longer. */
export function isBarProgressJob(job: ChatProgressJob, now: number): boolean {
  return isLiveProgressJob(job, now) || endedAgo(job, now) <= KEEP_IN_BAR_S
}

function isKept(job: ChatProgressJob, now: number): boolean {
  const keep = job.state === 'running' || job.state === 'failed' ? KEEP_FAILED_S : KEEP_FINISHED_S
  return endedAgo(job, now) <= keep
}

function rankOf(job: ChatProgressJob, now: number): number {
  if (job.state === 'running') return isLiveProgressJob(job, now) ? 0 : 1
  return { failed: 2, cancelled: 3, done: 4 }[job.state]
}

/** Drops jobs past their retention; live ones first, then by how much they need a look. */
export function arrangeProgressJobs(jobs: ChatProgressJob[], now: number): ChatProgressJob[] {
  return jobs
    .filter((job) => isKept(job, now))
    .sort((a, b) => rankOf(a, now) - rankOf(b, now) || b.startedAt - a.startedAt)
}

export function formatProgressDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  if (s < 60) return `${s}秒`
  const minutes = Math.floor(s / 60)
  if (minutes < 60) return `${minutes}分钟`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return minutes % 60 ? `${hours}小时${minutes % 60}分` : `${hours}小时`
  return `${Math.floor(hours / 24)}天${hours % 24}小时`
}

function formatCount(value: number): string {
  return value.toLocaleString('en-US', { maximumFractionDigits: 1 })
}

/** State text; empty while a job runs normally. */
export function progressStatus(job: ChatProgressJob, now: number): ChatProgressStatus {
  if (job.state === 'failed') return { label: '失败', tone: 'danger' }
  if (job.state === 'cancelled') return { label: '已取消', tone: 'warning' }
  if (job.state === 'done') {
    const ago = endedAgo(job, now)
    return {
      label: `完成 ${ago < 60 ? '刚刚' : `${formatProgressDuration(ago)}前`}`,
      tone: 'success',
    }
  }
  if (!isLiveProgressJob(job, now)) {
    return {
      label: `可能已停止 ${formatProgressDuration(now - job.heartbeatAt)}无心跳`,
      tone: 'warning',
    }
  }
  if (now - job.progressAt > SLOW_PROGRESS_S) {
    return { label: `${formatProgressDuration(now - job.progressAt)}无进展`, tone: 'warning' }
  }
  return { label: '', tone: 'normal' }
}

/** Amount, speed and time left. A job that no longer runs has only stale speeds, so just the amount. */
export function progressAmount(job: ChatProgressJob, now: number): string[] {
  const parts = [
    job.total === null
      ? `已处理 ${formatCount(job.done)}${job.unit}`
      : `${formatCount(job.done)}/${formatCount(job.total)}${job.unit}`,
  ]
  if (!isLiveProgressJob(job, now)) return parts
  if (job.rate !== null) parts.push(`${formatCount(job.rate)}${job.unit}/秒`)
  if (job.etaSeconds !== null) parts.push(`剩 ${formatProgressDuration(job.etaSeconds)}`)
  return parts
}

/** What the job works on, e.g. "正在爬: baidu.com". Ended jobs keep it only when it shows where they stopped. */
export function progressCurrent(job: ChatProgressJob): string {
  if (!job.current || job.state === 'done' || job.state === 'cancelled') return ''
  return job.label ? `${job.label}: ${job.current}` : job.current
}

export interface ChatProgressRingSummary {
  /** 0-100; null while every live job lacks a total, so the ring spins. 100 once nothing runs. */
  percent: number | null
  tone: ChatProgressStatus['tone']
  /** How many jobs the ring stands for. */
  count: number
}

const TONE_RANK: Record<ChatProgressStatus['tone'], number> = {
  success: 0,
  normal: 1,
  warning: 2,
  danger: 3,
}

/** One ring for the jobs the bar would show: their mean progress and the state that most needs a look. */
export function progressRingSummary(
  jobs: ChatProgressJob[],
  now: number
): ChatProgressRingSummary | null {
  const shown = jobs.filter((job) => isBarProgressJob(job, now))
  if (shown.length === 0) return null
  const live = shown.filter((job) => isLiveProgressJob(job, now))
  const percents = live.flatMap((job) => (job.percent === null ? [] : [job.percent]))
  let percent: number | null = 100
  if (live.length > 0) {
    percent = percents.length > 0 ? percents.reduce((a, b) => a + b, 0) / percents.length : null
  }
  let tone: ChatProgressStatus['tone'] = 'success'
  for (const job of shown) {
    const next = progressStatus(job, now).tone
    if (TONE_RANK[next] > TONE_RANK[tone]) tone = next
  }
  return { percent, tone, count: shown.length }
}
