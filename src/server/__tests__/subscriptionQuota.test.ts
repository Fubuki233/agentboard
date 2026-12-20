import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  clearSubscriptionQuotaCache,
  getSubscriptionQuotas,
  parseAgyModelsPayload,
  parseClaudeUsagePayload,
  parseCodexUsagePayload,
  readCodexQuotaFromLogs,
} from '../subscriptionQuota'

const tempDirs: string[] = []

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentboard-quota-'))
  tempDirs.push(dir)
  return dir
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

describe('subscriptionQuota parsers', () => {
  test('parses Claude OAuth usage payload with 5h, 7d, and extra usage', () => {
    const result = parseClaudeUsagePayload(
      {
        five_hour: { utilization: 24.5, resets_at: '2026-11-30T17:00:00Z' },
        seven_day: { utilization: 60, resets_at: '2026-12-05T00:00:00Z' },
        extra_usage: { is_enabled: true, utilization: 12.4 },
      },
      'Max',
      '2026-11-30T12:00:00.000Z'
    )

    expect(result.status).toBe('ok')
    expect(result.plan).toBe('Max')
    expect(result.note).toBe('Extra 12.4%')
    expect(result.windows).toEqual([
      {
        id: 'five_hour',
        label: '5h',
        usedPercent: 24.5,
        remainingPercent: 75.5,
        resetsAt: '2026-11-30T17:00:00.000Z',
        windowMinutes: 300,
      },
      {
        id: 'seven_day',
        label: '7d',
        usedPercent: 60,
        remainingPercent: 40,
        resetsAt: '2026-12-05T00:00:00.000Z',
        windowMinutes: 10080,
      },
    ])
  })

  test('parses Codex wham usage payload with primary/secondary windows', () => {
    const result = parseCodexUsagePayload(
      {
        plan_type: 'pro',
        rate_limit: {
          allowed: true,
          limit_reached: false,
          primary_window: {
            used_percent: 15,
            limit_window_seconds: 18000,
            reset_at: 1796050800,
          },
          secondary_window: {
            used_percent: 42,
            limit_window_seconds: 604800,
            reset_after_seconds: 3600,
          },
        },
      },
      '2026-11-30T12:00:00.000Z'
    )

    expect(result.status).toBe('ok')
    expect(result.plan).toBe('Pro')
    expect(result.windows.length).toBe(2)
    expect(result.windows[0]).toMatchObject({
      id: 'primary_window',
      label: '5h',
      usedPercent: 15,
      remainingPercent: 85,
    })
    expect(result.windows[1]).toMatchObject({
      id: 'secondary_window',
      label: '7d',
      usedPercent: 42,
      remainingPercent: 58,
      resetsAt: '2026-11-30T13:00:00.000Z',
    })
  })

  test('parses Agy fetchAvailableModels payload and groups model families', () => {
    const result = parseAgyModelsPayload(
      {
        planName: 'google_ai_ultra',
        models: {
          'gemini-3-pro': {
            displayName: 'Gemini 3 Pro',
            quotaInfo: { remainingFraction: 0.8, resetTime: '2026-11-30T18:00:00Z' },
          },
          'gemini-3-pro-high': {
            displayName: 'Gemini 3 Pro High',
            quotaInfo: { remainingFraction: 0.65, resetTime: '2026-11-30T18:00:00Z' },
          },
          'gemini-3-flash': {
            displayName: 'Gemini 3 Flash',
            quotaInfo: { remainingFraction: 0.95, resetTime: '2026-11-30T18:00:00Z' },
          },
          'claude-sonnet-4': {
            displayName: 'Claude Sonnet 4',
            quotaInfo: { remainingFraction: 0.4, resetTime: '2026-12-01T00:00:00Z' },
          },
        },
      },
      '2026-11-30T12:00:00.000Z'
    )

    expect(result.status).toBe('ok')
    expect(result.plan).toBe('Google Ai Ultra')
    expect(result.windows).toEqual([
      {
        id: 'gemini_pro',
        label: 'Gemini Pro',
        usedPercent: 35,
        remainingPercent: 65,
        resetsAt: '2026-11-30T18:00:00.000Z',
      },
      {
        id: 'gemini_flash',
        label: 'Gemini Flash',
        usedPercent: 5,
        remainingPercent: 95,
        resetsAt: '2026-11-30T18:00:00.000Z',
      },
      {
        id: 'claude',
        label: 'Claude',
        usedPercent: 60,
        remainingPercent: 40,
        resetsAt: '2026-12-01T00:00:00.000Z',
      },
    ])
  })
})

