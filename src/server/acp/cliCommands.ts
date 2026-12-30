/**
 * cliCommands.ts - Server side of the chat's local CLI commands that the ACP
 * agent answers itself: /status (`auth/status`, `quota/status`,
 * `session/status`), /cost (`usage_update` + prompt `usage`), /login (the
 * terminal methods of `initialize`), /logout (`logout`) and /rewind
 * (`session/load` cursors + `_session/rewind`). Each request goes to the agent
 * as it is; this file only gates on its capabilities and keeps Agentboard's
 * stored messages in line after a rewind.
 */
import type {
  ChatCliStatus,
  ChatLoginMethod,
  ChatRewindPoint,
  ChatRewindResult,
  ChatSessionUsage,
  AcpAuthStatus,
} from '../../shared/acp'
import { alignReplayedUserMessages, parseAuthStatus, parseQuotaPools } from './cliSupport'
import { AcpAgentError, type AcpProcess } from './process'
import type { AcpChatService } from './service'
import type { StoredAcpChat } from './store'

const REWIND_POINTS_TTL_MS = 5 * 60_000

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export class AcpCliCommands {
  private readonly rewindPoints = new Map<string, { at: number; points: ChatRewindPoint[] }>()

  constructor(private readonly service: AcpChatService) {}

  private chat(chatId: string, systemUser: string): StoredAcpChat | null {
    return this.service.getOwnedChat(chatId, systemUser)
  }

  private async startedProcess(chat: StoredAcpChat): Promise<AcpProcess> {
    const proc = this.service.chatProcess(chat)
    await proc.ensureStarted(chat.cwd)
    return proc
  }

  private refuseWhileRunning(chatId: string): void {
    if (this.service.hasActiveTurn(chatId)) {
      throw new AcpAgentError('当前回复还没结束，结束后再试。')
    }
  }

  /** /status: the agent's login, quota windows and the state of the chat's session. */
  async status(chatId: string, systemUser: string): Promise<ChatCliStatus | null> {
    const chat = this.chat(chatId, systemUser)
    if (!chat) return null
    const result: ChatCliStatus = { supported: false, auth: null, quota: null, sessionStatus: null }
    let proc: AcpProcess
    try {
      proc = await this.startedProcess(chat)
    } catch (err) {
      result.authError = errorText(err)
      return result
    }
    const caps = proc.agentCapabilities
    const authCaps = record(caps.auth)
    const sessionCaps = record(caps.sessionCapabilities)
    const wantsAuth = Boolean(record(authCaps?.status))
    const wantsQuota = Boolean(record(caps.quota))
    const wantsSession = Boolean(record(sessionCaps?.status)) && Boolean(chat.acpSessionId)
    result.supported = wantsAuth || wantsQuota || Boolean(record(sessionCaps?.status))

    const [auth, quota, session] = await Promise.allSettled([
      wantsAuth ? proc.requestAgent('auth/status', {}, 15_000) : Promise.resolve(null),
      wantsQuota ? proc.requestAgent('quota/status', {}, 15_000) : Promise.resolve(null),
      wantsSession
        ? proc.requestAgent('session/status', { sessionId: chat.acpSessionId }, 15_000)
        : Promise.resolve(null),
    ])
    if (auth.status === 'fulfilled') {
      result.auth = auth.value ? parseAuthStatus(auth.value) : null
    } else {
      result.authError = errorText(auth.reason)
    }
    if (quota.status === 'fulfilled') {
      result.quota = quota.value ? parseQuotaPools(quota.value) : null
    } else {
      result.quotaError = errorText(quota.reason)
    }
    if (session.status === 'fulfilled') {
      const status = session.value?.status
      result.sessionStatus = typeof status === 'string' ? status : null
    } else {
      result.sessionStatusError = errorText(session.reason)
    }
    return result
  }

  /** /cost: what the agent reported for the chat's live session, falling back to persisted ledger totals across restarts. */
  usage(chatId: string, systemUser: string): { usage: ChatSessionUsage | null } | null {
    const chat = this.chat(chatId, systemUser)
    if (!chat) return null
    const persisted = this.service.usageLedger.getChatPersistedUsage(chatId)
    if (!chat.acpSessionId) return { usage: persisted }
    const proc = this.service.chatProcess(chat)
    const live = proc.running ? proc.getSessionUsage(chat.acpSessionId) : null
    if (!live) return { usage: persisted }
    if (!persisted || live.turns >= persisted.turns) {
      return { usage: live }
    }
    return {
      usage: {
        ...persisted,
        contextUsed: live.contextUsed ?? persisted.contextUsed,
        contextSize: live.contextSize ?? persisted.contextSize,
        updatedAt: live.updatedAt > persisted.updatedAt ? live.updatedAt : persisted.updatedAt,
      },
    }
  }

  /** /login: the terminal login methods the agent offers. */
  async loginMethods(
    chatId: string,
    systemUser: string
  ): Promise<{ methods: ChatLoginMethod[] } | null> {
    const chat = this.chat(chatId, systemUser)
    if (!chat) return null
    const proc = await this.startedProcess(chat)
    return { methods: proc.loginMethods }
  }

  /** /logout: the agent's `logout` (the CLI's sign-out on this machine), then its new `auth/status`. */
  async logout(chatId: string, systemUser: string): Promise<{ auth: AcpAuthStatus | null } | null> {
    const chat = this.chat(chatId, systemUser)
    if (!chat) return null
    const proc = await this.startedProcess(chat)
    const authCaps = record(proc.agentCapabilities.auth)
    if (!record(authCaps?.logout)) {
      throw new AcpAgentError(`${proc.spec.name} 不支持退出登录。`)
    }
    await proc.requestAgent('logout', {}, 60_000)
    let auth: AcpAuthStatus | null = null
    if (record(authCaps?.status)) {
      try {
        auth = parseAuthStatus(await proc.requestAgent('auth/status', {}, 15_000))
      } catch {
        auth = null
      }
    }
    return { auth }
  }

  /**
   * /rewind picker: the stored user messages of the chat that the agent
   * announced a rewind cursor before, oldest first. The first message has
   * none: the adapter cannot resume before it.
   */
  async listRewindPoints(
    chatId: string,
    systemUser: string
  ): Promise<{ points: ChatRewindPoint[] } | null> {
    const chat = this.chat(chatId, systemUser)
    if (!chat) return null
    this.refuseWhileRunning(chatId)
    if (!chat.acpSessionId) return { points: [] }
    const opened = await this.service.openChatSession(chat)
    if (opened.contextLost) return { points: [] }
    this.refuseWhileRunning(chatId)
    const replayed = await opened.proc.collectRewindCursors(opened.sessionId)
    const stored = this.service.store.listMessages(chatId).filter((m) => m.role === 'user')
    const mapping = alignReplayedUserMessages(replayed, stored)
    const points: ChatRewindPoint[] = []
    replayed.forEach((entry, index) => {
      const storedIndex = mapping.get(index)
      if (!entry.cursorId || storedIndex === undefined) return
      const message = stored[storedIndex]!
      points.push({
        cursorId: entry.cursorId,
        messageId: message.id,
        text: message.content,
        createdAt: message.createdAt,
      })
    })
    this.rewindPoints.set(chatId, { at: Date.now(), points })
    return { points }
  }

  /**
   * /rewind: `_session/rewind` to the cursor before the picked message, then
   * the same cut in Agentboard's store. A refusal (`busy`, `backgroundWork`,
   * `beforeCompaction`, ...) leaves both as they were.
   */
  async rewind(
    chatId: string,
    systemUser: string,
    cursorId: string
  ): Promise<ChatRewindResult | null> {
    const chat = this.chat(chatId, systemUser)
    if (!chat) return null
    this.refuseWhileRunning(chatId)
    if (!chat.acpSessionId) {
      throw new AcpAgentError('当前会话还没有可回退的消息。')
    }
    const cached = this.rewindPoints.get(chatId)
    let point =
      cached && Date.now() - cached.at < REWIND_POINTS_TTL_MS
        ? cached.points.find((p) => p.cursorId === cursorId)
        : undefined
    if (!point) {
      const fresh = await this.listRewindPoints(chatId, systemUser)
      point = fresh?.points.find((p) => p.cursorId === cursorId)
    }
    if (!point) {
      throw new AcpAgentError('找不到这条消息的回退点，请重新输入 /rewind。')
    }
    const opened = await this.service.openChatSession(chat)
    if (opened.contextLost) {
      throw new AcpAgentError('会话已失效，无法回退。')
    }
    this.refuseWhileRunning(chatId)
    const answer = await opened.proc.requestAgent(
      '_session/rewind',
      { sessionId: opened.sessionId, cursorId },
      120_000
    )
    this.rewindPoints.delete(chatId)
    if (answer.rewound !== true) {
      return {
        rewound: false,
        reason: typeof answer.reason === 'string' ? answer.reason : undefined,
        removedMessageIds: [],
      }
    }
    const removedMessageIds = this.service.store.deleteMessagesFrom(chatId, point.messageId)
    const updated = this.service.store.getChat(chatId)
    return {
      rewound: true,
      removedMessageIds,
      chat: updated ? this.service.chatSummary(updated) : undefined,
    }
  }
}
