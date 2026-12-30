/**
 * cliSupport.ts - Parsers for the ACP answers behind Agentboard's local CLI
 * commands (/status, /cost, /login, /rewind): `auth/status`, `quota/status`,
 * `usage_update` notifications, `initialize` authMethods, and the cursor
 * announcements of a `session/load` replay. Pure functions, no I/O.
 */
import type {
  AcpAuthAccount,
  AcpAuthStatus,
  AcpQuotaMeter,
  AcpQuotaPool,
  ChatLoginMethod,
  ChatSessionUsage,
  ChatTokenUsage,
} from '../../shared/acp'

type Rec = Record<string, unknown>

function asRecord(value: unknown): Rec | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : null
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function parseAuthStatus(raw: unknown): AcpAuthStatus {
  const rec = asRecord(raw) ?? {}
  const accounts: AcpAuthAccount[] = []
  for (const item of Array.isArray(rec.accounts) ? rec.accounts : []) {
    const acc = asRecord(item)
    if (!acc) continue
    const claudeMeta = asRecord(asRecord(acc._meta)?.claudeCode)
    accounts.push({
      label: str(acc.label) ?? '',
      description: str(acc.description),
      email: str(acc.email),
      organization: str(acc.organization),
      active: typeof acc.active === 'boolean' ? acc.active : undefined,
      plan: str(claudeMeta?.plan),
    })
  }
  return { state: str(rec.state) ?? 'unknown', accounts }
}

export function parseQuotaPools(raw: unknown): AcpQuotaPool[] {
  const rec = asRecord(raw) ?? {}
  const pools: AcpQuotaPool[] = []
  for (const item of Array.isArray(rec.pools) ? rec.pools : []) {
    const pool = asRecord(item)
    if (!pool) continue
    const meters: AcpQuotaMeter[] = []
    for (const m of Array.isArray(pool.meters) ? pool.meters : []) {
      const meter = asRecord(m)
      if (!meter) continue
      meters.push({
        meterId: str(meter.meterId) ?? '',
        label: str(meter.label) ?? '',
        usedPercent: num(meter.usedPercent),
        resetsAt: str(meter.resetsAt),
        status: str(meter.status),
        used: num(meter.used),
        limit: num(meter.limit),
        unit: str(meter.unit),
      })
    }
    pools.push({
      poolId: str(pool.poolId) ?? '',
      label: str(pool.label) ?? '',
      description: str(pool.description),
      state: str(pool.state),
      meters,
    })
  }
  return pools
}

