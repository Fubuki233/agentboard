/**
 * subscriptionQuota.ts - Reads local credentials/logs and queries subscription
 * quota usage for Claude Code, Codex CLI, and Antigravity CLI (agy).
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  QuotaProviderId,
  SubscriptionQuotaProvider,
  SubscriptionQuotasResponse,
  SubscriptionQuotaWindow,
} from '../shared/types'

const FETCH_TIMEOUT_MS = 4500
const DEFAULT_CACHE_TTL_MS = 10 * 60_000
const CODEX_LOG_TAIL_BYTES = 128 * 1024

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>

export interface QuotaFetchOptions {
  homeDir?: string
  claudeConfigDir?: string
  codexHomeDir?: string
  agyHomeDir?: string
  dshHomeDir?: string
  fetchImpl?: FetchLike
  now?: () => number
  forceRefresh?: boolean
  cacheTtlMs?: number
  systemUser?: string
}

export interface ResolvedAccountIdentity {
  provider: string
  accountKey: string
  accountLabel: string
  plan: string | null
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split('.')
  if (parts.length < 2 || !parts[1]) return null
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8')
    const parsed: unknown = JSON.parse(json)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function resolveClaudeAccountIdentity(homeDir: string, claudeDir: string): ResolvedAccountIdentity {
  const claudeJson = readJsonFile(path.join(homeDir, '.claude.json'))
  const oauthAccount =
    claudeJson && typeof claudeJson.oauthAccount === 'object' && claudeJson.oauthAccount !== null
      ? (claudeJson.oauthAccount as Record<string, unknown>)
      : null
  const creds = readJsonFile(path.join(claudeDir, '.credentials.json'))
  const oauth =
    creds && typeof creds.claudeAiOauth === 'object' && creds.claudeAiOauth !== null
      ? (creds.claudeAiOauth as Record<string, unknown>)
      : null

  const email = nonEmptyString(oauthAccount?.emailAddress)
  const accountUuid = nonEmptyString(oauthAccount?.accountUuid)
  const orgName = nonEmptyString(oauthAccount?.organizationName)
  const plan =
    nonEmptyString(oauthAccount?.planDisplayName) ??
    formatPlanName(oauth?.subscriptionType) ??
    null
  const keyPart = email ?? accountUuid ?? 'default'
  const label = email ?? (orgName ? `Claude (${orgName})` : 'Claude 账号')
  return {
    provider: 'claude',
    accountKey: `claude:${keyPart}`,
    accountLabel: label,
    plan,
  }
}

function resolveCodexAccountIdentity(codexDir: string): ResolvedAccountIdentity {
  const auth = readJsonFile(path.join(codexDir, 'auth.json'))
  const tokens =
    auth && typeof auth.tokens === 'object' && auth.tokens !== null
      ? (auth.tokens as Record<string, unknown>)
      : null
  const idToken = nonEmptyString(tokens?.id_token)
  const jwt = idToken ? decodeJwtPayload(idToken) : null
  const email = nonEmptyString(jwt?.email)
  const accountId = nonEmptyString(tokens?.account_id) ?? nonEmptyString(auth?.account_id)
  const hasApiKey = Boolean(nonEmptyString(auth?.OPENAI_API_KEY))
  if (email || accountId) {
    return {
      provider: 'codex',
      accountKey: `codex:${email ?? accountId}`,
      accountLabel: email ?? `Codex (${accountId!.slice(0, 8)})`,
      plan: null,
    }
  }
  if (hasApiKey) {
    return {
      provider: 'codex',
      accountKey: 'codex:api-key',
      accountLabel: 'Codex API Key',
      plan: 'API Key',
    }
  }
  return {
    provider: 'codex',
    accountKey: 'codex:default',
    accountLabel: 'Codex 账号',
    plan: null,
  }
}

function resolveAgyAccountIdentity(agyDir: string, homeDir: string): ResolvedAccountIdentity {
  const candidates = [
    path.join(agyDir, 'antigravity-oauth-token-unified'),
    path.join(agyDir, 'antigravity-oauth-token'),
    path.join(agyDir, 'oauth_creds.json'),
    path.join(agyDir, 'credentials.json'),
    path.join(agyDir, 'acp_token.json'),
    path.join(agyDir, 'auth.json'),
    path.join(homeDir, '.gemini', 'oauth_creds.json'),
  ]
  for (const filePath of candidates) {
    const data = readJsonFile(filePath)
    if (!data) continue
    const nestedToken =
      typeof data.token === 'object' && data.token !== null && !Array.isArray(data.token)
        ? (data.token as Record<string, unknown>)
        : null
    const idToken =
      nonEmptyString(nestedToken?.id_token) ?? nonEmptyString(data.id_token)
    const jwt = idToken ? decodeJwtPayload(idToken) : null
    const email =
      nonEmptyString(data.id_token_email) ??
      nonEmptyString(data.email) ??
      nonEmptyString(jwt?.email)
    const projectId = nonEmptyString(data.project_id) ?? nonEmptyString(data.projectId)
    if (email || projectId) {
      return {
        provider: 'agy',
        accountKey: `agy:${email ?? projectId}`,
        accountLabel: email ?? `Antigravity (${projectId})`,
        plan: null,
      }
    }
  }
  return {
    provider: 'agy',
    accountKey: 'agy:default',
    accountLabel: 'Antigravity 账号',
    plan: null,
  }
}

export function resolveSubscriptionAccountIdentity(
  agentId: string,
  options: Pick<
    QuotaFetchOptions,
    'homeDir' | 'claudeConfigDir' | 'codexHomeDir' | 'agyHomeDir' | 'dshHomeDir'
  > = {}
): ResolvedAccountIdentity {
  const homeDir = options.homeDir || process.env.HOME || os.homedir()
  const claudeDir =
    options.claudeConfigDir ||
    process.env.CLAUDE_CONFIG_DIR?.trim() ||
    path.join(homeDir, '.claude')
  const codexDir =
    options.codexHomeDir ||
    process.env.CODEX_HOME?.trim() ||
    path.join(homeDir, '.codex')
  const agyDir =
    options.agyHomeDir ||
    process.env.AGY_HOME?.trim() ||
    path.join(homeDir, '.gemini', 'antigravity-cli')

  if (agentId === 'claude') {
    return resolveClaudeAccountIdentity(homeDir, claudeDir)
  }
  if (agentId === 'codex') {
    return resolveCodexAccountIdentity(codexDir)
  }
  if (agentId === 'agy') {
    return resolveAgyAccountIdentity(agyDir, homeDir)
  }
  if (agentId === 'dsh') {
    return {
      provider: 'dsh',
      accountKey: 'dsh:deepseek',
      accountLabel: 'DeepSeek (按量计费)',
      plan: '按量计费',
    }
  }
  return {
    provider: agentId,
    accountKey: `${agentId}:default`,
    accountLabel: agentId,
    plan: null,
  }
}

interface CacheEntry {
  expiresAt: number
  response: SubscriptionQuotasResponse
}

const quotaCache = new Map<string, CacheEntry>()

export function clearSubscriptionQuotaCache(): void {
  quotaCache.clear()
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10))
}

function toIsoTimestamp(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    const parsed = Date.parse(trimmed)
    return Number.isNaN(parsed) ? null : new Date(parsed).toISOString()
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Values > 1e12 are ms; otherwise epoch seconds.
    const ms = value > 1e12 ? value : value * 1000
    return new Date(ms).toISOString()
  }
  return null
}

function formatWindowLabel(secondsOrMinutes: number | null | undefined, isMinutes: boolean, fallback: string): string {
  if (typeof secondsOrMinutes !== 'number' || !Number.isFinite(secondsOrMinutes) || secondsOrMinutes <= 0) {
    return fallback
  }
  const minutes = isMinutes ? secondsOrMinutes : Math.round(secondsOrMinutes / 60)
  if (minutes >= 1440 && minutes % 1440 === 0) {
    return `${minutes / 1440}d`
  }
  if (minutes >= 60 && minutes % 60 === 0) {
    return `${minutes / 60}h`
  }
  return `${minutes}m`
}

function formatPlanName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  return trimmed
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}

function readJsonFile(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null
    const raw = fs.readFileSync(filePath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null
    }
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

async function fetchJsonWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> | null }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal })
    let data: Record<string, unknown> | null = null
    try {
      const parsed: unknown = await response.json()
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>
      }
    } catch {
      data = null
    }
    return { ok: response.ok, status: response.status, data }
  } finally {
    clearTimeout(timer)
  }
}

function makeWindow(
  id: string,
  label: string,
  usedPercent: number | null,
  resetsAt: string | null,
  windowMinutes: number | null = null
): SubscriptionQuotaWindow {
  const used = usedPercent === null ? null : clampPercent(usedPercent)
  const remaining = used === null ? null : clampPercent(100 - used)
  return {
    id,
    label,
    usedPercent: used,
    remainingPercent: remaining,
    resetsAt,
    windowMinutes,
  }
}

export function parseClaudeUsagePayload(
  payload: Record<string, unknown>,
  plan: string | null,
  fetchedAt: string
): SubscriptionQuotaProvider {
  const windows: SubscriptionQuotaWindow[] = []
  const defs: Array<{ key: string; label: string; windowMinutes: number }> = [
    { key: 'five_hour', label: '5h', windowMinutes: 300 },
    { key: 'seven_day', label: '7d', windowMinutes: 10080 },
    { key: 'seven_day_sonnet', label: '7d Sonnet', windowMinutes: 10080 },
    { key: 'seven_day_opus', label: '7d Opus', windowMinutes: 10080 },
  ]

  for (const def of defs) {
    const bucket = payload[def.key]
    if (typeof bucket !== 'object' || bucket === null || Array.isArray(bucket)) continue
    const record = bucket as Record<string, unknown>
    const utilization = typeof record.utilization === 'number' ? record.utilization : null
    if (utilization === null) continue
    windows.push(
      makeWindow(
        def.key,
        def.label,
        utilization,
        toIsoTimestamp(record.resets_at),
        def.windowMinutes
      )
    )
  }

  let note: string | null = null
  const extra = payload.extra_usage
  if (typeof extra === 'object' && extra !== null && !Array.isArray(extra)) {
    const extraRec = extra as Record<string, unknown>
    if (extraRec.is_enabled === true && typeof extraRec.utilization === 'number') {
      note = `Extra ${clampPercent(extraRec.utilization)}%`
    }
  }

  return {
    provider: 'claude',
    status: windows.length > 0 ? 'ok' : 'unavailable',
    plan,
    windows,
    note,
    source: 'oauth',
    fetchedAt,
  }
}

async function fetchClaudeQuota(
  claudeDir: string,
  fetchImpl: FetchLike,
  fetchedAt: string,
  previous?: SubscriptionQuotaProvider
): Promise<SubscriptionQuotaProvider> {
  const credPath = path.join(claudeDir, '.credentials.json')
  const creds = readJsonFile(credPath)
  const oauth =
    creds && typeof creds.claudeAiOauth === 'object' && creds.claudeAiOauth !== null
      ? (creds.claudeAiOauth as Record<string, unknown>)
      : null

  const accessToken = typeof oauth?.accessToken === 'string' ? oauth.accessToken.trim() : ''
  const plan = formatPlanName(oauth?.subscriptionType)

  if (!accessToken) {
    return {
      provider: 'claude',
      status: 'not_logged_in',
      plan,
      windows: [],
      source: 'none',
      fetchedAt,
    }
  }

  try {
    const res = await fetchJsonWithTimeout(fetchImpl, 'https://api.anthropic.com/api/oauth/usage', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'anthropic-beta': 'oauth-2025-04-20',
        Accept: 'application/json',
        'User-Agent': 'agentboard',
      },
    })

    if (res.status === 429) {
      if (previous && previous.status === 'ok' && previous.windows.length > 0) {
        return { ...previous, note: previous.note ? `${previous.note} (cached)` : 'cached' }
      }
      return {
        provider: 'claude',
        status: 'rate_limited',
        plan,
        windows: [],
        error: 'Rate limited',
        source: 'oauth',
        fetchedAt,
      }
    }

    if (res.status === 401 || res.status === 403) {
      return {
        provider: 'claude',
        status: 'not_logged_in',
        plan,
        windows: [],
        error: 'Session expired',
        source: 'oauth',
        fetchedAt,
      }
    }

    if (!res.ok || !res.data) {
      return {
        provider: 'claude',
        status: 'error',
        plan,
        windows: [],
        error: `HTTP ${res.status}`,
        source: 'oauth',
        fetchedAt,
      }
    }

    return parseClaudeUsagePayload(res.data, plan, fetchedAt)
  } catch (err) {
    if (previous && previous.status === 'ok' && previous.windows.length > 0) {
      return { ...previous, note: previous.note ? `${previous.note} (cached)` : 'cached' }
    }
    return {
      provider: 'claude',
      status: 'error',
      plan,
      windows: [],
      error: err instanceof Error ? err.message : 'Request failed',
      source: 'oauth',
      fetchedAt,
    }
  }
}

export function parseCodexUsagePayload(
  payload: Record<string, unknown>,
  fetchedAt: string
): SubscriptionQuotaProvider {
  const plan = formatPlanName(payload.plan_type)
  const windows: SubscriptionQuotaWindow[] = []
  const rateLimit =
    typeof payload.rate_limit === 'object' && payload.rate_limit !== null
      ? (payload.rate_limit as Record<string, unknown>)
      : null

  if (rateLimit) {
    for (const [key, fallbackLabel] of [
      ['primary_window', '5h'],
      ['secondary_window', '7d'],
    ] as const) {
      const win = rateLimit[key]
      if (typeof win !== 'object' || win === null || Array.isArray(win)) continue
      const rec = win as Record<string, unknown>
      if (typeof rec.used_percent !== 'number') continue
      const limitSec =
        typeof rec.limit_window_seconds === 'number' ? rec.limit_window_seconds : null
      const resetsAt =
        toIsoTimestamp(rec.reset_at) ??
        (typeof rec.reset_after_seconds === 'number'
          ? new Date(Date.parse(fetchedAt) + rec.reset_after_seconds * 1000).toISOString()
          : null)
      windows.push(
        makeWindow(
          key,
          formatWindowLabel(limitSec, false, fallbackLabel),
          rec.used_percent,
          resetsAt,
          limitSec ? Math.round(limitSec / 60) : null
        )
      )
    }
  }

  let note: string | null = null
  const credits = payload.credits
  if (typeof credits === 'object' && credits !== null && !Array.isArray(credits)) {
    const rec = credits as Record<string, unknown>
    if (rec.unlimited === true) {
      note = 'Unlimited'
    } else if (rec.has_credits === true && rec.balance != null) {
      note = `Credits: ${String(rec.balance)}`
    }
  }

  const limitReached = rateLimit?.limit_reached === true
  return {
    provider: 'codex',
    status: limitReached ? 'rate_limited' : windows.length > 0 ? 'ok' : 'unavailable',
    plan,
    windows,
    note,
    source: 'oauth',
    fetchedAt,
  }
}

function collectRecentJsonlFiles(rootDir: string, maxFiles = 3): string[] {
  if (!fs.existsSync(rootDir)) return []
  const entries: Array<{ filePath: string; mtimeMs: number }> = []
  const stack: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }]

  while (stack.length > 0) {
    const current = stack.pop()
    if (!current || current.depth > 4) continue
    let dirEntries: fs.Dirent[]
    try {
      dirEntries = fs.readdirSync(current.dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of dirEntries) {
      const fullPath = path.join(current.dir, entry.name)
      if (entry.isDirectory()) {
        stack.push({ dir: fullPath, depth: current.depth + 1 })
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        try {
          const stat = fs.statSync(fullPath)
          entries.push({ filePath: fullPath, mtimeMs: stat.mtimeMs })
        } catch {
          // ignore unreadable files
        }
      }
    }
  }

  entries.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return entries.slice(0, maxFiles).map((item) => item.filePath)
}

export function readCodexQuotaFromLogs(
  codexDir: string,
  fetchedAt: string
): SubscriptionQuotaProvider | null {
  const sessionsDir = path.join(codexDir, 'sessions')
  const recentFiles = collectRecentJsonlFiles(sessionsDir, 3)

  for (const filePath of recentFiles) {
    try {
      const stat = fs.statSync(filePath)
      const start = Math.max(0, stat.size - CODEX_LOG_TAIL_BYTES)
      const length = stat.size - start
      if (length <= 0) continue

      const fd = fs.openSync(filePath, 'r')
      const buf = Buffer.alloc(length)
      try {
        fs.readSync(fd, buf, 0, length, start)
      } finally {
        fs.closeSync(fd)
      }

      const lines = buf.toString('utf8').split(/\r?\n/)
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i]?.trim()
        if (!line || !line.includes('rate_limits')) continue
        let parsed: Record<string, unknown>
        try {
          parsed = JSON.parse(line) as Record<string, unknown>
        } catch {
          continue
        }
        const payload =
          typeof parsed.payload === 'object' && parsed.payload !== null
            ? (parsed.payload as Record<string, unknown>)
            : null
        const rateLimits =
          payload && typeof payload.rate_limits === 'object' && payload.rate_limits !== null
            ? (payload.rate_limits as Record<string, unknown>)
            : null
        if (!rateLimits) continue

        const windows: SubscriptionQuotaWindow[] = []
        for (const [key, fallbackLabel] of [
          ['primary', '5h'],
          ['secondary', '7d'],
        ] as const) {
          const win = rateLimits[key]
          if (typeof win !== 'object' || win === null || Array.isArray(win)) continue
          const rec = win as Record<string, unknown>
          if (typeof rec.used_percent !== 'number') continue
          const windowMinutes =
            typeof rec.window_minutes === 'number' ? rec.window_minutes : null
          windows.push(
            makeWindow(
              key,
              formatWindowLabel(windowMinutes, true, fallbackLabel),
              rec.used_percent,
              toIsoTimestamp(rec.resets_at),
              windowMinutes
            )
          )
        }

        if (windows.length > 0) {
          return {
            provider: 'codex',
            status: 'ok',
            plan: formatPlanName(rateLimits.plan_type),
            windows,
            note: 'From local session log',
            source: 'local-log',
            fetchedAt,
          }
        }
      }
    } catch {
      // try next file
    }
  }

  return null
}

async function fetchCodexQuota(
  codexDir: string,
  fetchImpl: FetchLike,
  fetchedAt: string
): Promise<SubscriptionQuotaProvider> {
  const authPath = path.join(codexDir, 'auth.json')
  const auth = readJsonFile(authPath)
  const tokens =
    auth && typeof auth.tokens === 'object' && auth.tokens !== null
      ? (auth.tokens as Record<string, unknown>)
      : null

  const accessToken =
    (typeof tokens?.access_token === 'string' && tokens.access_token.trim()) ||
    (typeof auth?.access_token === 'string' && auth.access_token.trim()) ||
    ''
  const accountId =
    (typeof tokens?.account_id === 'string' && tokens.account_id.trim()) ||
    (typeof auth?.account_id === 'string' && auth.account_id.trim()) ||
    ''

  if (accessToken) {
    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        'User-Agent': 'agentboard',
      }
      if (accountId) {
        headers['ChatGPT-Account-Id'] = accountId
      }

      const res = await fetchJsonWithTimeout(
        fetchImpl,
        'https://chatgpt.com/backend-api/wham/usage',
        { method: 'GET', headers }
      )

      if (res.ok && res.data) {
        return parseCodexUsagePayload(res.data, fetchedAt)
      }
    } catch {
      // fall through to local session log fallback
    }
  }

  const fromLogs = readCodexQuotaFromLogs(codexDir, fetchedAt)
  if (fromLogs) return fromLogs

  if (typeof auth?.OPENAI_API_KEY === 'string' && auth.OPENAI_API_KEY.trim()) {
    return {
      provider: 'codex',
      status: 'unavailable',
      plan: 'API Key',
      windows: [],
      error: 'API key mode',
      source: 'none',
      fetchedAt,
    }
  }

  return {
    provider: 'codex',
    status: 'not_logged_in',
    windows: [],
    source: 'none',
    fetchedAt,
  }
}

function classifyAgyModelGroup(modelKey: string, displayName: string): string {
  const combined = `${modelKey} ${displayName}`.toLowerCase()
  if (combined.includes('claude') || combined.includes('sonnet') || combined.includes('opus')) {
    return 'Claude'
  }
  if (combined.includes('gpt') || combined.includes('o1') || combined.includes('o3')) {
    return 'GPT'
  }
  if (combined.includes('flash') || combined.includes('lite')) {
    return 'Gemini Flash'
  }
  if (combined.includes('gemini') || combined.includes('pro') || combined.includes('neon')) {
    return 'Gemini Pro'
  }
  return displayName || modelKey
}

export function parseAgyModelsPayload(
  payload: Record<string, unknown>,
  fetchedAt: string,
  planOverride?: string | null
): SubscriptionQuotaProvider {
  const modelsObj =
    typeof payload.models === 'object' && payload.models !== null && !Array.isArray(payload.models)
      ? (payload.models as Record<string, unknown>)
      : null

  const groupMap = new Map<
    string,
    { id: string; label: string; remainingFraction: number; resetsAt: string | null }
  >()

  if (modelsObj) {
    for (const [modelKey, rawModel] of Object.entries(modelsObj)) {
      if (typeof rawModel !== 'object' || rawModel === null || Array.isArray(rawModel)) continue
      const model = rawModel as Record<string, unknown>
      const quotaInfo =
        typeof model.quotaInfo === 'object' && model.quotaInfo !== null
          ? (model.quotaInfo as Record<string, unknown>)
          : null
      if (!quotaInfo || typeof quotaInfo.remainingFraction !== 'number') continue

      const displayName =
        typeof model.displayName === 'string' ? model.displayName.trim() : modelKey
      const label = classifyAgyModelGroup(modelKey, displayName)
      const resetsAt = toIsoTimestamp(quotaInfo.resetTime)
      const remainingFraction = Math.max(0, Math.min(1, quotaInfo.remainingFraction))

      const existing = groupMap.get(label)
      // Keep the tightest (lowest remaining) bucket for each model family
      if (!existing || remainingFraction < existing.remainingFraction) {
        groupMap.set(label, {
          id: label.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
          label,
          remainingFraction,
          resetsAt,
        })
      }
    }
  }

  const windows: SubscriptionQuotaWindow[] = Array.from(groupMap.values())
    .slice(0, 3)
    .map((group) => {
      const remaining = clampPercent(group.remainingFraction * 100)
      const used = clampPercent(100 - remaining)
      return {
        id: group.id,
        label: group.label,
        usedPercent: used,
        remainingPercent: remaining,
        resetsAt: group.resetsAt,
      }
    })

  return {
    provider: 'agy',
    status: windows.length > 0 ? 'ok' : 'unavailable',
    plan: planOverride ?? formatPlanName(payload.planName ?? payload.tier),
    windows,
    source: 'oauth',
    fetchedAt,
  }
}

function findAgyOAuthCredentials(
  agyDir: string,
  homeDir: string
): { accessToken: string; projectId?: string } | null {
  const candidates = [
    path.join(agyDir, 'antigravity-oauth-token-unified'),
    path.join(agyDir, 'antigravity-oauth-token'),
    path.join(agyDir, 'oauth_creds.json'),
    path.join(agyDir, 'credentials.json'),
    path.join(agyDir, 'acp_token.json'),
    path.join(agyDir, 'auth.json'),
    path.join(homeDir, '.gemini', 'oauth_creds.json'),
  ]

  for (const filePath of candidates) {
    const data = readJsonFile(filePath)
    if (!data) continue
    const nestedToken =
      typeof data.token === 'object' && data.token !== null && !Array.isArray(data.token)
        ? (data.token as Record<string, unknown>)
        : null
    const token =
      (typeof nestedToken?.access_token === 'string' && nestedToken.access_token.trim()) ||
      (typeof nestedToken?.accessToken === 'string' && nestedToken.accessToken.trim()) ||
      (typeof data.access_token === 'string' && data.access_token.trim()) ||
      (typeof data.accessToken === 'string' && data.accessToken.trim()) ||
      ''
    if (token) {
      const projectId =
        (typeof data.project_id === 'string' && data.project_id.trim()) ||
        (typeof data.projectId === 'string' && data.projectId.trim()) ||
        undefined
      return { accessToken: token, projectId }
    }
  }
  return null
}

async function fetchAgyQuota(
  agyDir: string,
  homeDir: string,
  fetchImpl: FetchLike,
  fetchedAt: string
): Promise<SubscriptionQuotaProvider> {
  const creds = findAgyOAuthCredentials(agyDir, homeDir)
  if (creds) {
    const headers = {
      Authorization: `Bearer ${creds.accessToken}`,
      'Content-Type': 'application/json',
      'User-Agent': 'antigravity',
    }
    let projectId = creds.projectId
    let planName: string | null = null

    try {
      const codeAssist = await fetchJsonWithTimeout(
        fetchImpl,
        'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist',
        {
          method: 'POST',
          headers,
          body: '{}',
        }
      )
      if (codeAssist.ok && codeAssist.data) {
        const paidTier =
          typeof codeAssist.data.paidTier === 'object' && codeAssist.data.paidTier !== null
            ? (codeAssist.data.paidTier as Record<string, unknown>)
            : null
        const currentTier =
          typeof codeAssist.data.currentTier === 'object' && codeAssist.data.currentTier !== null
            ? (codeAssist.data.currentTier as Record<string, unknown>)
            : null
        const rawPlan =
          (typeof paidTier?.name === 'string' && paidTier.name.trim()) ||
          (typeof currentTier?.name === 'string' && currentTier.name.trim()) ||
          null
        if (rawPlan) {
          planName = rawPlan.replace(/^Google AI\s+/i, '')
        }
        if (!projectId && typeof codeAssist.data.cloudaicompanionProject === 'string') {
          const trimmed = codeAssist.data.cloudaicompanionProject.trim()
          if (trimmed) projectId = trimmed
        }
      }
    } catch {
      // loadCodeAssist is best-effort; continue to fetchAvailableModels
    }

    try {
      const res = await fetchJsonWithTimeout(
        fetchImpl,
        'https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels',
        {
          method: 'POST',
          headers,
          body: JSON.stringify(projectId ? { project: projectId } : {}),
        }
      )

      if (res.ok && res.data) {
        const parsed = parseAgyModelsPayload(res.data, fetchedAt, planName)
        if (parsed.windows.length > 0) return parsed
      }
      if (res.status === 401 || res.status === 403) {
        return {
          provider: 'agy',
          status: 'not_logged_in',
          plan: planName,
          windows: [],
          error: 'Session expired',
          source: 'oauth',
          fetchedAt,
        }
      }
    } catch {
      // fall through to local status check
    }
  }

  const agyInstalled = fs.existsSync(agyDir)
  return {
    provider: 'agy',
    status: agyInstalled ? 'unavailable' : 'not_logged_in',
    windows: [],
    note: agyInstalled ? 'Run /usage in agy' : null,
    source: 'none',
    fetchedAt,
  }
}

export async function getSubscriptionQuotas(
  options: QuotaFetchOptions = {}
): Promise<SubscriptionQuotasResponse> {
  const nowFn = options.now ?? (() => Date.now())
  const nowMs = nowFn()
  const fetchedAt = new Date(nowMs).toISOString()
  const systemUser = options.systemUser || os.userInfo().username || 'local'
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS

  const cached = quotaCache.get(systemUser)
  if (!options.forceRefresh && cached && cached.expiresAt > nowMs) {
    return cached.response
  }

  const homeDir = options.homeDir || process.env.HOME || os.homedir()
  const claudeDir =
    options.claudeConfigDir ||
    process.env.CLAUDE_CONFIG_DIR?.trim() ||
    path.join(homeDir, '.claude')
  const codexDir =
    options.codexHomeDir ||
    process.env.CODEX_HOME?.trim() ||
    path.join(homeDir, '.codex')
  const agyDir =
    options.agyHomeDir ||
    process.env.AGY_HOME?.trim() ||
    path.join(homeDir, '.gemini', 'antigravity-cli')

  const fetchImpl = options.fetchImpl ?? fetch

  const [claudeRaw, codexRaw, agyRaw] = await Promise.all([
    fetchClaudeQuota(claudeDir, fetchImpl, fetchedAt, cached?.response.providers.claude),
    fetchCodexQuota(codexDir, fetchImpl, fetchedAt),
    fetchAgyQuota(agyDir, homeDir, fetchImpl, fetchedAt),
  ])

  const claudeId = resolveClaudeAccountIdentity(homeDir, claudeDir)
  const codexId = resolveCodexAccountIdentity(codexDir)
  const agyId = resolveAgyAccountIdentity(agyDir, homeDir)

  const claude: SubscriptionQuotaProvider = {
    ...claudeRaw,
    accountKey: claudeId.accountKey,
    accountLabel: claudeId.accountLabel,
    plan: claudeRaw.plan ?? claudeId.plan,
  }
  const codex: SubscriptionQuotaProvider = {
    ...codexRaw,
    accountKey: codexId.accountKey,
    accountLabel: codexId.accountLabel,
    plan: codexRaw.plan ?? codexId.plan,
  }
  const agy: SubscriptionQuotaProvider = {
    ...agyRaw,
    accountKey: agyId.accountKey,
    accountLabel: agyId.accountLabel,
    plan: agyRaw.plan ?? agyId.plan,
  }

  const response: SubscriptionQuotasResponse = {
    systemUser,
    fetchedAt,
    providers: { claude, codex, agy } as Record<QuotaProviderId, SubscriptionQuotaProvider>,
  }

  quotaCache.set(systemUser, {
    expiresAt: nowMs + cacheTtlMs,
    response,
  })

  return response
}
