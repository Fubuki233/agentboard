/**
 * chatCliFormat.ts - Text of the chat's CLI notices for the agent-answered
 * commands: /status (login, quota windows, session state), /cost (session
 * usage) and the /rewind refusal reasons. Pure functions.
 */
import type {
  AcpQuotaMeter,
  AcpQuotaPool,
  ChatCliStatus,
  ChatLoginMethod,
  ChatSessionUsage,
} from '@shared/acp'

/** Local commands that only a Claude Code chat answers. */
export const CLAUDE_CLI_COMMANDS = new Set(['cost', 'login', 'logout', 'rewind', 'progress'])

const SESSION_STATUS_TEXT: Record<string, string> = {
  open: '已打开',
  saved: '已保存',
}

const METER_LABELS: Record<string, string> = {
  five_hour: '5 小时限额',
  seven_day: '每周限额',
  seven_day_overage_included: '每周限额（含超额）',
  monthly_cap: '每月额外用量',
}

const POOL_LABELS: Record<string, string> = {
  extra_usage: '额外用量',
}

const REWIND_REASONS: Record<string, string> = {
  busy: 'Claude 正在工作，稍后再试。',
  backgroundWork: '有后台任务或子代理在运行，结束后再试。',
  beforeCompaction: '这条消息在最近一次上下文压缩之前，无法回退到这里。',
  providerRefused: 'Claude Code 无法在这个位置恢复会话，请重试。',
  persistFailed: '回退点写入失败，请重试。',
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/** Local reset time: `HH:mm` today, `M月D日 HH:mm` otherwise. */
export function formatResetTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  return sameDay ? time : `${date.getMonth() + 1}月${date.getDate()}日 ${time}`
}

function meterLabel(pool: AcpQuotaPool, meter: AcpQuotaMeter): string {
  if (meter.meterId === 'seven_day' && pool.poolId !== 'plan') {
    const model = pool.label.replace(/\s*weekly$/i, '').trim()
    return model ? `${model} 每周限额` : meter.label
  }
  return METER_LABELS[meter.meterId] ?? (meter.label || pool.label)
}

function formatAmount(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

function meterValue(meter: AcpQuotaMeter): string {
  const parts: string[] = []
  if (meter.status === 'exceeded') parts.push('已用尽')
  else if (meter.usedPercent !== undefined) parts.push(`已用 ${meter.usedPercent}%`)
  if (meter.used !== undefined) {
    const limit = meter.limit !== undefined ? ` / ${formatAmount(meter.limit)}` : ''
    parts.push(`${formatAmount(meter.used)}${limit}${meter.unit ? ` ${meter.unit}` : ''}`)
  }
  if (meter.resetsAt) parts.push(`${formatResetTime(meter.resetsAt)} 重置`)
  return parts.join('，')
}

/** Quota lines of `quota/status`, one per meter. */
export function formatQuotaLines(pools: AcpQuotaPool[]): string[] {
  const lines: string[] = []
  for (const pool of pools) {
    if (pool.meters.length === 0) {
      if (pool.state === 'unavailable' || pool.description) {
        lines.push(`${POOL_LABELS[pool.poolId] ?? pool.label}：${pool.description ?? '不可用'}`)
      }
      continue
    }
    for (const meter of pool.meters) {
      const value = meterValue(meter)
      if (value) lines.push(`${meterLabel(pool, meter)}：${value}`)
    }
  }
  return lines
}

/** Lines /status adds for a Claude Code chat: session state, login, quota windows. */
export function formatCliStatusLines(status: ChatCliStatus): string[] {
  const lines: string[] = []
  if (status.sessionStatus) {
    lines.push(`会话状态：${SESSION_STATUS_TEXT[status.sessionStatus] ?? status.sessionStatus}`)
  }
  if (status.auth) {
    const { auth } = status
    if (auth.state === 'authenticated') {
      const account = auth.accounts.find((a) => a.active) ?? auth.accounts[0]
      if (account) {
        lines.push(`登录：${account.label}${account.description ? `（${account.description}）` : ''}`)
        if (account.email) lines.push(`账号：${account.email}`)
        if (account.organization) lines.push(`组织：${account.organization}`)
      } else {
        lines.push('登录：已登录')
      }
    } else if (auth.state === 'unauthenticated') {
      lines.push('登录：未登录，输入 /login 登录')
    } else {
      lines.push('登录：未知')
    }
  } else if (status.authError) {
    lines.push(`登录：读取失败（${status.authError}）`)
  }
  if (status.quota) {
    lines.push(...formatQuotaLines(status.quota))
  } else if (status.quotaError) {
    lines.push(`用量限额：读取失败（${status.quotaError}）`)
  }
  return lines
}

function formatTokens(value: number): string {
  return value.toLocaleString('en-US')
}

function formatCost(amount: number, currency: string | null): string {
  const digits = amount < 1 ? 4 : 2
  const value = amount.toFixed(digits)
  return !currency || currency.toUpperCase() === 'USD' ? `$${value}` : `${value} ${currency}`
}

/** Text of /cost. */
export function formatCliUsage(usage: ChatSessionUsage | null): string {
  if (!usage) return '本会话还没有用量记录。'
  const lines: string[] = []
  if (usage.costAmount !== null) lines.push(`花费：${formatCost(usage.costAmount, usage.costCurrency)}`)
  if (usage.contextUsed !== null) {
    const size = usage.contextSize ? ` / ${formatTokens(usage.contextSize)}` : ''
    lines.push(`上下文：${formatTokens(usage.contextUsed)}${size} tokens`)
  }
  if (usage.turns > 0) {
    const { tokens } = usage
    lines.push(`输入：${formatTokens(tokens.inputTokens)} tokens`)
    lines.push(`输出：${formatTokens(tokens.outputTokens)} tokens`)
    lines.push(`缓存读取：${formatTokens(tokens.cachedReadTokens)} tokens`)
    lines.push(`缓存写入：${formatTokens(tokens.cachedWriteTokens)} tokens`)
  }
  return lines.length > 0 ? lines.join('\n') : '本会话还没有用量记录。'
}

export function formatRewindRefusal(reason: string | undefined): string {
  return (reason && REWIND_REASONS[reason]) || '没有回退，请重试。'
}

/** The argument that picks a login method: its id without the `-login` suffix. */
export function loginMethodKey(method: ChatLoginMethod): string {
  return method.id.replace(/-login$/, '')
}

export function pickLoginMethod(methods: ChatLoginMethod[], args: string): ChatLoginMethod | null {
  const needle = args.trim().toLowerCase()
  if (!needle) return methods.length === 1 ? methods[0]! : null
  return (
    methods.find((m) => m.id.toLowerCase() === needle || loginMethodKey(m).toLowerCase() === needle) ??
    methods.find(
      (m) => m.id.toLowerCase().includes(needle) || m.name.toLowerCase().includes(needle)
    ) ??
    null
  )
}

export function formatLoginChoices(methods: ChatLoginMethod[]): string {
  return ['选择登录方式：', ...methods.map((m) => `/login ${loginMethodKey(m)}：${m.name}`)].join('\n')
}