function quoteShellArg(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * The terminal login methods of an `initialize` answer. The command comes from
 * `_meta["terminal-auth"]` (the adapter's own executable and flags); a method
 * without it runs `args` against `fallbackCommand`, the command Agentboard
 * spawned the agent with, as the v1 `auth.terminal` form asks.
 */
export function parseTerminalAuthMethods(raw: unknown, fallbackCommand: string[]): ChatLoginMethod[] {
  const methods: ChatLoginMethod[] = []
  for (const item of Array.isArray(raw) ? raw : []) {
    const rec = asRecord(item)
    if (!rec) continue
    const id = str(rec.id)
    if (!id) continue
    const terminalMeta = asRecord(asRecord(rec._meta)?.['terminal-auth'])
    let command: string | undefined
    let args: string[] = []
    if (terminalMeta && str(terminalMeta.command)) {
      command = str(terminalMeta.command)
      args = Array.isArray(terminalMeta.args) ? terminalMeta.args.map(String) : []
    } else if (rec.type === 'terminal' && fallbackCommand.length > 0) {
      command = fallbackCommand[0]
      args = [
        ...fallbackCommand.slice(1),
        ...(Array.isArray(rec.args) ? rec.args.map(String) : []),
      ]
    }
    if (!command) continue
    methods.push({
      id,
      name: str(rec.name) ?? id,
      description: str(rec.description),
      command,
      args,
      shellCommand: [command, ...args].map(quoteShellArg).join(' '),
    })
  }
  return methods
}

export function emptySessionUsage(): ChatSessionUsage {
  return {
    costAmount: null,
    costCurrency: null,
    contextUsed: null,
    contextSize: null,
    tokens: {
      inputTokens: 0,
      outputTokens: 0,
      cachedReadTokens: 0,
      cachedWriteTokens: 0,
      totalTokens: 0,
    },
    turns: 0,
    updatedAt: new Date().toISOString(),
  }
}

/** Running state for one ACP session: the usage plus the last cumulative cost seen. */
export interface SessionUsageTracker {
  usage: ChatSessionUsage
  lastCostAmount: number | null
}

/**
 * Folds a `usage_update` into the tracker. The adapter's `cost.amount` is the
 * running total of the Claude Code query; a total lower than the last one
 * means a new query (a rewind or restart), so its whole amount is new spend.
 */
export function applyUsageUpdate(
  tracker: SessionUsageTracker,
  update: Rec
): { costDelta: number; costCurrency: string | null } {
  const used = num(update.used)
  const size = num(update.size)
  if (used !== undefined) tracker.usage.contextUsed = used
  if (size !== undefined) tracker.usage.contextSize = size
  const cost = asRecord(update.cost)
  const amount = num(cost?.amount)
  let costDelta = 0
  if (amount !== undefined) {
    const last = tracker.lastCostAmount
    costDelta = last !== null && amount >= last ? amount - last : amount
    tracker.usage.costAmount = (tracker.usage.costAmount ?? 0) + costDelta
    tracker.lastCostAmount = amount
    tracker.usage.costCurrency = str(cost?.currency) ?? tracker.usage.costCurrency ?? 'USD'
  }
  tracker.usage.updatedAt = new Date().toISOString()
  return { costDelta, costCurrency: tracker.usage.costCurrency }
}

/** Adds the `usage` of one prompt response (that turn's tokens) to the tracker and returns the turn delta. */
export function applyPromptUsage(
  tracker: SessionUsageTracker,
  result: Rec
): ChatTokenUsage | null {
  const usage = asRecord(result.usage)
  if (!usage) return null
  const inputTokens = num(usage.inputTokens) ?? 0
  const outputTokens = num(usage.outputTokens) ?? 0
  const cachedReadTokens = num(usage.cachedReadTokens) ?? 0
  const cachedWriteTokens = num(usage.cachedWriteTokens) ?? 0
  const totalTokens =
    num(usage.totalTokens) ??
    inputTokens + outputTokens + cachedReadTokens + cachedWriteTokens

  const tokens: ChatTokenUsage = tracker.usage.tokens
  tokens.inputTokens += inputTokens
  tokens.outputTokens += outputTokens
  tokens.cachedReadTokens += cachedReadTokens
  tokens.cachedWriteTokens += cachedWriteTokens
  tokens.totalTokens += totalTokens
  tracker.usage.turns += 1
  tracker.usage.updatedAt = new Date().toISOString()
  return {
    inputTokens,
    outputTokens,
    cachedReadTokens,
    cachedWriteTokens,
    totalTokens,
  }
}

/** A user message of a replayed session with the cursor announced before it. */
export interface ReplayedUserMessage {
  messageId?: string
  text: string
  cursorId?: string
  rewindable: boolean
}

function chunkText(content: unknown): string {
  if (typeof content === 'string') return content
  const rec = asRecord(content)
  return rec && rec.type === 'text' && typeof rec.text === 'string' ? rec.text : ''
}

/**
 * Collects the user messages of a `session/load` replay with the `before:`
 * cursor the adapter announces after each of them (`cursor_update`, anchored
 * to the message's id). Output of subagents is left out, as the adapter does.
 */
export class RewindCursorCollector {
  readonly messages: ReplayedUserMessage[] = []
  private current: ReplayedUserMessage | null = null

  apply(update: Rec): void {
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
    const meta = asRecord(update._meta)
    if (asRecord(meta?.claudeCode)?.parentToolUseId) return
    if (kind === 'user_message_chunk') {
      const messageId = str(update.messageId)
      if (!this.current || (messageId && this.current.messageId && messageId !== this.current.messageId)) {
        this.current = { messageId, text: '', rewindable: false }
        this.messages.push(this.current)
      }
      this.current.text += chunkText(update.content)
      return
    }
    if (kind === 'cursor_update') {
      const cursorId = str(update.cursorId)
      if (!cursorId || !cursorId.startsWith('before:')) return
      const anchor = asRecord(update.anchor)
      const anchorId = anchor?.type === 'user_message' ? str(anchor.messageId) : undefined
      const target =
        (anchorId && this.messages.findLast((m) => m.messageId === anchorId)) ||
        this.messages.findLast((m) => m.messageId === cursorId.slice('before:'.length)) ||
        null
      if (!target) return
      target.cursorId = cursorId
      target.rewindable = Boolean(asRecord(asRecord(update.capabilities)?.rewind))
      return
    }
    this.current = null
  }
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function textsMatch(replayed: string, stored: string): boolean {
  const a = normalizeText(replayed)
  const b = normalizeText(stored)
  if (!a || !b) return false
  return a === b || a.startsWith(b) || b.startsWith(a)
}

/**
 * Pairs replayed user messages with Agentboard's stored user messages, from
 * the end backwards, by text. Returns replay index -> stored index. A replayed
 * message without a stored counterpart (or the reverse) is skipped.
 */
export function alignReplayedUserMessages(
  replayed: Array<{ text: string }>,
  stored: Array<{ content: string }>
): Map<number, number> {
  const mapping = new Map<number, number>()
  let j = stored.length - 1
  for (let i = replayed.length - 1; i >= 0 && j >= 0; i--) {
    for (let k = j; k >= 0; k--) {
      if (textsMatch(replayed[i]!.text, stored[k]!.content)) {
        mapping.set(i, k)
        j = k - 1
        break
      }
    }
  }
  return mapping
}
