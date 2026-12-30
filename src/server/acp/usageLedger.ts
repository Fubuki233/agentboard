/**
 * usageLedger.ts - Persistent SQLite ledger for ACP turn token/cost usage,
 * subscription quota snapshots, and seat-level quota-% attribution.
 *
 * All three ledger tables are intentionally decoupled from `acp_chats`
 * (no ON DELETE CASCADE) so deleting a chat never wipes accounting history.
 */
import crypto from 'node:crypto'
import type { Database as SQLiteDatabase } from 'bun:sqlite'
import type {
  AccountUsageGroup,
  AccountWindowSeatShare,
  AccountWindowUsage,
  AcpQuotaSampleRecord,
  AcpSeatQuotaAttributionRecord,
  AcpUsageEventRecord,
  ChatSessionUsage,
  SeatAccountUsageRow,
  SeatQuotaAttributionMethod,
  SeatUsageSummaryResponse,
  UsageRangePreset,
} from '../../shared/acp'
import type { SubscriptionQuotaWindow } from '../../shared/types'

export const DEFAULT_SLOT_ID = 'default'
export const EXTERNAL_SLOT_ID = '__external__'

const VALID_RANGES: ReadonlySet<string> = new Set(['cycle', 'today', '7d', '30d', 'all'])

export function isUsageRangePreset(value: string | undefined | null): value is UsageRangePreset {
  return typeof value === 'string' && VALID_RANGES.has(value)
}

export function normalizeSlotId(slot: string | null | undefined): string {
  const trimmed = typeof slot === 'string' ? slot.trim() : ''
  return trimmed || DEFAULT_SLOT_ID
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 100) / 100
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, round2(value)))
}

/**
 * Computes the attribution weight for a single turn:
 * - Prefers reported USD cost when > 0 (captures model tier & cache discounts accurately).
 * - Otherwise weights tokens as output*5 + input + cachedWrite*1.25 + cachedRead*0.1.
 * - Falls back to 1 so turns from agents that omit token counts still get attributed.
 */
export function computeTurnQuotaWeight(
  tokens: {
    inputTokens: number
    outputTokens: number
    cachedReadTokens: number
    cachedWriteTokens: number
  },
  costAmount?: number | null
): number {
  if (typeof costAmount === 'number' && Number.isFinite(costAmount) && costAmount > 0) {
    return costAmount
  }
  const weighted =
    Math.max(0, tokens.outputTokens) * 5 +
    Math.max(0, tokens.inputTokens) +
    Math.max(0, tokens.cachedWriteTokens) * 1.25 +
    Math.max(0, tokens.cachedReadTokens) * 0.1
  return weighted > 0 ? weighted : 1
}

export interface QuotaSamplePoint {
  usedPercent: number
  resetsAt: string | null
  sampledAt: string
}

export interface QuotaAttributionAllocation {
  slot: string
  deltaPercent: number
  method: SeatQuotaAttributionMethod
  weightShare: number
}

/**
 * Computes seat-level quota-% attribution between two consecutive samples of
 * the same `(accountKey, windowId)` pair.
 */