describe('getSubscriptionQuotas integration', () => {
  test('fetches Claude, Codex, and Agy quotas and respects cache + forceRefresh', async () => {
    const home = makeTempHome()
    const claudeDir = path.join(home, '.claude')
    const codexDir = path.join(home, '.codex')
    const agyDir = path.join(home, '.gemini', 'antigravity-cli')
    fs.mkdirSync(claudeDir, { recursive: true })
    fs.mkdirSync(codexDir, { recursive: true })
    fs.mkdirSync(agyDir, { recursive: true })

    fs.writeFileSync(
      path.join(claudeDir, '.credentials.json'),
      JSON.stringify({
        claudeAiOauth: { accessToken: 'sk-ant-oat01-test', subscriptionType: 'max' },
      })
    )
    fs.writeFileSync(
      path.join(codexDir, 'auth.json'),
      JSON.stringify({
        tokens: { access_token: 'codex-tok', account_id: 'acct-1' },
      })
    )
    fs.writeFileSync(
      path.join(agyDir, 'antigravity-oauth-token'),
      JSON.stringify({
        token: { access_token: 'agy-tok' },
        auth_method: 'oauth',
      })
    )

    let calls = 0
    const fakeFetch = (async (input: string | URL | Request) => {
      calls += 1
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('api.anthropic.com')) {
        return jsonResponse({
          five_hour: { utilization: 20, resets_at: '2026-11-30T16:00:00Z' },
        })
      }
      if (url.includes('chatgpt.com')) {
        return jsonResponse({
          plan_type: 'plus',
          rate_limit: {
            primary_window: { used_percent: 10, limit_window_seconds: 18000 },
          },
        })
      }
      if (url.includes('v1internal:loadCodeAssist')) {
        return jsonResponse({
          paidTier: { name: 'Google AI Ultra' },
          cloudaicompanionProject: 'proj-123',
        })
      }
      if (url.includes('v1internal:fetchAvailableModels')) {
        return jsonResponse({
          models: {
            'gemini-3-pro': {
              displayName: 'Gemini 3 Pro',
              quotaInfo: { remainingFraction: 0.9, resetTime: '2026-11-30T19:00:00Z' },
            },
          },
        })
      }
      return jsonResponse({}, 404)
    }) as typeof fetch

    const first = await getSubscriptionQuotas({
      homeDir: home,
      claudeConfigDir: claudeDir,
      codexHomeDir: codexDir,
      agyHomeDir: agyDir,
      fetchImpl: fakeFetch,
      systemUser: 'alice',
      now: () => 1_700_000_000_000,
    })

    expect(calls).toBe(4)
    expect(first.providers.claude.status).toBe('ok')
    expect(first.providers.claude.windows[0]?.remainingPercent).toBe(80)
    expect(first.providers.codex.status).toBe('ok')
    expect(first.providers.codex.windows[0]?.remainingPercent).toBe(90)
    expect(first.providers.agy.status).toBe('ok')
    expect(first.providers.agy.plan).toBe('Ultra')
    expect(first.providers.agy.windows[0]?.remainingPercent).toBe(90)

    // Cached call within 10 minutes should not hit upstream again
    await getSubscriptionQuotas({
      homeDir: home,
      claudeConfigDir: claudeDir,
      codexHomeDir: codexDir,
      agyHomeDir: agyDir,
      fetchImpl: fakeFetch,
      systemUser: 'alice',
      now: () => 1_700_000_000_000 + 9 * 60_000,
    })
    expect(calls).toBe(4)

    // Force refresh hits upstream again
    await getSubscriptionQuotas({
      homeDir: home,
      claudeConfigDir: claudeDir,
      codexHomeDir: codexDir,
      agyHomeDir: agyDir,
      fetchImpl: fakeFetch,
      systemUser: 'alice',
      forceRefresh: true,
      now: () => 1_700_000_000_000 + 9 * 60_000,
    })
    expect(calls).toBe(8)
  })

  test('falls back to local Codex session JSONL log when OAuth fails', async () => {
    const home = makeTempHome()
    const codexDir = path.join(home, '.codex')
    const sessionDir = path.join(codexDir, 'sessions', '2026', '11', '30')
    fs.mkdirSync(sessionDir, { recursive: true })
    fs.writeFileSync(
      path.join(sessionDir, 'rollout-1.jsonl'),
      `${JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'token_count',
          rate_limits: {
            plan_type: 'pro',
            primary: { used_percent: 33, window_minutes: 300, resets_at: 1796050800 },
            secondary: { used_percent: 12, window_minutes: 10080, resets_at: 1796550800 },
          },
        },
      })}\n`
    )

    const logResult = readCodexQuotaFromLogs(codexDir, '2026-11-30T12:00:00.000Z')
    expect(logResult?.status).toBe('ok')
    expect(logResult?.source).toBe('local-log')
    expect(logResult?.windows[0]?.remainingPercent).toBe(67)
    expect(logResult?.windows[1]?.remainingPercent).toBe(88)
  })

  test('returns clean statuses when no credentials exist', async () => {
    const home = makeTempHome()
    const agyDir = path.join(home, '.gemini', 'antigravity-cli')
    fs.mkdirSync(agyDir, { recursive: true })

    const result = await getSubscriptionQuotas({
      homeDir: home,
      claudeConfigDir: path.join(home, '.claude'),
      codexHomeDir: path.join(home, '.codex'),
      agyHomeDir: agyDir,
      systemUser: 'empty-user',
      fetchImpl: async () => jsonResponse({}, 500),
    })

    expect(result.providers.claude.status).toBe('not_logged_in')
    expect(result.providers.codex.status).toBe('not_logged_in')
    expect(result.providers.agy.status).toBe('unavailable')
    expect(result.providers.agy.note).toBe('Run /usage in agy')
  })
})
