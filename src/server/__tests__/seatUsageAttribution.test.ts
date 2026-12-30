import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Database as SQLiteDatabase } from 'bun:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Hono } from 'hono'
import {
  clearSubscriptionQuotaCache,
  getSubscriptionQuotas,
  resolveSubscriptionAccountIdentity,
} from '../subscriptionQuota'
import {
  attributeQuotaDelta,
  computeTurnQuotaWeight,
  DEFAULT_SLOT_ID,
  EXTERNAL_SLOT_ID,
  UsageLedgerStore,
} from '../acp/usageLedger'
import { AcpChatStore } from '../acp/store'
import { AcpChatService } from '../acp/service'
import { createAcpRoutes } from '../acp/routes'
import type { SeatUsageSummaryResponse } from '../../shared/acp'

const tempDirs: string[] = []

function makeTempDir(prefix = 'agentboard-seat-attr-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.sig`
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

afterEach(() => {
  clearSubscriptionQuotaCache()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('AC-1: subscription account identity & agy unified token', () => {
  test('AC-1a: resolves account identity for claude, codex, agy, and dsh without exposing secrets', () => {
    const homeDir = makeTempDir()
    const claudeDir = path.join(homeDir, '.claude')
    const codexDir = path.join(homeDir, '.codex')
    const agyDir = path.join(homeDir, '.gemini', 'antigravity-cli')
    const dshDir = path.join(homeDir, '.dsh')
    fs.mkdirSync(claudeDir, { recursive: true })
    fs.mkdirSync(codexDir, { recursive: true })
    fs.mkdirSync(agyDir, { recursive: true })
    fs.mkdirSync(dshDir, { recursive: true })

    // Claude: .claude.json + .credentials.json
    fs.writeFileSync(
      path.join(homeDir, '.claude.json'),
      JSON.stringify({
        oauthAccount: {
          emailAddress: 'alice@example.com',
          accountUuid: 'uuid-1234',
        },
      })
    )
    fs.writeFileSync(
      path.join(claudeDir, '.credentials.json'),
      JSON.stringify({
        claudeAiOauth: {
          accessToken: 'sk-ant-secret',
          subscriptionType: 'max_5x',
        },
      })
    )

    const claudeId = resolveSubscriptionAccountIdentity('claude', {
      homeDir,
      claudeConfigDir: claudeDir,
    })
    expect(claudeId).toEqual({
      provider: 'claude',
      accountKey: 'claude:alice@example.com',
      accountLabel: 'alice@example.com',
      plan: 'Max 5x',
    })

    // Codex: JWT email, then account_id, then API key without leaking the key
    const codexJwt = makeJwt({ email: 'codex-user@example.com' })
    fs.writeFileSync(
      path.join(codexDir, 'auth.json'),
      JSON.stringify({
        tokens: { id_token: codexJwt, account_id: 'acct-9999' },
        OPENAI_API_KEY: 'sk-openai-never-expose',
      })
    )
    expect(resolveSubscriptionAccountIdentity('codex', { homeDir, codexHomeDir: codexDir })).toEqual({
      provider: 'codex',
      accountKey: 'codex:codex-user@example.com',
      accountLabel: 'codex-user@example.com',
      plan: null,
    })

    fs.writeFileSync(
      path.join(codexDir, 'auth.json'),
      JSON.stringify({ tokens: { account_id: 'acct-abcdef1234' } })
    )
    expect(resolveSubscriptionAccountIdentity('codex', { homeDir, codexHomeDir: codexDir })).toEqual({
      provider: 'codex',
      accountKey: 'codex:acct-abcdef1234',
      accountLabel: 'Codex (acct-abc)',
      plan: null,
    })

    fs.writeFileSync(
      path.join(codexDir, 'auth.json'),
      JSON.stringify({ OPENAI_API_KEY: 'sk-openai-secret-key-xyz' })
    )
    const codexApiKeyId = resolveSubscriptionAccountIdentity('codex', {
      homeDir,
      codexHomeDir: codexDir,
    })
    expect(codexApiKeyId).toEqual({
      provider: 'codex',
      accountKey: 'codex:api-key',
      accountLabel: 'Codex API Key',
      plan: 'API Key',
    })
    expect(JSON.stringify(codexApiKeyId)).not.toContain('sk-openai-secret-key-xyz')

    // Agy: antigravity-oauth-token-unified
    fs.writeFileSync(
      path.join(agyDir, 'antigravity-oauth-token-unified'),
      JSON.stringify({
        access_token: 'agy-secret-token',
        id_token_email: 'agy-user@example.com',
      })
    )
    const agyId = resolveSubscriptionAccountIdentity('agy', { homeDir, agyHomeDir: agyDir })
    expect(agyId).toEqual({
      provider: 'agy',
      accountKey: 'agy:agy-user@example.com',
      accountLabel: 'agy-user@example.com',
      plan: null,
    })
    expect(JSON.stringify(agyId)).not.toContain('agy-secret-token')

    // DSH: fixed non-secret DeepSeek label
    fs.writeFileSync(
      path.join(dshDir, 'config.json'),
      JSON.stringify({ apiKey: 'sk-deepseek-secret-never-leak' })
    )
    const dshId = resolveSubscriptionAccountIdentity('dsh', { homeDir, dshHomeDir: dshDir })
    expect(dshId).toEqual({
      provider: 'dsh',
      accountKey: 'dsh:deepseek',
      accountLabel: 'DeepSeek (按量计费)',
      plan: '按量计费',
    })
    expect(JSON.stringify(dshId)).not.toContain('sk-deepseek')
  })

  test('AC-1b: getSubscriptionQuotas reads antigravity-oauth-token-unified and handles missing/malformed files', async () => {
    const homeDir = makeTempDir()
    const agyDir = path.join(homeDir, '.gemini', 'antigravity-cli')
    fs.mkdirSync(agyDir, { recursive: true })

    fs.writeFileSync(
      path.join(agyDir, 'antigravity-oauth-token-unified'),
      JSON.stringify({
        token: { access_token: 'unified-access-123' },
        id_token_email: 'unified@example.com',
        project_id: 'proj-unified',
      })
    )

    const seenAuthHeaders: string[] = []
    const res = await getSubscriptionQuotas({
      homeDir,
      agyHomeDir: agyDir,
      claudeConfigDir: path.join(homeDir, 'no-claude'),
      codexHomeDir: path.join(homeDir, 'no-codex'),
      forceRefresh: true,
      fetchImpl: async (input, init) => {
        const url = String(input)
        const headers = new Headers(init?.headers)
        const auth = headers.get('Authorization')
        if (auth) seenAuthHeaders.push(auth)
        if (url.includes('fetchAvailableModels')) {
          return jsonResponse({
            planName: 'google_ai_pro',
            models: {
              'gemini-3-pro': {
                displayName: 'Gemini 3 Pro',
                quotaInfo: { remainingFraction: 0.75, resetTime: '2026-12-31T00:00:00Z' },
              },
            },
          })
        }
        return jsonResponse({ cloudaicompanionProject: 'proj-unified' })
      },
    })

    expect(seenAuthHeaders).toContain('Bearer unified-access-123')
    expect(res.providers.agy.status).toBe('ok')
    expect(res.providers.agy.accountKey).toBe('agy:unified@example.com')
    expect(res.providers.agy.accountLabel).toBe('unified@example.com')

    // Malformed unified file falls back safely without throwing
    clearSubscriptionQuotaCache()
    fs.writeFileSync(path.join(agyDir, 'antigravity-oauth-token-unified'), '{not-valid-json')
    const fallbackIdentity = resolveSubscriptionAccountIdentity('agy', { homeDir, agyHomeDir: agyDir })
    expect(fallbackIdentity).toEqual({
      provider: 'agy',
      accountKey: 'agy:default',
      accountLabel: 'Antigravity 账号',
      plan: null,
    })
  })
})

describe('AC-2: quota weight & delta attribution', () => {
  test('AC-2a: computeTurnQuotaWeight prefers positive costAmount, else weighted tokens, else 1', () => {
    expect(
      computeTurnQuotaWeight(
        { inputTokens: 1000, outputTokens: 200, cachedReadTokens: 500, cachedWriteTokens: 100 },
        0.42
      )
    ).toBe(0.42)

    // output*5 + input + cachedWrite*1.25 + cachedRead*0.1 = 200*5 + 1000 + 100*1.25 + 500*0.1 = 2175
    expect(
      computeTurnQuotaWeight(
        { inputTokens: 1000, outputTokens: 200, cachedReadTokens: 500, cachedWriteTokens: 100 },
        0
      )
    ).toBe(2175)

    expect(
      computeTurnQuotaWeight(
        { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0 },
        null
      )
    ).toBe(1)
  })

  test('AC-2b: attributeQuotaDelta handles baseline, reset, non-positive, external, direct, and residual-conserving proportional split', () => {
    const t1 = '2026-12-30T01:00:00.000Z'
    const t2 = '2026-12-30T02:00:00.000Z'
    const resetA = '2026-12-30T05:00:00.000Z'
    const resetB = '2026-12-30T10:00:00.000Z'

    // Baseline (prevSample === null) -> []
    expect(
      attributeQuotaDelta(null, { usedPercent: 25, resetsAt: resetA, sampledAt: t1 }, [
        { slot: 'seat-a', quotaWeight: 100 },
      ])
    ).toEqual([])

    // Same cycle, non-positive delta -> []
    expect(
      attributeQuotaDelta(
        { usedPercent: 30, resetsAt: resetA, sampledAt: t1 },
        { usedPercent: 30, resetsAt: resetA, sampledAt: t2 },
        [{ slot: 'seat-a', quotaWeight: 100 }]
      )
    ).toEqual([])
    expect(
      attributeQuotaDelta(
        { usedPercent: 30, resetsAt: resetA, sampledAt: t1 },
        { usedPercent: 20, resetsAt: resetA, sampledAt: t2 },
        [{ slot: 'seat-a', quotaWeight: 100 }]
      )
    ).toEqual([])

    // Cycle reset (resetsAt changed) -> deltaPercent = nextSample.usedPercent
    expect(
      attributeQuotaDelta(
        { usedPercent: 80, resetsAt: resetA, sampledAt: t1 },
        { usedPercent: 12.5, resetsAt: resetB, sampledAt: t2 },
        [{ slot: 'seat-a', quotaWeight: 50 }]
      )
    ).toEqual([{ slot: 'seat-a', deltaPercent: 12.5, method: 'direct', weightShare: 1 }])

    // 0 interval events -> external
    expect(
      attributeQuotaDelta(
        { usedPercent: 10, resetsAt: resetA, sampledAt: t1 },
        { usedPercent: 17.5, resetsAt: resetA, sampledAt: t2 },
        []
      )
    ).toEqual([{ slot: EXTERNAL_SLOT_ID, deltaPercent: 7.5, method: 'external', weightShare: 1 }])

    // 1 active seat (multiple events collapsed) -> direct
    expect(
      attributeQuotaDelta(
        { usedPercent: 10, resetsAt: resetA, sampledAt: t1 },
        { usedPercent: 14, resetsAt: resetA, sampledAt: t2 },
        [
          { slot: 'seat-1', quotaWeight: 20 },
          { slot: 'seat-1', quotaWeight: 30 },
        ]
      )
    ).toEqual([{ slot: 'seat-1', deltaPercent: 4, method: 'direct', weightShare: 1 }])

    // >=2 active seats -> proportional split with 2-decimal rounding and residual absorbed by highest-weight seat
    // delta = 10, weights: seat-a=2, seat-b=1, seat-c=1 -> raw shares 5.00, 2.50, 2.50;
    // pick weights that produce rounding residual: delta=10, weights 5, 1, 1 -> 7.14 + 1.43 + 1.43 = 10.00
    // delta=1, weights 10, 10, 10 -> 0.33 + 0.33 + 0.33 = 0.99 -> residual +0.01 -> highest weight (index 0) gets 0.34
    const equalSplit = attributeQuotaDelta(
      { usedPercent: 0, resetsAt: resetA, sampledAt: t1 },
      { usedPercent: 1, resetsAt: resetA, sampledAt: t2 },
      [
        { slot: 'seat-a', quotaWeight: 10 },
        { slot: 'seat-b', quotaWeight: 10 },
        { slot: 'seat-c', quotaWeight: 10 },
      ]
    )
    expect(equalSplit.map((a) => a.method)).toEqual(['proportional', 'proportional', 'proportional'])
    const sumEqual = Math.round(equalSplit.reduce((acc, a) => acc + a.deltaPercent, 0) * 100) / 100
    expect(sumEqual).toBe(1)

    // Unequal weights where highest weight absorbs residual: delta=10.01, weights 30, 10, 10 -> 6.01, 2.00, 2.00
    const unequal = attributeQuotaDelta(
      { usedPercent: 10, resetsAt: resetA, sampledAt: t1 },
      { usedPercent: 20.01, resetsAt: resetA, sampledAt: t2 },
      [
        { slot: 'seat-low-1', quotaWeight: 10 },
        { slot: 'seat-high', quotaWeight: 30 },
        { slot: 'seat-low-2', quotaWeight: 10 },
      ]
    )
    const highEntry = unequal.find((a) => a.slot === 'seat-high')!
    const sumUnequal = Math.round(unequal.reduce((acc, a) => acc + a.deltaPercent, 0) * 100) / 100
    expect(sumUnequal).toBe(10.01)
    expect(highEntry.deltaPercent).toBe(6.01)
  })
})

describe('AC-3: UsageLedgerStore SQLite ledger', () => {
  let db: SQLiteDatabase
  let chatStore: AcpChatStore
  let ledger: UsageLedgerStore

  beforeEach(() => {
    db = new SQLiteDatabase(':memory:')
    chatStore = new AcpChatStore(db)
    ledger = new UsageLedgerStore(db)
  })

  afterEach(() => {
    db.close()
  })

  test('AC-3a: ledger tables survive acp_chats deletion and preserve persisted chat usage', () => {
    const chat = chatStore.createChat({
      systemUser: 'alice',
      agentId: 'claude',
      cwd: '/tmp/proj',
      slot: 'slot-alpha',
    })

    ledger.recordQuotaSnapshotAndAttribute({
      systemUser: 'alice',
      provider: 'claude',
      accountKey: 'claude:alice@example.com',
      accountLabel: 'alice@example.com',
      plan: 'Max',
      windows: [
        {
          id: 'five_hour',
          label: '5h',
          usedPercent: 10,
          remainingPercent: 90,
          resetsAt: '2026-12-30T15:00:00.000Z',
          windowMinutes: 300,
        },
      ],
      sampledAt: '2026-12-30T10:00:00.000Z',
    })

    ledger.recordUsageEvent({
      systemUser: 'alice',
      slot: 'slot-alpha',
      chatId: chat.id,
      agentId: 'claude',
      accountKey: 'claude:alice@example.com',
      accountLabel: 'alice@example.com',
      inputTokens: 1200,
      outputTokens: 300,
      cachedReadTokens: 400,
      cachedWriteTokens: 100,
      costAmount: 0.15,
      costCurrency: 'USD',
      createdAt: '2026-12-30T10:05:00.000Z',
    })

    const snap2 = ledger.recordQuotaSnapshotAndAttribute({
      systemUser: 'alice',
      provider: 'claude',
      accountKey: 'claude:alice@example.com',
      accountLabel: 'alice@example.com',
      plan: 'Max',
      windows: [
        {
          id: 'five_hour',
          label: '5h',
          usedPercent: 16,
          remainingPercent: 84,
          resetsAt: '2026-12-30T15:00:00.000Z',
          windowMinutes: 300,
        },
      ],
      sampledAt: '2026-12-30T10:10:00.000Z',
    })
    expect(snap2.attributions).toHaveLength(1)
    expect(snap2.attributions[0]).toMatchObject({
      slot: 'slot-alpha',
      deltaPercent: 6,
      method: 'direct',
    })

    // Delete chat row -> ledger tables must remain intact
    expect(chatStore.deleteChat(chat.id)).toBe(true)

    const persisted = ledger.getChatPersistedUsage(chat.id)
    expect(persisted).not.toBeNull()
    expect(persisted!.turns).toBe(1)
    expect(persisted!.tokens.inputTokens).toBe(1200)
    expect(persisted!.tokens.outputTokens).toBe(300)
    expect(persisted!.costAmount).toBeCloseTo(0.15)

    const eventsCount = (
      db.prepare('SELECT COUNT(*) AS cnt FROM acp_usage_events').get() as { cnt: number }
    ).cnt
    const samplesCount = (
      db.prepare('SELECT COUNT(*) AS cnt FROM acp_quota_samples').get() as { cnt: number }
    ).cnt
    const attrCount = (
      db.prepare('SELECT COUNT(*) AS cnt FROM acp_seat_quota_attributions').get() as { cnt: number }
    ).cnt
    expect(eventsCount).toBe(1)
    expect(samplesCount).toBe(2)
    expect(attrCount).toBe(1)
  })

  test('AC-3b: getSeatUsageSummary resolves workspace_slot_profiles names and filters cycle/today/7d/30d/all', () => {
    db.exec(`
      CREATE TABLE workspace_slots (
        system_user TEXT NOT NULL,
        slot_id TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (system_user, slot_id)
      );
      CREATE TABLE workspace_slot_profiles (
        system_user TEXT NOT NULL,
        slot_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        PRIMARY KEY (system_user, slot_id)
      );
    `)
    db.prepare(
      `INSERT INTO workspace_slots (system_user, slot_id, name, created_at) VALUES (?, ?, ?, ?)`
    ).run('alice', 'slot-eng', 'eng-fallback', '2026-12-01T00:00:00.000Z')
    db.prepare(
      `INSERT INTO workspace_slots (system_user, slot_id, name, created_at) VALUES (?, ?, ?, ?)`
    ).run('alice', 'sa7b482bb', 'mzt', '2026-12-01T00:00:00.000Z')
    db.prepare(
      `INSERT INTO workspace_slot_profiles (system_user, slot_id, display_name) VALUES (?, ?, ?)`
    ).run('alice', 'slot-eng', '前端主席位')
    db.prepare(
      `INSERT INTO workspace_slot_profiles (system_user, slot_id, display_name) VALUES (?, ?, ?)`
    ).run('alice', 'sa7b482bb', '')

    const now = new Date('2026-12-30T12:00:00.000Z')
    const resetOld = '2026-12-20T05:00:00.000Z'
    const resetCur = '2026-12-30T17:00:00.000Z'

    // Old cycle data (20 days ago)
    ledger.recordQuotaSnapshotAndAttribute({
      systemUser: 'alice',
      provider: 'claude',
      accountKey: 'claude:alice@example.com',
      accountLabel: 'alice@example.com',
      windows: [{ id: 'five_hour', label: '5h', usedPercent: 10, remainingPercent: 90, resetsAt: resetOld, windowMinutes: 300 }],
      sampledAt: '2026-12-10T10:00:00.000Z',
    })
    ledger.recordUsageEvent({
      systemUser: 'alice',
      slot: 'slot-eng',
      chatId: 'c-old',
      agentId: 'claude',
      accountKey: 'claude:alice@example.com',
      accountLabel: 'alice@example.com',
      inputTokens: 500,
      outputTokens: 100,
      createdAt: '2026-12-10T10:05:00.000Z',
    })
    ledger.recordQuotaSnapshotAndAttribute({
      systemUser: 'alice',
      provider: 'claude',
      accountKey: 'claude:alice@example.com',
      accountLabel: 'alice@example.com',
      windows: [{ id: 'five_hour', label: '5h', usedPercent: 18, remainingPercent: 82, resetsAt: resetOld, windowMinutes: 300 }],
      sampledAt: '2026-12-10T10:10:00.000Z',
    })

    // 3 days ago (within 7d/30d/all, outside today, old cycle)
    ledger.recordUsageEvent({
      systemUser: 'alice',
      slot: null, // normalizes to DEFAULT_SLOT_ID ('default')
      chatId: 'c-3d',
      agentId: 'claude',
      accountKey: 'claude:alice@example.com',
      accountLabel: 'alice@example.com',
      inputTokens: 200,
      outputTokens: 50,
      createdAt: '2026-12-27T10:00:00.000Z',
    })

    // Today, new cycle: establish resetCur baseline 2 days ago, then external delta + current seat usage today
    ledger.recordQuotaSnapshotAndAttribute({
      systemUser: 'alice',
      provider: 'claude',
      accountKey: 'claude:alice@example.com',
      accountLabel: 'alice@example.com',
      windows: [{ id: 'five_hour', label: '5h', usedPercent: 0, remainingPercent: 100, resetsAt: resetCur, windowMinutes: 300 }],
      sampledAt: '2026-12-28T10:00:00.000Z',
    })
    ledger.recordQuotaSnapshotAndAttribute({
      systemUser: 'alice',
      provider: 'claude',
      accountKey: 'claude:alice@example.com',
      accountLabel: 'alice@example.com',
      windows: [{ id: 'five_hour', label: '5h', usedPercent: 5, remainingPercent: 95, resetsAt: resetCur, windowMinutes: 300 }],
      sampledAt: '2026-12-30T08:00:00.000Z',
    })
    ledger.recordUsageEvent({
      systemUser: 'alice',
      slot: 'slot-eng',
      chatId: 'c-today',
      agentId: 'claude',
      accountKey: 'claude:alice@example.com',
      accountLabel: 'alice@example.com',
      inputTokens: 1000,
      outputTokens: 200,
      createdAt: '2026-12-30T09:00:00.000Z',
    })
    ledger.recordQuotaSnapshotAndAttribute({
      systemUser: 'alice',
      provider: 'claude',
      accountKey: 'claude:alice@example.com',
      accountLabel: 'alice@example.com',
      windows: [{ id: 'five_hour', label: '5h', usedPercent: 15, remainingPercent: 85, resetsAt: resetCur, windowMinutes: 300 }],
      sampledAt: '2026-12-30T09:30:00.000Z',
    })

    const cycleSummary = ledger.getSeatUsageSummary('alice', { range: 'cycle', now })
    expect(cycleSummary.accounts).toHaveLength(1)
    const cycleAccount = cycleSummary.accounts[0]!
    expect(cycleAccount.windows[0]!.totalAttributedPercent).toBe(15)
    expect(cycleAccount.seats.find((s) => s.slot === 'slot-eng')?.slotLabel).toBe('前端主席位')
    expect(cycleAccount.seats.find((s) => s.slot === EXTERNAL_SLOT_ID)?.slotLabel).toBe('外部使用')

    // When 'default' has no profile override, it resolves to '默认席位'
    const sevenDaySummary = ledger.getSeatUsageSummary('alice', { range: '7d', now })
    const defaultSeat = sevenDaySummary.accounts[0]!.seats.find((s) => s.slot === DEFAULT_SLOT_ID)
    expect(defaultSeat?.slotLabel).toBe('默认席位')
    expect(defaultSeat?.totalTokens).toBe(250)

    const todaySummary = ledger.getSeatUsageSummary('alice', { range: 'today', now })
    expect(todaySummary.accounts[0]!.seats.find((s) => s.slot === DEFAULT_SLOT_ID)).toBeUndefined()

    const thirtyDaySummary = ledger.getSeatUsageSummary('alice', { range: '30d', now })
    expect(thirtyDaySummary.accounts[0]!.windows[0]!.totalAttributedPercent).toBe(23) // 8 + 5 + 10

    const allSummary = ledger.getSeatUsageSummary('alice', { range: 'all', now })
    expect(allSummary.accounts[0]!.totalTurns).toBe(3)

    // Profile override for 'default' replaces fallback '默认席位'
    db.prepare(
      `INSERT INTO workspace_slot_profiles (system_user, slot_id, display_name) VALUES (?, ?, ?)`
    ).run('alice', DEFAULT_SLOT_ID, '默认工作区')
    const renamedDefault = ledger
      .getSeatUsageSummary('alice', { range: '7d', now })
      .accounts[0]!.seats.find((s) => s.slot === DEFAULT_SLOT_ID)
    expect(renamedDefault?.slotLabel).toBe('默认工作区')

    // Regression: when workspace_slot_profiles.display_name is empty, fall back to workspace_slots.name (column slot_id)
    ledger.recordUsageEvent({
      systemUser: 'alice',
      slot: 'sa7b482bb',
      chatId: 'c-mzt',
      agentId: 'claude',
      accountKey: 'claude:alice@example.com',
      accountLabel: 'alice@example.com',
      inputTokens: 100,
      outputTokens: 50,
      createdAt: '2026-12-30T10:00:00.000Z',
    })
    const mztSeat = ledger
      .getSeatUsageSummary('alice', { range: 'today', now })
      .accounts[0]!.seats.find((s) => s.slot === 'sa7b482bb')
    expect(mztSeat?.slotLabel).toBe('mzt')
  })
})

describe('AC-4: HTTP usage routes & CLI persisted usage fallback', () => {
  let db: SQLiteDatabase
  let service: AcpChatService
  let app: Hono
  let fetchCount = 0

  beforeEach(() => {
    fetchCount = 0
    db = new SQLiteDatabase(':memory:')
    service = new AcpChatService(db, {
      specs: [{ id: 'claude', name: 'Claude', command: ['echo', 'acp'], idleMinutes: 10 }],
      accountIdentityResolver: () => ({
        provider: 'claude',
        accountKey: 'claude:alice@example.com',
        accountLabel: 'alice@example.com',
        plan: 'Max',
      }),
      quotaFetcher: async () => {
        fetchCount += 1
        return {
          systemUser: 'alice',
          fetchedAt: '2026-12-30T11:00:00.000Z',
          providers: {
            claude: {
              provider: 'claude',
              label: 'Claude',
              status: 'ok',
              plan: 'Max',
              accountKey: 'claude:alice@example.com',
              accountLabel: 'alice@example.com',
              windows: [
                {
                  id: 'five_hour',
                  label: '5h',
                  usedPercent: 22,
                  remainingPercent: 78,
                  resetsAt: '2026-12-30T16:00:00.000Z',
                  windowMinutes: 300,
                },
              ],
              source: 'oauth',
              fetchedAt: '2026-12-30T11:00:00.000Z',
            },
            codex: {
              provider: 'codex',
              label: 'Codex',
              status: 'unavailable',
              plan: null,
              windows: [],
              source: 'none',
              fetchedAt: '2026-12-30T11:00:00.000Z',
            },
            agy: {
              provider: 'agy',
              label: 'Antigravity',
              status: 'unavailable',
              plan: null,
              windows: [],
              source: 'none',
              fetchedAt: '2026-12-30T11:00:00.000Z',
            },
          },
        }
      },
    })
    app = createAcpRoutes({
      chatService: service,
      resolveSystemUser: (requested) => (requested === 'alice' ? 'alice' : null),
      defaultCwd: () => '/tmp/work',
    })
  })

  afterEach(async () => {
    await service.shutdown()
    db.close()
  })

  test('AC-4a: GET /acp/usage/seats and POST /acp/usage/seats/sample enforce user/range validation and sample quotas', async () => {
    const forbiddenGet = await app.request('http://localhost/acp/usage/seats?systemUser=mallory')
    expect(forbiddenGet.status).toBe(403)

    const badRangeGet = await app.request('http://localhost/acp/usage/seats?systemUser=alice&range=99d')
    expect(badRangeGet.status).toBe(400)

    const forbiddenPost = await app.request('http://localhost/acp/usage/seats/sample', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ systemUser: 'mallory' }),
    })
    expect(forbiddenPost.status).toBe(403)

    const sampleRes = await app.request('http://localhost/acp/usage/seats/sample', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ systemUser: 'alice', range: 'cycle', force: true }),
    })
    expect(sampleRes.status).toBe(200)
    const sampleBody = (await sampleRes.json()) as {
      summary: SeatUsageSummaryResponse
      sampledProviders: string[]
      skipped: boolean
    }
    expect(fetchCount).toBe(1)
    expect(sampleBody.skipped).toBe(false)
    expect(sampleBody.sampledProviders).toEqual(['claude'])
    expect(sampleBody.summary.accounts).toHaveLength(1)
    expect(sampleBody.summary.accounts[0]!.windows[0]!.currentUsedPercent).toBe(22)

    const getRes = await app.request('http://localhost/acp/usage/seats?systemUser=alice&range=cycle')
    expect(getRes.status).toBe(200)
    const summaryBody = (await getRes.json()) as SeatUsageSummaryResponse
    expect(summaryBody.systemUser).toBe('alice')
    expect(summaryBody.range).toBe('cycle')
    expect(summaryBody.accounts[0]!.accountKey).toBe('claude:alice@example.com')
  })

  test('AC-4b: AcpCliCommands.usage falls back to persisted SQLite usage when live process has no usage', async () => {
    const chat = service.store.createChat({
      systemUser: 'alice',
      agentId: 'claude',
      cwd: '/tmp/work',
      acpSessionId: 'sess-1',
    })

    service.usageLedger.recordUsageEvent({
      systemUser: 'alice',
      slot: 'slot-1',
      chatId: chat.id,
      agentId: 'claude',
      accountKey: 'claude:alice@example.com',
      accountLabel: 'alice@example.com',
      inputTokens: 900,
      outputTokens: 150,
      cachedReadTokens: 200,
      cachedWriteTokens: 50,
      costAmount: 0.08,
      costCurrency: 'USD',
    })

    // Stub chatProcess so live process is not running / has no live usage
    const s = service as unknown as Record<string, unknown>
    s.chatProcess = () => ({ running: false, getSessionUsage: () => null })

    const res = await app.request(`http://localhost/chats/${chat.id}/cli/usage?systemUser=alice`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      usage: {
        turns: number
        costAmount: number | null
        tokens: { inputTokens: number; outputTokens: number; totalTokens: number }
      } | null
    }
    expect(body.usage).not.toBeNull()
    expect(body.usage!.turns).toBe(1)
    expect(body.usage!.costAmount).toBeCloseTo(0.08)
    expect(body.usage!.tokens.inputTokens).toBe(900)
    expect(body.usage!.tokens.outputTokens).toBe(150)
  })
})