export function attributeQuotaDelta(
  prevSample: QuotaSamplePoint | null,
  nextSample: QuotaSamplePoint,
  intervalEvents: Array<{ slot: string | null | undefined; quotaWeight: number }>
): QuotaAttributionAllocation[] {
  // First sample establishes a baseline without inventing a retroactive spike.
  if (!prevSample) return []

  const prevUsed = clampPercent(prevSample.usedPercent)
  const nextUsed = clampPercent(nextSample.usedPercent)
  const resetDetected =
    Boolean(prevSample.resetsAt && nextSample.resetsAt && prevSample.resetsAt !== nextSample.resetsAt)

  let deltaPercent: number
  if (resetDetected) {
    deltaPercent = round2(Math.max(0, nextUsed))
  } else if (nextUsed > prevUsed) {
    deltaPercent = round2(nextUsed - prevUsed)
  } else {
    return []
  }

  if (deltaPercent <= 0) return []

  const weightBySlot = new Map<string, number>()
  for (const event of intervalEvents) {
    const slot = normalizeSlotId(event.slot)
    if (slot === EXTERNAL_SLOT_ID) continue
    const w =
      typeof event.quotaWeight === 'number' && Number.isFinite(event.quotaWeight) && event.quotaWeight > 0
        ? event.quotaWeight
        : 1
    weightBySlot.set(slot, (weightBySlot.get(slot) ?? 0) + w)
  }

  if (weightBySlot.size === 0) {
    return [
      {
        slot: EXTERNAL_SLOT_ID,
        deltaPercent,
        method: 'external',
        weightShare: 1,
      },
    ]
  }

  if (weightBySlot.size === 1) {
    const [onlySlot] = weightBySlot.keys()
    return [
      {
        slot: onlySlot!,
        deltaPercent,
        method: 'direct',
        weightShare: 1,
      },
    ]
  }

  let totalWeight = 0
  for (const w of weightBySlot.values()) totalWeight += w

  const entries = Array.from(weightBySlot.entries()).map(([slot, weight]) => {
    const share = totalWeight > 0 ? weight / totalWeight : 1 / weightBySlot.size
    return {
      slot,
      weight,
      share,
      deltaPercent: round2(deltaPercent * share),
    }
  })

  // Conserve total deltaPercent exactly by absorbing any 0.01 rounding residual
  // into the highest-weight seat.
  const roundedSum = round2(entries.reduce((acc, item) => acc + item.deltaPercent, 0))
  const residual = round2(deltaPercent - roundedSum)
  if (residual !== 0 && entries.length > 0) {
    let maxIdx = 0
    for (let i = 1; i < entries.length; i += 1) {
      if (entries[i]!.weight > entries[maxIdx]!.weight) maxIdx = i
    }
    entries[maxIdx]!.deltaPercent = round2(Math.max(0, entries[maxIdx]!.deltaPercent + residual))
  }

  return entries
    .filter((item) => item.deltaPercent > 0)
    .map((item) => ({
      slot: item.slot,
      deltaPercent: item.deltaPercent,
      method: 'proportional',
      weightShare: Math.round(item.share * 10_000) / 10_000,
    }))
}

export interface RecordUsageEventInput {
  systemUser: string
  slot?: string | null
  chatId: string
  messageId?: string | null
  agentId: string
  accountKey: string
  accountLabel: string
  model?: string | null
  inputTokens?: number
  outputTokens?: number
  cachedReadTokens?: number
  cachedWriteTokens?: number
  totalTokens?: number
  costAmount?: number | null
  costCurrency?: string | null
  createdAt?: string
}

export interface RecordQuotaSnapshotInput {
  systemUser: string
  provider: string
  accountKey: string
  accountLabel: string
  plan?: string | null
  windows: SubscriptionQuotaWindow[]
  sampledAt?: string
}

interface UsageEventRow {
  id: string
  system_user: string
  slot: string
  chat_id: string
  message_id: string | null
  agent_id: string
  account_key: string
  account_label: string
  model: string | null
  input_tokens: number
  output_tokens: number
  cached_read_tokens: number
  cached_write_tokens: number
  total_tokens: number
  cost_amount: number | null
  cost_currency: string | null
  quota_weight: number
  created_at: string
}

interface QuotaSampleRow {
  id: string
  system_user: string
  provider: string
  account_key: string
  account_label: string
  plan: string | null
  window_id: string
  window_label: string
  used_percent: number
  resets_at: string | null
  sampled_at: string
}

interface AttributionRow {
  id: string
  system_user: string
  slot: string
  account_key: string
  account_label: string
  provider: string
  window_id: string
  window_label: string
  resets_at: string | null
  delta_percent: number
  method: SeatQuotaAttributionMethod
  weight_share: number
  sample_id: string
  period_start: string
  period_end: string
  created_at: string
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS acp_usage_events (
  id TEXT PRIMARY KEY,
  system_user TEXT NOT NULL,
  slot TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  message_id TEXT,
  agent_id TEXT NOT NULL,
  account_key TEXT NOT NULL,
  account_label TEXT NOT NULL,
  model TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cached_read_tokens INTEGER NOT NULL DEFAULT 0,
  cached_write_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  cost_amount REAL,
  cost_currency TEXT,
  quota_weight REAL NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_acp_usage_events_user_account_time
  ON acp_usage_events (system_user, account_key, created_at);

CREATE INDEX IF NOT EXISTS idx_acp_usage_events_chat
  ON acp_usage_events (chat_id, created_at);

CREATE TABLE IF NOT EXISTS acp_quota_samples (
  id TEXT PRIMARY KEY,
  system_user TEXT NOT NULL,
  provider TEXT NOT NULL,
  account_key TEXT NOT NULL,
  account_label TEXT NOT NULL,
  plan TEXT,
  window_id TEXT NOT NULL,
  window_label TEXT NOT NULL,
  used_percent REAL NOT NULL,
  resets_at TEXT,
  sampled_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_acp_quota_samples_lookup
  ON acp_quota_samples (system_user, account_key, window_id, sampled_at);

CREATE TABLE IF NOT EXISTS acp_seat_quota_attributions (
  id TEXT PRIMARY KEY,
  system_user TEXT NOT NULL,
  slot TEXT NOT NULL,
  account_key TEXT NOT NULL,
  account_label TEXT NOT NULL,
  provider TEXT NOT NULL,
  window_id TEXT NOT NULL,
  window_label TEXT NOT NULL,
  resets_at TEXT,
  delta_percent REAL NOT NULL,
  method TEXT NOT NULL,
  weight_share REAL NOT NULL DEFAULT 1,
  sample_id TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_acp_seat_quota_attr_lookup
  ON acp_seat_quota_attributions (system_user, account_key, window_id, created_at);
`

function rangeStartIso(range: UsageRangePreset, now: Date): string | null {
  if (range === 'all' || range === 'cycle') return null
  if (range === 'today') {
    const start = new Date(now)
    start.setHours(0, 0, 0, 0)
    return start.toISOString()
  }
  const days = range === '7d' ? 7 : 30
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString()
}

export class UsageLedgerStore {
  constructor(private readonly db: SQLiteDatabase) {
    this.db.exec(SCHEMA_SQL)
  }

  recordUsageEvent(input: RecordUsageEventInput): AcpUsageEventRecord {
    const id = crypto.randomUUID()
    const slot = normalizeSlotId(input.slot)
    const inputTokens = Math.max(0, Math.round(input.inputTokens ?? 0))
    const outputTokens = Math.max(0, Math.round(input.outputTokens ?? 0))
    const cachedReadTokens = Math.max(0, Math.round(input.cachedReadTokens ?? 0))
    const cachedWriteTokens = Math.max(0, Math.round(input.cachedWriteTokens ?? 0))
    const totalTokens = Math.max(
      0,
      Math.round(
        input.totalTokens ?? inputTokens + outputTokens + cachedReadTokens + cachedWriteTokens
      )
    )
    const costAmount =
      typeof input.costAmount === 'number' && Number.isFinite(input.costAmount) && input.costAmount > 0
        ? input.costAmount
        : null
    const costCurrency = costAmount !== null ? input.costCurrency ?? 'USD' : null
    const quotaWeight = computeTurnQuotaWeight(
      { inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens },
      costAmount
    )
    const createdAt = input.createdAt ?? new Date().toISOString()

    this.db
      .prepare(
        `INSERT INTO acp_usage_events (
          id, system_user, slot, chat_id, message_id, agent_id, account_key, account_label,
          model, input_tokens, output_tokens, cached_read_tokens, cached_write_tokens,
          total_tokens, cost_amount, cost_currency, quota_weight, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.systemUser,
        slot,
        input.chatId,
        input.messageId ?? null,
        input.agentId,
        input.accountKey,
        input.accountLabel,
        input.model ?? null,
        inputTokens,
        outputTokens,
        cachedReadTokens,
        cachedWriteTokens,
        totalTokens,
        costAmount,
        costCurrency,
        quotaWeight,
        createdAt
      )

    return {
      id,
      systemUser: input.systemUser,
      slot,
      chatId: input.chatId,
      messageId: input.messageId ?? null,
      agentId: input.agentId,
      accountKey: input.accountKey,
      accountLabel: input.accountLabel,
      model: input.model ?? null,
      inputTokens,
      outputTokens,
      cachedReadTokens,
      cachedWriteTokens,
      totalTokens,
      costAmount,
      costCurrency,
      quotaWeight,
      createdAt,
    }
  }

  recordQuotaSnapshotAndAttribute(input: RecordQuotaSnapshotInput): {
    samples: AcpQuotaSampleRecord[]
    attributions: AcpSeatQuotaAttributionRecord[]
  } {
    const sampledAt = input.sampledAt ?? new Date().toISOString()
    const samples: AcpQuotaSampleRecord[] = []
    const attributions: AcpSeatQuotaAttributionRecord[] = []
    const seatNames = this.loadSeatDisplayNames(input.systemUser)

    const runTx = this.db.transaction(() => {
      for (const win of input.windows) {
        if (typeof win.usedPercent !== 'number' || !Number.isFinite(win.usedPercent)) continue
        const usedPercent = clampPercent(win.usedPercent)
        const resetsAt = win.resetsAt ?? null

        const prev = this.db
          .prepare<QuotaSampleRow, [string, string, string]>(
            `SELECT * FROM acp_quota_samples
             WHERE system_user = ? AND account_key = ? AND window_id = ?
             ORDER BY sampled_at DESC, rowid DESC
             LIMIT 1`
          )
          .get(input.systemUser, input.accountKey, win.id)

        const sampleId = crypto.randomUUID()
        this.db
          .prepare(
            `INSERT INTO acp_quota_samples (
              id, system_user, provider, account_key, account_label, plan,
              window_id, window_label, used_percent, resets_at, sampled_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            sampleId,
            input.systemUser,
            input.provider,
            input.accountKey,
            input.accountLabel,
            input.plan ?? null,
            win.id,
            win.label,
            usedPercent,
            resetsAt,
            sampledAt
          )

        samples.push({
          id: sampleId,
          systemUser: input.systemUser,
          provider: input.provider,
          accountKey: input.accountKey,
          accountLabel: input.accountLabel,
          windowId: win.id,
          windowLabel: win.label,
          usedPercent,
          resetsAt,
          sampledAt,
        })

        if (!prev) continue

        const intervalEvents = this.db
          .prepare<{ slot: string; quota_weight: number }, [string, string, string, string]>(
            `SELECT slot, quota_weight
             FROM acp_usage_events
             WHERE system_user = ? AND account_key = ? AND created_at > ? AND created_at <= ?`
          )
          .all(input.systemUser, input.accountKey, prev.sampled_at, sampledAt)

        const allocations = attributeQuotaDelta(
          {
            usedPercent: prev.used_percent,
            resetsAt: prev.resets_at,
            sampledAt: prev.sampled_at,
          },
          { usedPercent, resetsAt, sampledAt },
          intervalEvents.map((e) => ({ slot: e.slot, quotaWeight: e.quota_weight }))
        )

        for (const alloc of allocations) {
          const attrId = crypto.randomUUID()
          this.db
            .prepare(
              `INSERT INTO acp_seat_quota_attributions (
                id, system_user, slot, account_key, account_label, provider,
                window_id, window_label, resets_at, delta_percent, method,
                weight_share, sample_id, period_start, period_end, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              attrId,
              input.systemUser,
              alloc.slot,
              input.accountKey,
              input.accountLabel,
              input.provider,
              win.id,
              win.label,
              resetsAt,
              alloc.deltaPercent,
              alloc.method,
              alloc.weightShare,
              sampleId,
              prev.sampled_at,
              sampledAt,
              sampledAt
            )

          attributions.push({
            id: attrId,
            systemUser: input.systemUser,
            slot: alloc.slot,
            slotLabel: this.resolveSeatLabel(alloc.slot, seatNames),
            accountKey: input.accountKey,
            accountLabel: input.accountLabel,
            provider: input.provider,
            windowId: win.id,
            windowLabel: win.label,
            resetsAt,
            deltaPercent: alloc.deltaPercent,
            method: alloc.method,
            weightShare: alloc.weightShare,
            sampleId,
            periodStart: prev.sampled_at,
            periodEnd: sampledAt,
            createdAt: sampledAt,
          })
        }
      }
    })

    runTx()
    return { samples, attributions }
  }

  getChatPersistedUsage(chatId: string): ChatSessionUsage | null {
    const row = this.db
      .prepare<
        {
          turns: number
          input_tokens: number | null
          output_tokens: number | null
          cached_read_tokens: number | null
          cached_write_tokens: number | null
          total_tokens: number | null
          cost_amount: number | null
          cost_currency: string | null
          updated_at: string | null
        },
        [string]
      >(
        `SELECT
          COUNT(*) AS turns,
          SUM(input_tokens) AS input_tokens,
          SUM(output_tokens) AS output_tokens,
          SUM(cached_read_tokens) AS cached_read_tokens,
          SUM(cached_write_tokens) AS cached_write_tokens,
          SUM(total_tokens) AS total_tokens,
          SUM(cost_amount) AS cost_amount,
          MAX(cost_currency) AS cost_currency,
          MAX(created_at) AS updated_at
        FROM acp_usage_events
        WHERE chat_id = ?`
      )
      .get(chatId)

    if (!row || row.turns === 0) return null
    return {
      costAmount: row.cost_amount ?? null,
      costCurrency: row.cost_amount !== null ? row.cost_currency ?? 'USD' : null,
      contextUsed: null,
      contextSize: null,
      tokens: {
        inputTokens: row.input_tokens ?? 0,
        outputTokens: row.output_tokens ?? 0,
        cachedReadTokens: row.cached_read_tokens ?? 0,
        cachedWriteTokens: row.cached_write_tokens ?? 0,
        totalTokens: row.total_tokens ?? 0,
      },
      turns: row.turns,
      updatedAt: row.updated_at ?? new Date().toISOString(),
    }
  }

  getSeatUsageSummary(
    systemUser: string,
    options: { range?: UsageRangePreset; now?: Date } = {}
  ): SeatUsageSummaryResponse {
    const range: UsageRangePreset = options.range ?? 'cycle'
    const now = options.now ?? new Date()
    const sinceIso = rangeStartIso(range, now)
    const seatNames = this.loadSeatDisplayNames(systemUser)

    // 1. Latest sample per (account_key, window_id)
    const allSamples = this.db
      .prepare<QuotaSampleRow, [string]>(
        `SELECT * FROM acp_quota_samples
         WHERE system_user = ?
         ORDER BY sampled_at DESC, rowid DESC`
      )
      .all(systemUser)

    const latestSampleByAccountWindow = new Map<string, QuotaSampleRow>()
    const accountMeta = new Map<
      string,
      { provider: string; accountLabel: string; plan: string | null; lastSampledAt: string | null }
    >()
    const accountWindows = new Map<string, QuotaSampleRow[]>()

    for (const sample of allSamples) {
      const awKey = `${sample.account_key}\u0000${sample.window_id}`
      if (!latestSampleByAccountWindow.has(awKey)) {
        latestSampleByAccountWindow.set(awKey, sample)
        const list = accountWindows.get(sample.account_key) ?? []
        list.push(sample)
        accountWindows.set(sample.account_key, list)
      }
      if (!accountMeta.has(sample.account_key)) {
        accountMeta.set(sample.account_key, {
          provider: sample.provider,
          accountLabel: sample.account_label,
          plan: sample.plan,
          lastSampledAt: sample.sampled_at,
        })
      }
    }

    // 2. Load usage events in range (for 'cycle', we filter per account below)
    const eventRows = sinceIso
      ? this.db
          .prepare<UsageEventRow, [string, string]>(
            `SELECT * FROM acp_usage_events
             WHERE system_user = ? AND created_at >= ?
             ORDER BY created_at DESC`
          )
          .all(systemUser, sinceIso)
      : this.db
          .prepare<UsageEventRow, [string]>(
            `SELECT * FROM acp_usage_events
             WHERE system_user = ?
             ORDER BY created_at DESC`
          )
          .all(systemUser)

    for (const ev of eventRows) {
      if (!accountMeta.has(ev.account_key)) {
        accountMeta.set(ev.account_key, {
          provider: ev.agent_id,
          accountLabel: ev.account_label,
          plan: ev.agent_id === 'dsh' ? '按量计费' : null,
          lastSampledAt: null,
        })
      }
    }

    // 3. Load attributions in range (for 'cycle', we filter by each window's current resets_at below)
    const attrRows = sinceIso
      ? this.db
          .prepare<AttributionRow, [string, string]>(
            `SELECT * FROM acp_seat_quota_attributions
             WHERE system_user = ? AND created_at >= ?
             ORDER BY created_at DESC, rowid DESC`
          )
          .all(systemUser, sinceIso)
      : this.db
          .prepare<AttributionRow, [string]>(
            `SELECT * FROM acp_seat_quota_attributions
             WHERE system_user = ?
             ORDER BY created_at DESC, rowid DESC`
          )
          .all(systemUser)

    for (const attr of attrRows) {
      if (!accountMeta.has(attr.account_key)) {
        accountMeta.set(attr.account_key, {
          provider: attr.provider,
          accountLabel: attr.account_label,
          plan: null,
          lastSampledAt: attr.period_end,
        })
      }
    }

    const cycleFallbackSince = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString()

    // 4. Build AccountUsageGroup per account
    const accounts: AccountUsageGroup[] = []

    for (const [accountKey, meta] of accountMeta.entries()) {
      const latestWindows = accountWindows.get(accountKey) ?? []
      const accountAttrsAll = attrRows.filter((a) => a.account_key === accountKey)
      const accountEventsAll = eventRows.filter((e) => e.account_key === accountKey)

      // Determine which attributions belong to the selected range for each window
      const filteredAttrs: AttributionRow[] = []
      const windowOrder = new Map<string, QuotaSampleRow>()
      for (const lw of latestWindows) {
        windowOrder.set(lw.window_id, lw)
      }

      if (range === 'cycle') {
        for (const attr of accountAttrsAll) {
          const latest = windowOrder.get(attr.window_id)
          if (latest?.resets_at) {
            if (attr.resets_at === latest.resets_at) {
              filteredAttrs.push(attr)
            }
          } else if (attr.created_at >= cycleFallbackSince) {
            filteredAttrs.push(attr)
          }
        }
      } else {
        filteredAttrs.push(...accountAttrsAll)
      }

      // For 'cycle', scope token events to the active cycle window (earliest attribution periodStart or 7d fallback)
      let filteredEvents: UsageEventRow[]
      if (range === 'cycle') {
        let earliestCycleStart: string | null = null
        for (const attr of filteredAttrs) {
          if (!earliestCycleStart || attr.period_start < earliestCycleStart) {
            earliestCycleStart = attr.period_start
          }
        }
        const cutoff = earliestCycleStart ?? cycleFallbackSince
        filteredEvents = accountEventsAll.filter((e) => e.created_at >= cutoff)
      } else {
        filteredEvents = accountEventsAll
      }

      // Aggregate per-seat token/cost stats
      const seatStats = new Map<
        string,
        {
          turns: number
          inputTokens: number
          outputTokens: number
          cachedReadTokens: number
          cachedWriteTokens: number
          totalTokens: number
          costAmount: number
          hasCost: boolean
          costCurrency: string | null
          quotaWeight: number
          windowPercents: Record<string, number>
          recentAttributions: AcpSeatQuotaAttributionRecord[]
        }
      >()

      const ensureSeat = (slot: string) => {
        let entry = seatStats.get(slot)
        if (!entry) {
          entry = {
            turns: 0,
            inputTokens: 0,
            outputTokens: 0,
            cachedReadTokens: 0,
            cachedWriteTokens: 0,
            totalTokens: 0,
            costAmount: 0,
            hasCost: false,
            costCurrency: null,
            quotaWeight: 0,
            windowPercents: {},
            recentAttributions: [],
          }
          seatStats.set(slot, entry)
        }
        return entry
      }

      let totalTokens = 0
      let totalCostAmount = 0
      let hasTotalCost = false
      let costCurrency: string | null = null
      let totalTurns = 0

      for (const ev of filteredEvents) {
        const seat = ensureSeat(ev.slot)
        seat.turns += 1
        seat.inputTokens += ev.input_tokens
        seat.outputTokens += ev.output_tokens
        seat.cachedReadTokens += ev.cached_read_tokens
        seat.cachedWriteTokens += ev.cached_write_tokens
        seat.totalTokens += ev.total_tokens
        seat.quotaWeight += ev.quota_weight
        totalTokens += ev.total_tokens
        totalTurns += 1
        if (ev.cost_amount !== null) {
          seat.costAmount += ev.cost_amount
          seat.hasCost = true
          seat.costCurrency = ev.cost_currency ?? seat.costCurrency ?? 'USD'
          totalCostAmount += ev.cost_amount
          hasTotalCost = true
          costCurrency = ev.cost_currency ?? costCurrency ?? 'USD'
        }
      }

      // Per-window attribution accumulation
      const windowSeatPercent = new Map<string, Map<string, number>>()
      for (const attr of filteredAttrs) {
        const seat = ensureSeat(attr.slot)
        seat.windowPercents[attr.window_id] = round2(
          (seat.windowPercents[attr.window_id] ?? 0) + attr.delta_percent
        )
        if (seat.recentAttributions.length < 20) {
          seat.recentAttributions.push({
            id: attr.id,
            systemUser: attr.system_user,
            slot: attr.slot,
            slotLabel: this.resolveSeatLabel(attr.slot, seatNames),
            accountKey: attr.account_key,
            accountLabel: attr.account_label,
            provider: attr.provider,
            windowId: attr.window_id,
            windowLabel: attr.window_label,
            resetsAt: attr.resets_at,
            deltaPercent: attr.delta_percent,
            method: attr.method,
            weightShare: attr.weight_share,
            sampleId: attr.sample_id,
            periodStart: attr.period_start,
            periodEnd: attr.period_end,
            createdAt: attr.created_at,
          })
        }

        let perSeat = windowSeatPercent.get(attr.window_id)
        if (!perSeat) {
          perSeat = new Map()
          windowSeatPercent.set(attr.window_id, perSeat)
        }
        perSeat.set(attr.slot, round2((perSeat.get(attr.slot) ?? 0) + attr.delta_percent))
      }

      // Build windows list (latest sampled windows + any historical window in attributions)
      const windowMetaMap = new Map<
        string,
        { windowLabel: string; currentUsedPercent: number; resetsAt: string | null }
      >()
      for (const lw of latestWindows) {
        windowMetaMap.set(lw.window_id, {
          windowLabel: lw.window_label,
          currentUsedPercent: clampPercent(lw.used_percent),
          resetsAt: lw.resets_at,
        })
      }
      for (const attr of filteredAttrs) {
        if (!windowMetaMap.has(attr.window_id)) {
          windowMetaMap.set(attr.window_id, {
            windowLabel: attr.window_label,
            currentUsedPercent: 0,
            resetsAt: attr.resets_at,
          })
        }
      }

      const windows: AccountWindowUsage[] = []
      for (const [windowId, wMeta] of windowMetaMap.entries()) {
        const perSeat = windowSeatPercent.get(windowId) ?? new Map<string, number>()
        let totalAttributed = 0
        let externalPercent = 0
        const segments: AccountWindowSeatShare[] = []

        for (const [slot, pct] of perSeat.entries()) {
          if (pct <= 0) continue
          const isExternal = slot === EXTERNAL_SLOT_ID
          totalAttributed = round2(totalAttributed + pct)
          if (isExternal) externalPercent = round2(externalPercent + pct)
          const st = seatStats.get(slot)
          segments.push({
            slot,
            slotLabel: this.resolveSeatLabel(slot, seatNames),
            isExternal,
            percent: pct,
            turns: st?.turns ?? 0,
            quotaWeight: st?.quotaWeight ?? 0,
          })
        }

        segments.sort((a, b) => {
          if (a.isExternal !== b.isExternal) return a.isExternal ? 1 : -1
          return b.percent - a.percent
        })

        const currentUsed = wMeta.currentUsedPercent
        windows.push({
          windowId,
          windowLabel: wMeta.windowLabel,
          currentUsedPercent: currentUsed,
          resetsAt: wMeta.resetsAt,
          totalAttributedPercent: totalAttributed,
          externalPercent,
          remainingPercent: clampPercent(100 - currentUsed),
          segments,
        })
      }

      const primaryWindowId = windows[0]?.windowId ?? null
      const seats: SeatAccountUsageRow[] = Array.from(seatStats.entries())
        .map(([slot, st]) => ({
          slot,
          slotLabel: this.resolveSeatLabel(slot, seatNames),
          isExternal: slot === EXTERNAL_SLOT_ID,
          turns: st.turns,
          inputTokens: st.inputTokens,
          outputTokens: st.outputTokens,
          cachedReadTokens: st.cachedReadTokens,
          cachedWriteTokens: st.cachedWriteTokens,
          totalTokens: st.totalTokens,
          costAmount: st.hasCost ? Math.round(st.costAmount * 10_000) / 10_000 : null,
          costCurrency: st.hasCost ? st.costCurrency ?? 'USD' : null,
          windowPercents: st.windowPercents,
          recentAttributions: st.recentAttributions,
        }))
        .sort((a, b) => {
          if (a.isExternal !== b.isExternal) return a.isExternal ? 1 : -1
          if (primaryWindowId) {
            const diff = (b.windowPercents[primaryWindowId] ?? 0) - (a.windowPercents[primaryWindowId] ?? 0)
            if (diff !== 0) return diff
          }
          if (b.totalTokens !== a.totalTokens) return b.totalTokens - a.totalTokens
          return b.turns - a.turns
        })

      // Skip accounts that have no data at all in the requested non-cycle range
      if (range !== 'cycle' && seats.length === 0 && windows.every((w) => w.totalAttributedPercent === 0)) {
        continue
      }

      accounts.push({
        provider: meta.provider,
        accountKey,
        accountLabel: meta.accountLabel,
        plan: meta.plan,
        lastSampledAt: meta.lastSampledAt,
        windows,
        seats,
        totalTokens,
        totalCostAmount: hasTotalCost ? Math.round(totalCostAmount * 10_000) / 10_000 : null,
        costCurrency: hasTotalCost ? costCurrency ?? 'USD' : null,
        totalTurns,
      })
    }

    accounts.sort((a, b) => {
      const aHasWin = a.windows.length > 0 ? 1 : 0
      const bHasWin = b.windows.length > 0 ? 1 : 0
      if (bHasWin !== aHasWin) return bHasWin - aHasWin
      if (b.totalTurns !== a.totalTurns) return b.totalTurns - a.totalTurns
      return b.totalTokens - a.totalTokens
    })

    return {
      systemUser,
      range,
      generatedAt: now.toISOString(),
      accounts,
    }
  }

  private loadSeatDisplayNames(systemUser: string): Map<string, string> {
    const names = new Map<string, string>()
    // 1. Optional workspace_slots fallback names (created by main server)
    try {
      const slotRows = this.db
        .prepare<{ slot_id: string; name: string }, [string]>(
          `SELECT slot_id, name FROM workspace_slots WHERE system_user = ?`
        )
        .all(systemUser)
      for (const row of slotRows) {
        if (row.name?.trim()) names.set(row.slot_id, row.name.trim())
      }
    } catch {
      // Table may not exist in isolated unit test databases
    }

    // 2. Authoritative workspace_slot_profiles display_name overrides
    try {
      const profileRows = this.db
        .prepare<{ slot_id: string; display_name: string }, [string]>(
          `SELECT slot_id, display_name FROM workspace_slot_profiles WHERE system_user = ?`
        )
        .all(systemUser)
      for (const row of profileRows) {
        if (row.display_name?.trim()) names.set(row.slot_id, row.display_name.trim())
      }
    } catch {
      // Table may not exist in isolated unit test databases
    }

    return names
  }

  private resolveSeatLabel(slot: string, seatNames: Map<string, string>): string {
    if (slot === EXTERNAL_SLOT_ID) return '外部使用'
    const custom = seatNames.get(slot)
    if (custom) return custom
    if (slot === DEFAULT_SLOT_ID) return '默认席位'
    return slot
  }
}
