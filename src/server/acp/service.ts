/**
 * AcpChatService orchestrates per-(systemUser, agentId) ACP processes, active turns,
 * SQLite persistence, idle process reaping, and completion/permission notifications.
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Database as SQLiteDatabase } from 'bun:sqlite'
import {
  isSessionReferenceAttachment,
  parseSessionReferenceId,
  type AcpAgentSummary,
  type AcpChatDetail,
  type AcpChatSummary,
  type AcpConfigOption,
  type AcpModesState,
  type AcpRemoteSession,
  type AcpSlashCommand,
  type ChatAttachment,
  type ChatBackgroundTask,
  type ChatLiveStatus,
  type ChatLoadOrder,
  type ChatMessage,
  type ChatPart,
  type ChatQuestionAnswers,
  type ChatSessionProjection,
  type ChatSessionSnapshot,
  type ChatStreamLoadFrame,
  type ChatTurnDiffPayload,
  type QueuedChatMessage,
  type SeatUsageSummaryResponse,
  type UsageRangePreset,
} from '../../shared/acp'
import type { AgentNotificationKind, SubscriptionQuotasResponse } from '../../shared/types'
import { logger } from '../logger'
import {
  getSubscriptionQuotas,
  resolveSubscriptionAccountIdentity,
  type QuotaFetchOptions,
  type ResolvedAccountIdentity,
} from '../subscriptionQuota'
import {
  isActiveTaskStatus,
  readClaudeSubagentTranscript,
  readTaskOutputTail,
} from './backgroundTasks'
import { AcpCliCommands } from './cliCommands'
import { AcpAgentError, AcpProcess, type ActiveTurnRef, type LiveAcpSession } from './process'
import {
  AutomationScheduler,
  type CreateAutomationInput,
  type UpdateAutomationInput,
} from './automations'
import { ChatProjectionRegistry } from './projections'
import {
  SharedTaskStore,
  type CreateSharedTaskInput,
  type UpdateSharedTaskInput,
} from './sharedTasks'
import { buildSessionSnapshot } from './sessionSnapshot'
import { flattenOptionChoices } from './options'
import {
  buildDshModesState,
  defaultDshPermissionMode,
  getRegisteredAcpAgents,
  isAgentCommandAvailable,
  isDshPermissionMode,
  type AcpAgentSpec,
} from './registry'
import { AcpChatStore, type StoredAcpChat } from './store'
import { ActiveTurn, compactChatParts, type StreamListener } from './turns'
import { UsageLedgerStore } from './usageLedger'

const MAX_INLINE_ACP_IMAGE_BYTES = 8 * 1024 * 1024
const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

function resolveImageMime(att: ChatAttachment): string | null {
  if (att.mime && att.mime.startsWith('image/')) {
    if (att.mime === 'image/jpg') return 'image/jpeg'
    if (['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(att.mime)) {
      return att.mime
    }
  }
  const ext = path.extname(att.path || att.name).toLowerCase()
  return IMAGE_MIME_BY_EXT[ext] ?? null
}

export async function buildPromptBlocks(
  text: string,
  attachments: ChatAttachment[],
  options?: {
    supportsImage?: boolean
    isLocal?: boolean
    resolveSessionSnapshot?: (chatId: string) => ChatSessionSnapshot | null
  }
): Promise<Array<Record<string, unknown>>> {
  const blocks: Array<Record<string, unknown>> = []
  const fileAttachments = attachments.filter((att) => !isSessionReferenceAttachment(att))
  const sessionAttachments = attachments.filter((att) => isSessionReferenceAttachment(att))

  if (text) {
    blocks.push({ type: 'text', text })
  } else if (fileAttachments.length > 0) {
    const lines = fileAttachments.map((att) => `- ${att.path}`)
    blocks.push({ type: 'text', text: `请查看以下上传的附件：\n${lines.join('\n')}` })
  } else if (sessionAttachments.length > 0) {
    blocks.push({ type: 'text', text: '请参考以下引用的只读会话上下文：' })
  }

  for (const att of sessionAttachments) {
    const targetChatId = parseSessionReferenceId(att)
    if (!targetChatId || !options?.resolveSessionSnapshot) continue
    const snapshot = options.resolveSessionSnapshot(targetChatId)
    if (!snapshot) continue
    blocks.push({ type: 'text', text: snapshot.markdown })
  }

  for (const att of fileAttachments) {
    const imageMime = resolveImageMime(att)
    if (imageMime && options?.supportsImage && options?.isLocal) {
      const localPath = att.path.startsWith('file://') ? att.path.slice('file://'.length) : att.path
      try {
        const stat = await fs.stat(localPath)
        if (stat.isFile() && stat.size > 0 && stat.size <= MAX_INLINE_ACP_IMAGE_BYTES) {
          const buf = await fs.readFile(localPath)
          blocks.push({
            type: 'image',
            mimeType: imageMime,
            data: buf.toString('base64'),
          })
        }
      } catch {
        // Fall through to resource_link if the file cannot be read inline
      }
    }
    blocks.push({
      type: 'resource_link',
      uri: att.path.startsWith('file://') ? att.path : `file://${att.path}`,
      name: att.name,
      mimeType: att.mime || imageMime || 'application/octet-stream',
    })
  }
  return blocks
}

export interface AcpNotifyCallback {
  (payload: {
    kind: AgentNotificationKind
    chatId: string
    systemUser: string
    slot: string | null
    title: string
    body: string
  }): void
}

export interface AcpChatStatusPayload {
  chatId: string
  systemUser: string
  slot: string | null
  liveStatus: ChatLiveStatus
  activeBackgroundTaskCount?: number
  updatedAt?: string
}

export interface AcpChatStatusCallback {
  (payload: AcpChatStatusPayload): void
}

function poolKey(systemUser: string, agentId: string, modeId?: string | null): string {
  if (agentId === 'dsh') {
    const resolved = isDshPermissionMode(modeId) ? modeId : defaultDshPermissionMode()
    return `${systemUser}\u0000${agentId}\u0000${resolved}`
  }
  return `${systemUser}\u0000${agentId}`
}

function deriveAutoTitle(text: string): string {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return '新聊天'
  return cleaned.length > 48 ? `${cleaned.slice(0, 48)}…` : cleaned
}

function normalizeAgentTitle(raw: string): string | null {
  const cleaned = raw.replace(/\s+/g, ' ').trim()
  if (!cleaned || cleaned === '新聊天' || cleaned === 'New chat') return null
  return cleaned.length > 80 ? `${cleaned.slice(0, 80)}…` : cleaned
}

const MAX_RECENT_SENDS = 500

interface SendMessageInput {
  text: string
  attachments?: ChatAttachment[]
  mode?: 'steer' | 'queue' | 'interrupt'
  /** Names one tap of the send button, however many requests it became. */
  clientMessageId?: string
}

interface SendMessageResult {
  userMessage?: ChatMessage
  previousMessage?: ChatMessage
  steered?: boolean
  queued?: boolean
  queuedMessage?: QueuedChatMessage
  queuedMessages: QueuedChatMessage[]
  chat: AcpChatSummary
}

export class AcpChatService {
  readonly store: AcpChatStore
  /** Server-side incremental session projections (turn outline, deliverables, uncompacted diffs). */
  readonly projections: ChatProjectionRegistry
  /** Cross-Agent shared task DAG store per chat/subagent tree. */
  readonly sharedTasks: SharedTaskStore
  /** Croner-powered scheduled automation manager & runner. */
  readonly automations: AutomationScheduler
  /** Persistent SQLite ledger for seat-level ACP usage & subscription quota attribution. */
  readonly usageLedger: UsageLedgerStore
  /** Local CLI commands answered by the agent (/status, /cost, /login, /logout, /rewind). */
  readonly cli: AcpCliCommands = new AcpCliCommands(this)
  private readonly specs = new Map<string, AcpAgentSpec>()
  private readonly quotaFetcher: (options: QuotaFetchOptions) => Promise<SubscriptionQuotasResponse>
  private readonly accountIdentityResolver: (
    agentId: string,
    systemUser: string
  ) => ResolvedAccountIdentity
  private readonly lastQuotaSampleAt = new Map<string, number>()
  private readonly inFlightQuotaSamples = new Map<
    string,
    Promise<{ sampledProviders: string[]; skipped: boolean }>
  >()
  private readonly pendingSampleTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly processes = new Map<string, AcpProcess>()
  private readonly activeTurns = new Map<string, ActiveTurn>()
  private readonly activeTurnRefs = new Map<string, ActiveTurnRef>()
  private readonly autonomousTurnTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly queuedMessages = new Map<string, QueuedChatMessage[]>()
  private readonly recentSends = new Map<string, Promise<SendMessageResult>>()
  private readonly pendingConfigPatches = new Map<
    string,
    { modeId?: string; configOptions: Map<string, string | boolean> }
  >()
  private readonly cachedAgentOptions = new Map<
    string,
    { configOptions: AcpConfigOption[]; modes: AcpModesState | null }
  >()
  private readonly cachedCommands = new Map<string, AcpSlashCommand[]>()
  private readonly cachedAgentCommands = new Map<string, AcpSlashCommand[]>()
  private readonly reapTimer: ReturnType<typeof setInterval>
  private readonly onNotify?: AcpNotifyCallback
  private readonly onChatStatusChange?: AcpChatStatusCallback
  private readonly lastStatusKeyByChatId = new Map<string, string>()
  private draining = false
  private drainingSince: string | null = null
  private drainGraceMs = 15_000
  private drainTimer: ReturnType<typeof setInterval> | null = null
  private readonly processIdleSince = new Map<string, number>()
  private onOwnershipChange?: (ownedChatIds: string[]) => void
  private onDrainComplete?: () => void
  private lastReportedOwnedKey = ''
  private drainCompleted = false

  constructor(
    sqlite: SQLiteDatabase,
    options: {
      specs?: AcpAgentSpec[]
      onNotify?: AcpNotifyCallback
      onChatStatusChange?: AcpChatStatusCallback
      quotaFetcher?: (options: QuotaFetchOptions) => Promise<SubscriptionQuotasResponse>
      accountIdentityResolver?: (agentId: string, systemUser: string) => ResolvedAccountIdentity
    } = {}
  ) {
    this.store = new AcpChatStore(sqlite)
    this.projections = new ChatProjectionRegistry(this.store)
    this.sharedTasks = new SharedTaskStore(sqlite)
    this.usageLedger = new UsageLedgerStore(sqlite)
    this.quotaFetcher = options.quotaFetcher ?? getSubscriptionQuotas
    this.accountIdentityResolver =
      options.accountIdentityResolver ??
      ((agentId, systemUser) => {
        const localUser = os.userInfo().username
        const homeDir = systemUser !== localUser ? path.posix.join('/home', systemUser) : undefined
        return resolveSubscriptionAccountIdentity(agentId, { homeDir })
      })
    this.automations = new AutomationScheduler(sqlite, {
      hasOwnedChat: (chatId, systemUser) => {
        const chat = this.store.getChat(chatId)
        return Boolean(chat && chat.systemUser === systemUser)
      },
      createChat: (input) => this.createChat(input),
      sendMessage: (chatId, systemUser, input) => this.sendMessage(chatId, systemUser, input),
    })
    this.store.addObserver({
      onMessageAppended: (chatId, message) => this.projections.onMessageAppended(chatId, message),
      onChatInvalidated: (chatId) => this.projections.invalidate(chatId),
    })
    this.onNotify = options.onNotify
    this.onChatStatusChange = options.onChatStatusChange
    const specs = options.specs ?? getRegisteredAcpAgents()
    for (const spec of specs) {
      this.specs.set(spec.id, spec)
    }
    this.reapTimer = setInterval(() => {
      void this.reapIdleProcesses()
    }, 60_000)
    if (typeof this.reapTimer.unref === 'function') {
      this.reapTimer.unref()
    }
  }

  listAgents(systemUser: string): AcpAgentSummary[] {
    const out: AcpAgentSummary[] = []
    for (const spec of this.specs.values()) {
      const matchingProcs = Array.from(this.processes.values()).filter(
        (p) => p.systemUser === systemUser && p.spec.id === spec.id
      )
      const cached = this.cachedAgentOptions.get(`${systemUser}\u0000${spec.id}`)
      const defaultModes = spec.id === 'dsh' ? buildDshModesState() : null
      out.push({
        id: spec.id,
        name: spec.name,
        available: isAgentCommandAvailable(spec.command),
        running: matchingProcs.some((p) => p.running),
        busy: matchingProcs.some((p) => p.busy),
        command: spec.command,
        configOptions: cached?.configOptions,
        modes: cached?.modes ?? defaultModes,
      })
    }
    return out
  }

  listChats(options: {
    systemUser: string
    slot?: string | null
    includeArchived?: boolean
  }): AcpChatSummary[] {
    return this.store.listChats(options).map((chat) => this.toSummary(chat))
  }

  getChatDetail(
    chatId: string,
    systemUser: string,
    options?: { limit?: number }
  ): AcpChatDetail | null {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return null
    const summary = this.toSummary(chat)
    const page = this.store.listMessagesPage(chatId, { limit: options?.limit })
    const messages = page.messages.map((msg) => ({
      ...msg,
      parts: compactChatParts(msg.parts),
    }))
    const turn = this.activeTurns.get(chatId)
    const queued = this.queuedMessages.get(chatId) ?? []
    const backgroundTasks = this.getVisibleBackgroundTasks(chat)
    return {
      ...summary,
      messages,
      hasMoreMessages: page.hasMore,
      totalMessages: page.total,
      activeTurn:
        turn && !turn.done
          ? {
              startedAt: turn.startedAt,
              parts: [...turn.parts],
              waitingPermission: turn.waitingPermission,
            }
          : null,
      queuedMessages: queued.map((item) => ({ ...item })),
      backgroundTasks,
    }
  }

  listChatMessagesPage(
    chatId: string,
    systemUser: string,
    options: { beforeId?: string; afterId?: string; limit?: number }
  ): { messages: ChatMessage[]; hasMore: boolean; hasMoreNewer: boolean; total: number } | null {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return null
    const page = this.store.listMessagesPage(chatId, options)
    return {
      messages: page.messages.map((msg) => ({
        ...msg,
        parts: compactChatParts(msg.parts),
      })),
      hasMore: page.hasMore,
      hasMoreNewer: page.hasMoreNewer,
      total: page.total,
    }
  }

  /**
   * Yields progressive NDJSON frames for viewport-aware chat loading so the user
   * receives the first visible messages in <100ms:
   * - `order: 'reverse'` (at bottom): meta -> newest `firstChunkSize` messages -> older chunks.
   * - `order: 'forward'` (browsing history via `anchorId` or `afterId`): meta -> head of new
   *   messages (`firstChunkSize`) first -> remaining newer chunks ascending -> optional small
   *   older context chunk above `anchorId`.
   */
  streamChatLoadFrames(
    chatId: string,
    systemUser: string,
    options: {
      order?: ChatLoadOrder
      anchorId?: string
      afterId?: string
      limit?: number
      firstChunkSize?: number
      chunkSize?: number
    } = {}
  ): Generator<ChatStreamLoadFrame> | null {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return null

    const store = this.store
    const summary = this.toSummary(chat)
    const turn = this.activeTurns.get(chatId)
    const queued = this.queuedMessages.get(chatId) ?? []
    const backgroundTasks = this.getVisibleBackgroundTasks(chat)
    const totalMessages = store.countMessages(chatId)

    const limit = Math.max(1, Math.min(options.limit ?? 30, 200))
    const firstChunkSize = Math.max(1, Math.min(options.firstChunkSize ?? 3, limit))
    const chunkSize = Math.max(1, Math.min(options.chunkSize ?? 6, 50))
    const requestedOrder: ChatLoadOrder = options.order === 'forward' ? 'forward' : 'reverse'
    const anchorId = options.anchorId?.trim() || undefined
    const afterId = options.afterId?.trim() || undefined

    const compact = (msgs: ChatMessage[]): ChatMessage[] =>
      msgs.map((msg) => ({ ...msg, parts: compactChatParts(msg.parts) }))

    const metaBase: Omit<AcpChatDetail, 'messages'> = {
      ...summary,
      hasMoreMessages: false,
      hasMoreNewerMessages: false,
      totalMessages,
      activeTurn:
        turn && !turn.done
          ? {
              startedAt: turn.startedAt,
              parts: [...turn.parts],
              waitingPermission: turn.waitingPermission,
            }
          : null,
      queuedMessages: queued.map((item) => ({ ...item })),
      backgroundTasks,
    }

    return (function* generate(): Generator<ChatStreamLoadFrame> {
      // Forward mode with explicit `afterId` (loading head of new messages after historical cursor).
      if (requestedOrder === 'forward' && afterId) {
        const firstPage = store.listMessagesPage(chatId, { afterId, limit: firstChunkSize })
        if (firstPage.messages.length > 0 || store.hasOlderMessages(chatId, afterId) || store.hasNewerMessages(chatId, afterId)) {
          let hasMoreOlder = true
          let hasMoreNewer = firstPage.hasMoreNewer
          yield {
            type: 'meta',
            chat: { ...metaBase, hasMoreMessages: hasMoreOlder, hasMoreNewerMessages: hasMoreNewer },
            order: 'forward',
            anchorMessageId: anchorId ?? afterId,
          }
          let sent = 0
          let cursor = afterId
          if (firstPage.messages.length > 0) {
            const firstMsgs = compact(firstPage.messages)
            sent += firstMsgs.length
            cursor = firstMsgs[firstMsgs.length - 1]!.id
            yield {
              type: 'chunk',
              direction: 'forward',
              messages: firstMsgs,
              hasMoreMessages: hasMoreOlder,
              hasMoreNewerMessages: hasMoreNewer,
              totalMessages: firstPage.total,
            }
          }
          while (hasMoreNewer && sent < limit) {
            const nextSize = Math.min(chunkSize, limit - sent)
            const nextPage = store.listMessagesPage(chatId, { afterId: cursor, limit: nextSize })
            if (nextPage.messages.length === 0) {
              hasMoreNewer = false
              break
            }
            const msgs = compact(nextPage.messages)
            sent += msgs.length
            cursor = msgs[msgs.length - 1]!.id
            hasMoreNewer = nextPage.hasMoreNewer
            yield {
              type: 'chunk',
              direction: 'forward',
              messages: msgs,
              hasMoreMessages: hasMoreOlder,
              hasMoreNewerMessages: hasMoreNewer,
              totalMessages: nextPage.total,
            }
          }
          yield {
            type: 'done',
            totalMessages,
            hasMoreMessages: hasMoreOlder,
            hasMoreNewerMessages: hasMoreNewer,
          }
          return
        }
      }

      // Forward mode with `anchorId` (re-opening / syncing while reading history at `anchorId`).
      if (requestedOrder === 'forward' && anchorId) {
        const firstPage = store.listMessagesPage(chatId, {
          fromId: anchorId,
          limit: firstChunkSize + 1, // anchor + firstChunkSize head of newer messages
        })
        if (firstPage.messages.length > 0) {
          let hasMoreOlder = firstPage.hasMore
          let hasMoreNewer = firstPage.hasMoreNewer
          yield {
            type: 'meta',
            chat: { ...metaBase, hasMoreMessages: hasMoreOlder, hasMoreNewerMessages: hasMoreNewer },
            order: 'forward',
            anchorMessageId: anchorId,
          }

          const firstMsgs = compact(firstPage.messages)
          let sent = firstMsgs.length
          let newestCursor = firstMsgs[firstMsgs.length - 1]!.id
          const oldestCursor = firstMsgs[0]!.id
          yield {
            type: 'chunk',
            direction: 'forward',
            messages: firstMsgs,
            hasMoreMessages: hasMoreOlder,
            hasMoreNewerMessages: hasMoreNewer,
            totalMessages: firstPage.total,
          }

          // Stream remaining head of newer messages in forward chronological order.
          while (hasMoreNewer && sent < limit) {
            const nextSize = Math.min(chunkSize, limit - sent)
            const nextPage = store.listMessagesPage(chatId, {
              afterId: newestCursor,
              limit: nextSize,
            })
            if (nextPage.messages.length === 0) {
              hasMoreNewer = false
              break
            }
            const msgs = compact(nextPage.messages)
            sent += msgs.length
            newestCursor = msgs[msgs.length - 1]!.id
            hasMoreNewer = nextPage.hasMoreNewer
            yield {
              type: 'chunk',
              direction: 'forward',
              messages: msgs,
              hasMoreMessages: hasMoreOlder,
              hasMoreNewerMessages: hasMoreNewer,
              totalMessages: nextPage.total,
            }
          }

          // Follow up with a small context cushion above anchorId so slight upward scroll is instant.
          if (hasMoreOlder) {
            const contextPage = store.listMessagesPage(chatId, {
              beforeId: oldestCursor,
              limit: 4,
            })
            hasMoreOlder = contextPage.hasMore
            if (contextPage.messages.length > 0) {
              yield {
                type: 'chunk',
                direction: 'reverse',
                messages: compact(contextPage.messages),
                hasMoreMessages: hasMoreOlder,
                hasMoreNewerMessages: hasMoreNewer,
                totalMessages: contextPage.total,
              }
            }
          }

          yield {
            type: 'done',
            totalMessages,
            hasMoreMessages: hasMoreOlder,
            hasMoreNewerMessages: hasMoreNewer,
          }
          return
        }
      }

      // Default / bottom mode (`reverse`): newest messages first, then stream older chunks upward.
      const firstPage = store.listMessagesPage(chatId, { limit: firstChunkSize })
      let hasMoreOlder = firstPage.hasMore
      const hasMoreNewer = false
      yield {
        type: 'meta',
        chat: { ...metaBase, hasMoreMessages: hasMoreOlder, hasMoreNewerMessages: hasMoreNewer },
        order: 'reverse',
        anchorMessageId: null,
      }

      let sent = 0
      let oldestCursor: string | null = null
      if (firstPage.messages.length > 0) {
        const firstMsgs = compact(firstPage.messages)
        sent += firstMsgs.length
        oldestCursor = firstMsgs[0]!.id
        yield {
          type: 'chunk',
          direction: 'reverse',
          messages: firstMsgs,
          hasMoreMessages: hasMoreOlder,
          hasMoreNewerMessages: hasMoreNewer,
          totalMessages: firstPage.total,
        }
      }

      while (hasMoreOlder && oldestCursor && sent < limit) {
        const nextSize = Math.min(chunkSize, limit - sent)
        const nextPage = store.listMessagesPage(chatId, {
          beforeId: oldestCursor,
          limit: nextSize,
        })
        if (nextPage.messages.length === 0) {
          hasMoreOlder = false
          break
        }
        const msgs = compact(nextPage.messages)
        sent += msgs.length
        oldestCursor = msgs[0]!.id
        hasMoreOlder = nextPage.hasMore
        yield {
          type: 'chunk',
          direction: 'reverse',
          messages: msgs,
          hasMoreMessages: hasMoreOlder,
          hasMoreNewerMessages: hasMoreNewer,
          totalMessages: nextPage.total,
        }
      }

      yield {
        type: 'done',
        totalMessages,
        hasMoreMessages: hasMoreOlder,
        hasMoreNewerMessages: hasMoreNewer,
      }
    })()
  }

  getChatProjection(chatId: string, systemUser: string): ChatSessionProjection | null {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return null
    return this.projections.getProjection(chatId, this.activeTurns.get(chatId) ?? null)
  }

  getTurnDiffs(
    chatId: string,
    messageId: string,
    systemUser: string
  ): ChatTurnDiffPayload | null {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return null
    return this.projections.getTurnDiffs(chatId, messageId, this.activeTurns.get(chatId) ?? null)
  }

  getChatSnapshot(chatId: string, systemUser: string): ChatSessionSnapshot | null {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return null
    return buildSessionSnapshot(this.store, this.projections, chat)
  }

  listSharedTasks(chatId: string, systemUser: string) {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return null
    return this.sharedTasks.listTasks(chatId)
  }

  createSharedTask(
    chatId: string,
    systemUser: string,
    input: Omit<CreateSharedTaskInput, 'chatId'>
  ) {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return null
    return this.sharedTasks.createTask({ ...input, chatId })
  }

  updateSharedTask(
    chatId: string,
    taskId: string,
    systemUser: string,
    patch: UpdateSharedTaskInput
  ) {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return null
    return this.sharedTasks.updateTask(chatId, taskId, patch)
  }

  deleteSharedTask(chatId: string, taskId: string, systemUser: string): boolean | null {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return null
    return this.sharedTasks.deleteTask(chatId, taskId)
  }

  listAutomations(systemUser: string) {
    return this.automations.listAutomations(systemUser)
  }

  createAutomation(input: CreateAutomationInput) {
    return this.automations.createAutomation(input)
  }

  updateAutomation(id: string, systemUser: string, patch: UpdateAutomationInput) {
    return this.automations.updateAutomation(id, systemUser, patch)
  }

  deleteAutomation(id: string, systemUser: string) {
    return this.automations.deleteAutomation(id, systemUser)
  }

  runAutomationNow(id: string, systemUser: string) {
    return this.automations.runNow(id, systemUser, 'manual')
  }

  listAutomationRuns(id: string, systemUser: string) {
    return this.automations.listRuns(id, systemUser)
  }

  createChat(input: {
    systemUser: string
    slot?: string | null
    agentId: string
    cwd: string
    title?: string
    acpSessionId?: string | null
  }): AcpChatSummary {
    const spec = this.specs.get(input.agentId)
    if (!spec) {
      throw new AcpAgentError(`Unknown ACP agent: ${input.agentId}`)
    }
    const cached = this.cachedAgentOptions.get(`${input.systemUser}\u0000${spec.id}`)
    const defaultModes = spec.id === 'dsh' ? buildDshModesState() : undefined
    const stored = this.store.createChat({
      systemUser: input.systemUser,
      slot: input.slot ?? null,
      agentId: spec.id,
      cwd: input.cwd,
      title: input.title,
      acpSessionId: input.acpSessionId ?? null,
      modeId: defaultModes?.current ?? null,
      configOptions: cached?.configOptions,
      modes: cached?.modes ?? defaultModes,
    })
    return this.toSummary(stored)
  }

  async updateChat(
    chatId: string,
    systemUser: string,
    patch: {
      title?: string
      pinned?: boolean
      archived?: boolean
      modeId?: string
      configOption?: { id: string; value: string | boolean }
    }
  ): Promise<AcpChatSummary | null> {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return null

    let updatedConfigOptions = chat.configOptions
    let updatedModes = chat.modes
    let nextModeId = patch.modeId ?? chat.modeId
    const isConfigChange = patch.modeId !== undefined || patch.configOption !== undefined
    const activeTurn = this.activeTurns.get(chatId)

    if (isConfigChange && activeTurn && !activeTurn.done) {
      // Mid-turn model/effort/mode switch: persist desired choice immediately and
      // flush it to the ACP session right before the next turn runs.
      const pending = this.pendingConfigPatches.get(chatId) ?? {
        configOptions: new Map<string, string | boolean>(),
      }
      if (patch.modeId !== undefined) {
        pending.modeId = patch.modeId
        if (updatedModes) {
          updatedModes = { ...updatedModes, current: patch.modeId }
        }
        updatedConfigOptions = updatedConfigOptions.map((opt) =>
          opt.type === 'select' && (opt.category === 'mode' || opt.id === 'mode')
            ? { ...opt, currentValue: patch.modeId! }
            : opt
        )
      }
      if (patch.configOption !== undefined) {
        pending.configOptions.set(patch.configOption.id, patch.configOption.value)
        updatedConfigOptions = updatedConfigOptions.map((opt) => {
          if (opt.id !== patch.configOption!.id) return opt
          return opt.type === 'boolean'
            ? { ...opt, currentValue: Boolean(patch.configOption!.value) }
            : { ...opt, currentValue: String(patch.configOption!.value) }
        })
        if (
          updatedModes &&
          (patch.configOption.id === 'mode' || patch.configOption.id === updatedModes.optionId)
        ) {
          const nextMode = String(patch.configOption.value)
          updatedModes = { ...updatedModes, current: nextMode }
          nextModeId = nextMode
        }
      }
      this.pendingConfigPatches.set(chatId, pending)
      activeTurn.emit({ type: 'config', config: updatedConfigOptions, modes: updatedModes })
    } else if (
      isConfigChange &&
      chat.agentId === 'dsh' &&
      !chat.acpSessionId &&
      patch.modeId !== undefined &&
      patch.configOption === undefined &&
      isDshPermissionMode(patch.modeId)
    ) {
      // Pre-session dsh permission switch: store the chosen mode so the first
      // message opens directly on that DSH_PERMISSION_MODE process pool.
      updatedModes = buildDshModesState(patch.modeId)
      nextModeId = updatedModes.current
      this.pendingConfigPatches.delete(chatId)
    } else if (isConfigChange) {
      const effectiveMode =
        chat.agentId === 'dsh' && patch.modeId !== undefined && !chat.acpSessionId
          ? patch.modeId
          : chat.modeId
      const proc = this.findProcessForChat(chat) ?? this.getOrCreateProcess(systemUser, chat.agentId, effectiveMode)
      const opened = await proc.openSession(chat.cwd, chat.acpSessionId)
      if (opened.sessionId !== chat.acpSessionId) {
        this.store.updateChat(chatId, { acpSessionId: opened.sessionId, touchUpdatedAt: false })
      }
      if (opened.reloaded) {
        await this.reapplySavedOptions(
          proc,
          opened.sessionId,
          opened.session,
          chat.configOptions,
          chat.modeId
        )
      }
      if (patch.modeId !== undefined) {
        updatedModes = await proc.setMode(opened.sessionId, patch.modeId)
        nextModeId = updatedModes?.current ?? patch.modeId
        updatedConfigOptions = opened.session.configOptions
      }
      if (patch.configOption !== undefined) {
        const res = await proc.setConfigOption(
          opened.sessionId,
          patch.configOption.id,
          patch.configOption.value
        )
        updatedConfigOptions = res.configOptions
        updatedModes = res.modes
        if (updatedModes?.current) nextModeId = updatedModes.current
      }
      this.pendingConfigPatches.delete(chatId)
    }

    const hasManualTitle = patch.title !== undefined && patch.title.trim().length > 0
    const updated = this.store.updateChat(chatId, {
      title: patch.title,
      titleLocked: hasManualTitle ? true : undefined,
      pinned: patch.pinned,
      archived: patch.archived,
      modeId: nextModeId,
      configOptions: updatedConfigOptions,
      modes: updatedModes,
      touchUpdatedAt: isConfigChange,
    })
    if (patch.archived === true && updated?.acpSessionId) {
      const proc = this.findProcessForChat(updated)
      if (proc?.running) {
        await proc.closeSession(updated.acpSessionId)
      }
    }
    return updated ? this.toSummary(updated) : null
  }

  deleteChat(chatId: string, systemUser: string): boolean {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return false
    this.queuedMessages.delete(chatId)
    this.pendingConfigPatches.delete(chatId)
    this.stopTurn(chatId, systemUser)
    if (chat.acpSessionId) {
      const proc = this.findProcessForChat(chat)
      if (proc?.running) {
        void proc.closeSession(chat.acpSessionId)
      }
    }
    return this.store.deleteChat(chatId)
  }

  async forkChat(chatId: string, systemUser: string): Promise<AcpChatSummary | null> {
    const source = this.store.getChat(chatId)
    if (!source || source.systemUser !== systemUser) return null

    let forkedAcpSessionId: string | null = null
    if (source.acpSessionId) {
      const proc = this.findProcessForChat(source)
      if (proc?.running) {
        forkedAcpSessionId = await proc.forkSession(source.acpSessionId, source.cwd)
      }
    }

    const created = this.store.createChat({
      systemUser: source.systemUser,
      slot: source.slot,
      agentId: source.agentId,
      cwd: source.cwd,
      title: `${source.title} (分支)`,
      acpSessionId: forkedAcpSessionId,
      modeId: source.modeId,
      configOptions: source.configOptions,
      modes: source.modes,
    })
    this.store.copyMessages(source.id, created.id)
    return this.toSummary(created)
  }

  async resetContext(
    chatId: string,
    systemUser: string
  ): Promise<{ chat: AcpChatSummary; systemMessage: ChatMessage } | null> {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return null

    this.queuedMessages.delete(chatId)
    if (this.activeTurns.has(chatId)) {
      this.stopTurn(chatId, systemUser)
    }

    if (chat.acpSessionId) {
      const proc = this.findProcessForChat(chat)
      if (proc?.running) {
        await proc.closeSession(chat.acpSessionId)
      }
    }

    this.store.updateChat(chatId, {
      acpSessionId: null,
      touchUpdatedAt: true,
    })

    const notice = '上下文已清空，下一条消息将开启全新 ACP 上下文。'
    const systemMessage = this.store.appendMessage({
      chatId,
      role: 'system',
      content: notice,
      parts: [{ type: 'text', id: `sys-reset-${Date.now()}`, text: notice }],
    })

    return {
      chat: this.toSummary(this.store.getChat(chatId)!),
      systemMessage,
    }
  }

  async listResumableSessions(
    chatId: string,
    systemUser: string,
    options?: { allCwds?: boolean }
  ): Promise<AcpRemoteSession[] | null> {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return null

    const allChats = this.store
      .listChats({ systemUser, includeArchived: true })
      .filter((c) => c.agentId === chat.agentId)
    const chatByAcpId = new Map<string, StoredAcpChat>()
    for (const c of allChats) {
      if (c.acpSessionId && !chatByAcpId.has(c.acpSessionId)) {
        chatByAcpId.set(c.acpSessionId, c)
      }
    }

    let remoteSessions: AcpRemoteSession[] = []
    try {
      const proc = this.findProcessForChat(chat) ?? this.getOrCreateProcess(systemUser, chat.agentId, chat.modeId)
      remoteSessions = await proc.listSessions(options?.allCwds ? undefined : chat.cwd)
    } catch {
      remoteSessions = []
    }

    const merged: AcpRemoteSession[] = []
    const seenChatIds = new Set<string>([chatId])
    const seenSessionIds = new Set<string>()
    if (chat.acpSessionId) seenSessionIds.add(chat.acpSessionId)

    for (const remote of remoteSessions) {
      if (seenSessionIds.has(remote.sessionId)) continue
      const existing = chatByAcpId.get(remote.sessionId)
      if (existing?.id === chatId) continue
      seenSessionIds.add(remote.sessionId)
      if (existing) seenChatIds.add(existing.id)
      merged.push({
        sessionId: remote.sessionId,
        cwd: remote.cwd || existing?.cwd || chat.cwd,
        title: existing?.title || remote.title,
        updatedAt: remote.updatedAt || existing?.updatedAt,
        existingChatId: existing?.id,
        archived: existing?.archived,
      })
    }

    for (const local of allChats) {
      if (seenChatIds.has(local.id)) continue
      if (!options?.allCwds && local.cwd !== chat.cwd) continue
      if (!local.acpSessionId && !this.store.hasMessages(local.id)) continue
      seenChatIds.add(local.id)
      merged.push({
        sessionId: local.acpSessionId || local.id,
        cwd: local.cwd,
        title: local.title || '未命名会话',
        updatedAt: local.updatedAt,
        existingChatId: local.id,
        archived: local.archived,
      })
    }

    merged.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
    return merged
  }

  async resumeSession(
    chatId: string,
    systemUser: string,
    input: {
      sessionId?: string
      targetChatId?: string
      title?: string
      cwd?: string
    }
  ): Promise<{ chat: AcpChatSummary; detail: AcpChatDetail; switched: boolean } | null> {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return null

    // 1. Check if resuming an existing Agentboard chat (directly by targetChatId or via acpSessionId)
    let existing: StoredAcpChat | null = null
    if (input.targetChatId) {
      const candidate = this.store.getChat(input.targetChatId)
      if (candidate && candidate.systemUser === systemUser) {
        existing = candidate
      }
    }
    if (!existing && input.sessionId) {
      const allChats = this.store.listChats({ systemUser, includeArchived: true })
      existing =
        allChats.find(
          (c) => c.agentId === chat.agentId && c.acpSessionId === input.sessionId
        ) ?? null
    }

    if (existing) {
      if (existing.archived) {
        this.store.updateChat(existing.id, { archived: false, touchUpdatedAt: true })
      }
      const detail = this.getChatDetail(existing.id, systemUser, { limit: 30 })!
      const summary = this.toSummary(this.store.getChat(existing.id)!)
      return {
        chat: summary,
        detail,
        switched: existing.id !== chatId,
      }
    }

    // 2. Resume a native ACP session by sessionId
    const sessionId = input.sessionId?.trim()
    if (!sessionId) {
      throw new AcpAgentError('请提供要恢复的会话 ID')
    }
    const targetCwd = input.cwd?.trim() || chat.cwd
    const proc = this.findProcessForChat(chat) ?? this.getOrCreateProcess(systemUser, chat.agentId, chat.modeId)
    const opened = await proc.openSession(targetCwd, sessionId, { captureHistory: true })
    if (opened.contextLost || opened.sessionId !== sessionId) {
      throw new AcpAgentError('无法加载该历史会话，请确认该会话仍存在')
    }

    const canReuseCurrent = !this.store.hasMessages(chatId) && !this.activeTurns.has(chatId)
    const resolvedTitle =
      input.title?.trim() ||
      (opened.historyMessages?.find((m) => m.role === 'user')?.content
        ? deriveAutoTitle(opened.historyMessages.find((m) => m.role === 'user')!.content)
        : `恢复会话 ${sessionId.slice(0, 8)}`)

    let targetId: string
    if (canReuseCurrent) {
      targetId = chatId
      this.store.updateChat(chatId, {
        acpSessionId: sessionId,
        cwd: targetCwd,
        title: resolvedTitle,
        archived: false,
        configOptions: opened.session.configOptions,
        modes: opened.session.modes,
        modeId: opened.session.modes?.current ?? chat.modeId,
        touchUpdatedAt: true,
      })
    } else {
      const created = this.store.createChat({
        systemUser: chat.systemUser,
        slot: chat.slot,
        agentId: chat.agentId,
        cwd: targetCwd,
        title: resolvedTitle,
        acpSessionId: sessionId,
        configOptions: opened.session.configOptions,
        modes: opened.session.modes,
        modeId: opened.session.modes?.current ?? chat.modeId,
      })
      targetId = created.id
    }

    if (opened.historyMessages && opened.historyMessages.length > 0) {
      for (const msg of opened.historyMessages) {
        this.store.appendMessage({
          chatId: targetId,
          role: msg.role,
          content: msg.content,
          parts: msg.parts,
        })
      }
    }

    const detail = this.getChatDetail(targetId, systemUser, { limit: 30 })!
    const summary = this.toSummary(this.store.getChat(targetId)!)
    return {
      chat: summary,
      detail,
      switched: targetId !== chatId,
    }
  }

  /**
   * Sends once per `clientMessageId`. A browser resends a POST by itself when the
   * connection drops before the answer, so a repeat gets the first one's result.
   */
  sendMessage(chatId: string, systemUser: string, input: SendMessageInput): Promise<SendMessageResult> {
    if (!input.clientMessageId) return this.acceptMessage(chatId, systemUser, input)
    const key = `${systemUser}\n${chatId}\n${input.clientMessageId}`
    const earlier = this.recentSends.get(key)
    if (earlier) {
      logger.info('acp_duplicate_send_ignored', { chatId, clientMessageId: input.clientMessageId })
      return earlier
    }
    const result = this.acceptMessage(chatId, systemUser, input)
    this.recentSends.set(key, result)
    // A refused message may be sent again.
    result.catch(() => this.recentSends.delete(key))
    if (this.recentSends.size > MAX_RECENT_SENDS) {
      this.recentSends.delete(this.recentSends.keys().next().value!)
    }
    return result
  }

  private async acceptMessage(
    chatId: string,
    systemUser: string,
    input: SendMessageInput
  ): Promise<SendMessageResult> {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) {
      throw new AcpAgentError('Chat not found')
    }

    const trimmed = input.text.trim()
    const attachments = input.attachments ?? []
    if (!trimmed && attachments.length === 0) {
      throw new AcpAgentError('Message cannot be empty')
    }

    const activeTurn = this.activeTurns.get(chatId)
    if (activeTurn && !activeTurn.done) {
      let shouldCancelAndDrain = false
      if (input.mode !== 'queue') {
        const steered = await this.trySteerActiveTurn(chat, activeTurn, trimmed, attachments)
        if (steered.status === 'steered') {
          return {
            steered: true,
            previousMessage: steered.previousMessage,
            userMessage: steered.userMessage,
            queued: false,
            queuedMessages: this.getQueuedMessages(chatId),
            chat: steered.chat,
          }
        }
        if (steered.status === 'start_fresh') {
          const latestChat = this.store.getChat(chatId) ?? chat
          const { userMessage, chat: updatedChat } = this.startUserTurn(
            latestChat,
            trimmed,
            attachments
          )
          return {
            userMessage,
            queued: false,
            queuedMessages: this.getQueuedMessages(chatId),
            chat: updatedChat,
          }
        }
        if (steered.status === 'cancel_and_drain') {
          shouldCancelAndDrain = true
        }
      }

      const queuedMessage: QueuedChatMessage = {
        id: crypto.randomUUID(),
        text: trimmed,
        attachments: attachments.length > 0 ? attachments : undefined,
        createdAt: new Date().toISOString(),
      }
      const queue = this.queuedMessages.get(chatId) ?? []
      if (input.mode === 'interrupt' || shouldCancelAndDrain) {
        queue.unshift(queuedMessage)
      } else {
        queue.push(queuedMessage)
      }
      this.queuedMessages.set(chatId, queue)
      const snapshot = queue.map((item) => ({ ...item }))
      const currentTurn = this.activeTurns.get(chatId)
      if (currentTurn && !currentTurn.done) {
        currentTurn.emit({ type: 'queue_update', queued: snapshot })
        if (shouldCancelAndDrain) {
          this.cancelActiveTurn(this.store.getChat(chatId) ?? chat, currentTurn, {
            drainOnCancel: true,
          })
        }
      } else {
        // Turn finished while we attempted to steer; drain the item we just queued.
        const drained = queue.shift()
        if (queue.length === 0) this.queuedMessages.delete(chatId)
        else this.queuedMessages.set(chatId, queue)
        if (drained) {
          const latestChat = this.store.getChat(chatId) ?? chat
          const { userMessage, chat: updatedChat } = this.startUserTurn(
            latestChat,
            drained.text,
            drained.attachments ?? []
          )
          return {
            userMessage,
            queued: false,
            queuedMessages: this.getQueuedMessages(chatId),
            chat: updatedChat,
          }
        }
      }

      return {
        queued: true,
        queuedMessage,
        queuedMessages: snapshot,
        chat: this.toSummary(this.store.getChat(chatId)!),
      }
    }

    const { userMessage, chat: updatedChat } = this.startUserTurn(chat, trimmed, attachments)
    return {
      userMessage,
      queued: false,
      queuedMessages: this.getQueuedMessages(chatId),
      chat: updatedChat,
    }
  }

  getQueuedMessages(chatId: string): QueuedChatMessage[] {
    return (this.queuedMessages.get(chatId) ?? []).map((item) => ({ ...item }))
  }

  removeQueuedMessage(
    chatId: string,
    systemUser: string,
    queuedId: string
  ): { queuedMessages: QueuedChatMessage[] } | null {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return null
    const queue = this.queuedMessages.get(chatId) ?? []
    const next = queue.filter((item) => item.id !== queuedId)
    if (next.length === 0) {
      this.queuedMessages.delete(chatId)
    } else {
      this.queuedMessages.set(chatId, next)
    }
    const snapshot = next.map((item) => ({ ...item }))
    const activeTurn = this.activeTurns.get(chatId)
    if (activeTurn && !activeTurn.done) {
      activeTurn.emit({ type: 'queue_update', queued: snapshot })
    }
    return { queuedMessages: snapshot }
  }

  async promoteQueuedMessage(
    chatId: string,
    systemUser: string,
    queuedId: string
  ): Promise<{
    started: boolean
    steered?: boolean
    previousMessage?: ChatMessage
    userMessage?: ChatMessage
    queuedMessages: QueuedChatMessage[]
    chat: AcpChatSummary
  } | null> {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return null
    const queue = this.queuedMessages.get(chatId) ?? []
    const idx = queue.findIndex((item) => item.id === queuedId)
    if (idx < 0) {
      return {
        started: false,
        queuedMessages: queue.map((item) => ({ ...item })),
        chat: this.toSummary(chat),
      }
    }
    const [target] = queue.splice(idx, 1)
    if (!target) {
      return {
        started: false,
        queuedMessages: queue.map((item) => ({ ...item })),
        chat: this.toSummary(chat),
      }
    }
    if (queue.length === 0) {
      this.queuedMessages.delete(chatId)
    } else {
      this.queuedMessages.set(chatId, queue)
    }

    const activeTurn = this.activeTurns.get(chatId)
    if (activeTurn && !activeTurn.done) {
      const steered = await this.trySteerActiveTurn(
        chat,
        activeTurn,
        target.text,
        target.attachments ?? []
      )
      if (steered.status === 'steered') {
        return {
          started: true,
          steered: true,
          previousMessage: steered.previousMessage,
          userMessage: steered.userMessage,
          queuedMessages: this.getQueuedMessages(chatId),
          chat: steered.chat,
        }
      }
      if (steered.status === 'start_fresh') {
        const latestChat = this.store.getChat(chatId) ?? chat
        const { userMessage, chat: updatedChat } = this.startUserTurn(
          latestChat,
          target.text,
          target.attachments ?? []
        )
        return {
          started: true,
          userMessage,
          queuedMessages: this.getQueuedMessages(chatId),
          chat: updatedChat,
        }
      }

      // Cannot steer natively (e.g. dsh / standard ACP v1 single-inflight prompt):
      // when cancel_and_drain is supported on a live session, place target at the
      // front and issue session/cancel with drainOnCancel so dsh immediately starts it.
      const currentTurn = this.activeTurns.get(chatId)
      if (!currentTurn || currentTurn.done) {
        const latestChat = this.store.getChat(chatId) ?? chat
        const { userMessage, chat: updatedChat } = this.startUserTurn(
          latestChat,
          target.text,
          target.attachments ?? []
        )
        return {
          started: true,
          userMessage,
          queuedMessages: this.getQueuedMessages(chatId),
          chat: updatedChat,
        }
      }
      const latestQueue = this.queuedMessages.get(chatId) ?? []
      latestQueue.unshift(target)
      this.queuedMessages.set(chatId, latestQueue)
      const snapshot = latestQueue.map((item) => ({ ...item }))
      currentTurn.emit({ type: 'queue_update', queued: snapshot })
      if (steered.status === 'cancel_and_drain') {
        this.cancelActiveTurn(this.store.getChat(chatId) ?? chat, currentTurn, {
          drainOnCancel: true,
        })
        return {
          started: true,
          steered: false,
          queuedMessages: snapshot,
          chat: this.toSummary(this.store.getChat(chatId)!),
        }
      }
      return {
        started: false,
        steered: false,
        queuedMessages: snapshot,
        chat: this.toSummary(this.store.getChat(chatId)!),
      }
    }

    const { userMessage, chat: updatedChat } = this.startUserTurn(
      chat,
      target.text,
      target.attachments ?? []
    )
    return {
      started: true,
      userMessage,
      queuedMessages: this.getQueuedMessages(chatId),
      chat: updatedChat,
    }
  }

  private async trySteerActiveTurn(
    chat: StoredAcpChat,
    activeTurn: ActiveTurn,
    text: string,
    attachments: ChatAttachment[]
  ): Promise<
    | {
        status: 'steered'
        userMessage: ChatMessage
        previousMessage?: ChatMessage
        chat: AcpChatSummary
      }
    | { status: 'start_fresh' }
    | { status: 'cancel_and_drain' }
    | { status: 'queue' }
  > {
    if (activeTurn.cancelled || activeTurn.done) {
      return { status: 'queue' }
    }

    // Autonomous background wake-up has no open session/prompt RPC: hand off
    // its output cleanly and start a fresh user turn without cancelling anything.
    if (activeTurn.autonomous) {
      await this.skipOpenQuestions(activeTurn)
      const existingTimer = this.autonomousTurnTimers.get(chat.id)
      if (existingTimer) {
        clearTimeout(existingTimer)
        this.autonomousTurnTimers.delete(chat.id)
      }
      const latestChat = this.store.getChat(chat.id) ?? chat
      const { turn: nextTurn, previousMessage, userMessage } = this.handOffTurn(
        latestChat,
        activeTurn,
        null,
        text,
        attachments,
        { stopReason: 'autonomous' }
      )
      void this.runTurn(latestChat, nextTurn, text, attachments)
      return {
        status: 'steered',
        previousMessage,
        userMessage,
        chat: this.toSummary(this.store.getChat(chat.id)!),
      }
    }

    const latestChat = this.store.getChat(chat.id) ?? chat
    const acpSessionId = latestChat.acpSessionId
    if (!acpSessionId) {
      return { status: 'queue' }
    }
    const proc = this.findProcessForChat(latestChat)
    if (!proc || !proc.running) {
      return { status: 'queue' }
    }
    const session = proc.getSession(acpSessionId)
    if (!session || session.turn !== activeTurn) {
      return { status: 'queue' }
    }

    const steeringMode = proc.steeringMode
    if (steeringMode === 'none') {
      // Standard ACP v1 agents like `dsh --profile acp` enforce a single in-flight
      // session/prompt and omit `_session/steering`; cancel the active prompt and
      // immediately drain the inserted message on the same session once settled.
      return { status: 'cancel_and_drain' }
    }
    if (steeringMode === 'concurrent_prompt' && activeTurn.waitingPermission) {
      return { status: 'queue' }
    }

    const blocks = await buildPromptBlocks(text, attachments, {
      supportsImage: proc.supportsImagePrompt,
      isLocal: proc.isLocalProcess,
      resolveSessionSnapshot: (targetChatId) =>
        this.getChatSnapshot(targetChatId, chat.systemUser),
    })

    // Re-check turn state after building prompt blocks.
    const currentTurn = this.activeTurns.get(chat.id)
    if (!currentTurn || currentTurn.done) {
      return { status: 'start_fresh' }
    }
    if (currentTurn !== activeTurn || activeTurn.cancelled) {
      return { status: 'queue' }
    }

    if (steeringMode === 'protocol') {
      await this.skipOpenQuestions(activeTurn)
      const outcome = await proc.steer(acpSessionId, blocks)
      const postTurn = this.activeTurns.get(chat.id)
      if (outcome === 'prompt_required') {
        if (!postTurn || postTurn.done) return { status: 'start_fresh' }
        return { status: 'queue' }
      }
      if (outcome !== 'injected') {
        return { status: 'queue' }
      }
      if (!postTurn || postTurn.done) {
        // Turn settled right as steer returned injected; fall back to normal turn.
        return { status: 'start_fresh' }
      }
      const postChat = this.store.getChat(chat.id) ?? latestChat
      const { previousMessage, userMessage } = this.handOffTurn(
        postChat,
        postTurn,
        session,
        text,
        attachments,
        { stopReason: 'steered', updateTurnRef: true, proc, acpSessionId }
      )
      return {
        status: 'steered',
        previousMessage,
        userMessage,
        chat: this.toSummary(this.store.getChat(chat.id) ?? postChat),
      }
    }

    // concurrent_prompt (Antigravity `agy acp`): send a second `session/prompt`
    // directly while keeping running commands and subagents undisturbed.
    if (activeTurn.waitingPermission || session.turn !== activeTurn) {
      return { status: 'queue' }
    }
    const postChat = this.store.getChat(chat.id) ?? latestChat
    const { turn: nextTurn, previousMessage, userMessage } = this.handOffTurn(
      postChat,
      activeTurn,
      session,
      text,
      attachments,
      { stopReason: 'steered', updateTurnRef: false, proc, acpSessionId }
    )
    void this.runTurn(postChat, nextTurn, text, attachments, {
      prebuiltBlocks: blocks,
      preboundSessionId: acpSessionId,
    })
    return {
      status: 'steered',
      previousMessage,
      userMessage,
      chat: this.toSummary(this.store.getChat(chat.id) ?? postChat),
    }
  }

  /**
   * A message written while a question is open takes the place of a choice: the question
   * is skipped, or the agent would hold the message back until it is answered.
   */
  private async skipOpenQuestions(turn: ActiveTurn): Promise<void> {
    if (!turn.waitingQuestion) return
    turn.skipQuestions()
    // The skip leaves for the agent before the message does.
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  /** Status and alert when the agent asks for a permission or puts a question. */
  private alertWhenAsked(turn: ActiveTurn, chat: StoredAcpChat): void {
    turn.onAskPermission = (title) => {
      const latestChat = this.store.getChat(chat.id) ?? chat
      this.emitChatStatus(chat.id, latestChat)
      this.onNotify?.({
        kind: 'permission',
        chatId: chat.id,
        systemUser: latestChat.systemUser,
        slot: latestChat.slot,
        title: latestChat.title,
        body: title,
      })
    }
  }

  private handOffTurn(
    chat: StoredAcpChat,
    fromTurn: ActiveTurn,
    session: LiveAcpSession | null,
    userText: string,
    attachments: ChatAttachment[],
    options: {
      stopReason: string
      updateTurnRef?: boolean
      proc?: AcpProcess
      acpSessionId?: string
    }
  ): { turn: ActiveTurn; previousMessage?: ChatMessage; userMessage: ChatMessage } {
    const nextTurn = new ActiveTurn(chat.id)
    this.alertWhenAsked(nextTurn, chat)

    const { settledParts, plainText, seconds } = fromTurn.handOffTo(nextTurn)
    let previousMessage: ChatMessage | undefined
    if (settledParts.length > 0 || plainText.length > 0) {
      const modelOpt = session?.configOptions.find(
        (o) => o.type === 'select' && (o.category === 'model' || o.id === 'model')
      )
      previousMessage = this.store.appendMessage({
        chatId: chat.id,
        role: 'assistant',
        content: plainText,
        parts: settledParts,
        meta: {
          seconds,
          stopReason: options.stopReason,
          model: modelOpt?.type === 'select' ? modelOpt.currentValue : undefined,
          mode: session?.modes?.current,
        },
      })
    }

    const userMessage = this.store.appendMessage({
      chatId: chat.id,
      role: 'user',
      content: userText,
      parts: userText ? [{ type: 'text', id: 'user-1', text: userText }] : [],
      attachments: attachments.length > 0 ? attachments : undefined,
    })

    this.activeTurns.set(chat.id, nextTurn)
    if (options.updateTurnRef) {
      const ref = this.activeTurnRefs.get(chat.id)
      if (ref && ref.current === fromTurn) {
        ref.current = nextTurn
      }
    }
    if (options.proc && options.acpSessionId) {
      options.proc.rebindTurn(options.acpSessionId, fromTurn, nextTurn)
    }

    fromTurn.finishHandoff(previousMessage, {
      nextUserMessage: userMessage,
      queuedMessages: this.getQueuedMessages(chat.id),
    })

    return { turn: nextTurn, previousMessage, userMessage }
  }

  private startUserTurn(
    chat: StoredAcpChat,
    text: string,
    attachments: ChatAttachment[]
  ): { userMessage: ChatMessage; turn: ActiveTurn; chat: AcpChatSummary } {
    const shouldAutoTitle =
      !this.store.hasMessages(chat.id) &&
      (chat.title === '新聊天' || chat.title === 'New chat' || chat.title === '')

    const userMessage = this.store.appendMessage({
      chatId: chat.id,
      role: 'user',
      content: text,
      parts: text ? [{ type: 'text', id: 'user-1', text }] : [],
      attachments: attachments.length > 0 ? attachments : undefined,
    })

    if (shouldAutoTitle && text) {
      this.store.updateChat(chat.id, { title: deriveAutoTitle(text), touchUpdatedAt: false })
    }

    const turn = new ActiveTurn(chat.id)
    this.activeTurns.set(chat.id, turn)

    const currentChat = this.store.getChat(chat.id)!
    this.emitChatStatus(chat.id, currentChat)
    this.alertWhenAsked(turn, currentChat)

    void this.runTurn(currentChat, turn, text, attachments)
    return {
      userMessage,
      turn,
      chat: this.toSummary(currentChat),
    }
  }

  private cancelActiveTurn(
    chat: StoredAcpChat,
    turn: ActiveTurn,
    options?: { drainOnCancel?: boolean }
  ): void {
    turn.drainOnCancel = Boolean(options?.drainOnCancel)
    turn.cancelled = true
    turn.cancelAllQuestions()
    const latestChat = this.store.getChat(chat.id)
    const acpSessionId = latestChat?.acpSessionId ?? chat.acpSessionId
    if (acpSessionId) {
      const proc = this.findProcessForChat(latestChat ?? chat)
      proc?.cancel(acpSessionId, turn)
    }
  }

  subscribeStream(chatId: string, systemUser: string, listener: StreamListener): (() => void) | null {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return null
    const turn = this.activeTurns.get(chatId)
    if (!turn) return null
    return turn.subscribe(listener)
  }

  answerPermission(
    chatId: string,
    systemUser: string,
    requestId: string,
    optionId: string | null
  ): boolean {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return false
    const turn = this.activeTurns.get(chatId)
    if (!turn) return false
    const answered = turn.answerPermission(requestId, optionId)
    if (answered) {
      this.emitChatStatus(chatId, chat)
    }
    return answered
  }

  answerQuestion(
    chatId: string,
    systemUser: string,
    requestId: string,
    answers: ChatQuestionAnswers | null
  ): 'ok' | 'not_found' | 'invalid' {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return 'not_found'
    const outcome = this.activeTurns.get(chatId)?.answerQuestion(requestId, answers) ?? 'not_found'
    if (outcome === 'ok') this.emitChatStatus(chatId, chat)
    return outcome
  }

  stopTurn(chatId: string, systemUser: string): boolean {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return false
    const turn = this.activeTurns.get(chatId)
    if (!turn) return false
    this.cancelActiveTurn(chat, turn)
    return true
  }

  listBackgroundTasks(chatId: string, systemUser: string): ChatBackgroundTask[] | null {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return null
    return this.getVisibleBackgroundTasks(chat)
  }

  async getBackgroundTaskOutput(
    chatId: string,
    systemUser: string,
    taskId: string
  ): Promise<{
    task: ChatBackgroundTask
    output: string
    truncated: boolean
    source: 'file' | 'stream' | 'summary'
    messages?: ChatMessage[]
    activeParts?: ChatPart[]
  } | null> {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser || !chat.acpSessionId) return null
    const proc = this.findProcessForChat(chat)
    if (!proc) return null
    const tasks = proc.getSessionTasks(chat.acpSessionId)
    const task = tasks.find((t) => t.id === taskId)
    if (!task) return null

    if (task.kind === 'subagent') {
      const transcript = proc.getSubagentTranscript(chat.acpSessionId, taskId)
      let messages = transcript?.messages ?? []
      const activeParts = transcript?.activeParts ?? []
      const hasAssistantHistory =
        messages.some((m) => m.role === 'assistant') || activeParts.length > 0
      if (!hasAssistantHistory && chat.agentId === 'claude') {
        const diskMessages = await readClaudeSubagentTranscript(chat.cwd, chat.acpSessionId, taskId)
        if (diskMessages && diskMessages.length > 0) {
          messages = diskMessages
        }
      }
      const logBuffer = proc.getTaskLogBuffer(chat.acpSessionId, taskId)
      return {
        task,
        output: logBuffer || task.summary || task.previewText || '',
        truncated: false,
        source: messages.length > 0 || activeParts.length > 0 || logBuffer ? 'stream' : 'summary',
        messages,
        activeParts,
      }
    }

    if (task.outputFilePath) {
      const fileTail = await readTaskOutputTail(task.outputFilePath, chat.cwd)
      if (fileTail !== null) {
        return {
          task,
          output: fileTail.output,
          truncated: fileTail.truncated,
          source: 'file',
        }
      }
    }

    const logBuffer = proc.getTaskLogBuffer(chat.acpSessionId, taskId)
    if (logBuffer) {
      return {
        task,
        output: logBuffer,
        truncated: false,
        source: 'stream',
      }
    }

    return {
      task,
      output: task.summary || task.previewText || '',
      truncated: false,
      source: 'summary',
    }
  }

  async stopBackgroundTask(
    chatId: string,
    systemUser: string,
    taskId: string
  ): Promise<{ stopped: boolean; tasks: ChatBackgroundTask[] } | null> {
    const chat = this.store.getChat(chatId)
    if (!chat || chat.systemUser !== systemUser) return null
    if (!chat.acpSessionId) {
      return { stopped: false, tasks: [] }
    }
    const proc = this.findProcessForChat(chat)
    if (!proc || !proc.running) {
      return { stopped: false, tasks: [] }
    }
    const stopped = await proc.stopBackgroundTask(chat.acpSessionId, taskId)
    this.emitChatStatus(chatId, chat)
    return {
      stopped,
      tasks: this.getVisibleBackgroundTasks(chat),
    }
  }

  /** The chat when it belongs to `systemUser`. */
  getOwnedChat(chatId: string, systemUser: string): StoredAcpChat | null {
    const chat = this.store.getChat(chatId)
    return chat && chat.systemUser === systemUser ? chat : null
  }

  hasActiveTurn(chatId: string): boolean {
    const turn = this.activeTurns.get(chatId)
    return Boolean(turn && !turn.done)
  }

  chatProcess(chat: StoredAcpChat): AcpProcess {
    return this.findProcessForChat(chat) ?? this.getOrCreateProcess(chat.systemUser, chat.agentId, chat.modeId)
  }

  chatSummary(chat: StoredAcpChat): AcpChatSummary {
    return this.toSummary(chat)
  }

  /**
   * Opens (or reuses) the chat's ACP session as a turn would, restoring its
   * saved options after a reload. A session that could not be loaded is
   * reported as `contextLost` and not saved on the chat: the next turn
   * replaces it with its notice.
   */
  async openChatSession(chat: StoredAcpChat): Promise<{
    proc: AcpProcess
    sessionId: string
    contextLost: boolean
  }> {
    const proc = this.findProcessForChat(chat) ?? this.getOrCreateProcess(chat.systemUser, chat.agentId, chat.modeId)
    const opened = await proc.openSession(chat.cwd, chat.acpSessionId)
    if (opened.contextLost) {
      return { proc, sessionId: opened.sessionId, contextLost: true }
    }
    if (opened.sessionId !== chat.acpSessionId) {
      this.store.updateChat(chat.id, { acpSessionId: opened.sessionId, touchUpdatedAt: false })
    }
    if (opened.reloaded) {
      await this.reapplySavedOptions(
        proc,
        opened.sessionId,
        opened.session,
        chat.configOptions,
        chat.modeId
      )
    }
    return { proc, sessionId: opened.sessionId, contextLost: false }
  }

  getRuntimeStatus(): {
    activeTurns: number
    backgroundTasks: number
    draining: boolean
    drainingSince: string | null
    ownedChatIds: string[]
    chats: Array<{ chatId: string; title: string; agentId: string; elapsedSeconds: number }>
  } {
    const chats: Array<{ chatId: string; title: string; agentId: string; elapsedSeconds: number }> = []
    for (const [chatId, turn] of this.activeTurns) {
      if (turn.done) continue
      const stored = this.store.getChat(chatId)
      chats.push({
        chatId,
        title: stored?.title || chatId,
        agentId: stored?.agentId || 'unknown',
        elapsedSeconds: turn.seconds,
      })
    }
    let backgroundTasks = 0
    for (const proc of this.processes.values()) {
      if (!proc.running) continue
      backgroundTasks += proc.getActiveBackgroundTaskCount()
    }
    return {
      activeTurns: chats.length,
      backgroundTasks,
      draining: this.draining,
      drainingSince: this.drainingSince,
      ownedChatIds: this.getOwnedChatIds(),
      chats,
    }
  }

  get isDraining(): boolean {
    return this.draining
  }

  /**
   * Chat IDs currently owned by this daemon instance: active turns, queued
   * messages, and chats whose ACP session is open in a live local process here.
   */
  getOwnedChatIds(): string[] {
    const owned = new Set<string>()
    for (const [chatId, turn] of this.activeTurns) {
      if (!turn.done) owned.add(chatId)
    }
    for (const [chatId, queue] of this.queuedMessages) {
      if (queue.length > 0) owned.add(chatId)
    }
    for (const proc of this.processes.values()) {
      if (!proc.running) continue
      const openSessionIds = new Set(proc.listOpenSessionIds())
      if (openSessionIds.size === 0) continue
      const userChats = this.store.listChats({
        systemUser: proc.systemUser,
        includeArchived: true,
      })
      for (const chat of userChats) {
        if (chat.agentId === proc.spec.id && chat.acpSessionId && openSessionIds.has(chat.acpSessionId)) {
          owned.add(chat.id)
        }
      }
    }
    return Array.from(owned).sort()
  }

  /**
   * Enters graceful drain mode (Option A): idle processes are released right
   * away so their chats move to the new generation, while processes with active
   * turns, queued messages, tracked background tasks, or live shells remain
   * running on this frozen generation until they go idle for `graceMs`.
   */
  async startDrain(options: {
    graceMs?: number
    pollMs?: number
    onOwnershipChange?: (ownedChatIds: string[]) => void
    onDrained?: () => void
  } = {}): Promise<{ draining: boolean; ownedChatIds: string[]; drained: boolean }> {
    if (options.graceMs !== undefined && Number.isFinite(options.graceMs) && options.graceMs >= 0) {
      this.drainGraceMs = options.graceMs
    }
    if (options.onOwnershipChange) this.onOwnershipChange = options.onOwnershipChange
    if (options.onDrained) this.onDrainComplete = options.onDrained

    const firstStart = !this.draining
    if (firstStart) {
      this.draining = true
      this.drainingSince = new Date().toISOString()
      this.drainCompleted = false
      this.processIdleSince.clear()
      // Pause scheduled automations & quota samplers on draining generations so only the new primary runs them.
      this.automations.pause()
      for (const timer of this.pendingSampleTimers.values()) {
        clearTimeout(timer)
      }
      this.pendingSampleTimers.clear()
      logger.info('acp_service_drain_started', {
        graceMs: this.drainGraceMs,
        initialOwnedChats: this.getOwnedChatIds().length,
      })
    }

    const drained = await this.evaluateDrain(firstStart)
    const ownedChatIds = this.getOwnedChatIds()
    this.reportOwnedChatIds(ownedChatIds, true)

    if (drained) {
      this.finishDrain()
      return { draining: true, ownedChatIds: [], drained: true }
    }

    if (!this.drainTimer) {
      const pollMs =
        options.pollMs !== undefined && Number.isFinite(options.pollMs) && options.pollMs >= 20
          ? options.pollMs
          : 2_000
      this.drainTimer = setInterval(() => {
        void this.evaluateDrain(false).then((isDone) => {
          this.reportOwnedChatIds(this.getOwnedChatIds(), false)
          if (isDone) this.finishDrain()
        })
      }, pollMs)
      if (typeof this.drainTimer.unref === 'function') {
        this.drainTimer.unref()
      }
    }

    return { draining: true, ownedChatIds, drained: false }
  }

  private hasActiveOrQueuedChatForPool(systemUser: string, agentId: string): boolean {
    for (const [chatId, turn] of this.activeTurns) {
      if (turn.done) continue
      const chat = this.store.getChat(chatId)
      if (chat && chat.systemUser === systemUser && chat.agentId === agentId) return true
    }
    for (const [chatId, queue] of this.queuedMessages) {
      if (queue.length === 0) continue
      const chat = this.store.getChat(chatId)
      if (chat && chat.systemUser === systemUser && chat.agentId === agentId) return true
    }
    return false
  }

  private async evaluateDrain(releaseIdleImmediately: boolean): Promise<boolean> {
    const now = Date.now()
    for (const [key, proc] of Array.from(this.processes.entries())) {
      if (!proc.running) {
        this.processIdleSince.delete(key)
        this.processes.delete(key)
        continue
      }
      const busy =
        proc.hasActiveDrainWork() ||
        this.hasActiveOrQueuedChatForPool(proc.systemUser, proc.spec.id)
      if (busy) {
        this.processIdleSince.delete(key)
        continue
      }
      if (releaseIdleImmediately || this.drainGraceMs === 0) {
        await this.releaseDrainedProcess(key, proc)
        continue
      }
      const idleSince = this.processIdleSince.get(key)
      if (idleSince === undefined) {
        this.processIdleSince.set(key, now)
        continue
      }
      if (now - idleSince >= this.drainGraceMs) {
        await this.releaseDrainedProcess(key, proc)
      }
    }

    const hasActiveTurns = Array.from(this.activeTurns.values()).some((t) => !t.done)
    const hasQueued = Array.from(this.queuedMessages.values()).some((q) => q.length > 0)
    const hasRunningProcs = Array.from(this.processes.values()).some((p) => p.running)
    return !hasActiveTurns && !hasQueued && !hasRunningProcs
  }

  private async releaseDrainedProcess(key: string, proc: AcpProcess): Promise<void> {
    this.processIdleSince.delete(key)
    for (const sessionId of proc.listOpenSessionIds()) {
      await proc.closeSession(sessionId).catch(() => {})
    }
    await proc.stop().catch(() => {})
    if (this.processes.get(key) === proc) {
      this.processes.delete(key)
    }
    logger.info('acp_drained_process_released', {
      agentId: proc.spec.id,
      systemUser: proc.systemUser,
    })
  }

  private reportOwnedChatIds(ownedChatIds: string[], force: boolean): void {
    const key = ownedChatIds.join(',')
    if (!force && key === this.lastReportedOwnedKey) return
    this.lastReportedOwnedKey = key
    this.onOwnershipChange?.(ownedChatIds)
  }

  private finishDrain(): void {
    if (this.drainCompleted) return
    this.drainCompleted = true
    if (this.drainTimer) {
      clearInterval(this.drainTimer)
      this.drainTimer = null
    }
    this.reportOwnedChatIds([], true)
    logger.info('acp_service_drain_complete')
    this.onDrainComplete?.()
  }

  async shutdown(): Promise<void> {
    this.automations.shutdown()
    for (const timer of this.pendingSampleTimers.values()) {
      clearTimeout(timer)
    }
    this.pendingSampleTimers.clear()
    clearInterval(this.reapTimer)
    if (this.drainTimer) {
      clearInterval(this.drainTimer)
      this.drainTimer = null
    }
    for (const timer of this.autonomousTurnTimers.values()) {
      clearTimeout(timer)
    }
    this.autonomousTurnTimers.clear()
    for (const turn of this.activeTurns.values()) {
      turn.cancelled = true
      turn.cancelAllQuestions()
    }
    await Promise.all(Array.from(this.processes.values(), (proc) => proc.stop()))
    this.processes.clear()
  }

  private async reapplySavedOptions(
    proc: AcpProcess,
    sessionId: string,
    session: LiveAcpSession,
    savedOptions: AcpConfigOption[],
    savedModeId: string | null
  ): Promise<void> {
    // Apply model first so model-dependent options (like thought_level / effort) refresh cleanly.
    const ordered = [...savedOptions].sort((a, b) => {
      const aModel = a.category === 'model' || a.id === 'model' ? 0 : 1
      const bModel = b.category === 'model' || b.id === 'model' ? 0 : 1
      return aModel - bModel
    })

    for (const desired of ordered) {
      const current = session.configOptions.find((o) => o.id === desired.id)
      if (!current || current.currentValue === desired.currentValue) continue
      if (current.type === 'select' && desired.type === 'select') {
        const valid = new Set(flattenOptionChoices(current.options).map((c) => c.value))
        if (!valid.has(desired.currentValue)) continue
      }
      try {
        await proc.setConfigOption(sessionId, desired.id, desired.currentValue)
      } catch (err) {
        logger.warn('acp_reapply_option_failed', {
          sessionId,
          optionId: desired.id,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }

    if (
      savedModeId &&
      session.modes &&
      session.modes.current !== savedModeId &&
      session.modes.available.some((m) => m.id === savedModeId)
    ) {
      try {
        await proc.setMode(sessionId, savedModeId)
      } catch (err) {
        logger.warn('acp_reapply_mode_failed', {
          sessionId,
          modeId: savedModeId,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
  }

  private async runTurn(
    chat: StoredAcpChat,
    turn: ActiveTurn,
    text: string,
    attachments: ChatAttachment[],
    options?: {
      prebuiltBlocks?: Array<Record<string, unknown>>
      preboundSessionId?: string
    }
  ): Promise<void> {
    const turnRef: ActiveTurnRef = { current: turn }
    this.activeTurnRefs.set(chat.id, turnRef)
    let savedMessage: ChatMessage | undefined
    try {
      const latestBeforeRun = this.store.getChat(chat.id) ?? chat
      const proc =
        this.findProcessForChat(latestBeforeRun) ??
        this.getOrCreateProcess(latestBeforeRun.systemUser, latestBeforeRun.agentId, latestBeforeRun.modeId)
      const preboundSession = options?.preboundSessionId
        ? proc.getSession(options.preboundSessionId)
        : undefined
      let openedSessionId: string
      let session: LiveAcpSession
      let contextLost = false

      if (preboundSession && options?.preboundSessionId) {
        openedSessionId = options.preboundSessionId
        session = preboundSession
      } else {
        const opened = await proc.openSession(chat.cwd, chat.acpSessionId)
        openedSessionId = opened.sessionId
        session = opened.session
        contextLost = opened.contextLost
        const latestSavedChat = this.store.getChat(chat.id) ?? chat

        if (opened.reloaded) {
          await this.reapplySavedOptions(
            proc,
            openedSessionId,
            session,
            latestSavedChat.configOptions,
            latestSavedChat.modeId
          )
        }
      }

      const pendingPatch = this.pendingConfigPatches.get(chat.id)
      if (pendingPatch) {
        this.pendingConfigPatches.delete(chat.id)
        // Apply model option first if queued alongside effort/mode
        const entries = Array.from(pendingPatch.configOptions.entries()).sort(([a], [b]) =>
          a === 'model' ? -1 : b === 'model' ? 1 : 0
        )
        for (const [optId, optVal] of entries) {
          try {
            await proc.setConfigOption(openedSessionId, optId, optVal)
          } catch (err) {
            logger.warn('acp_pending_option_failed', {
              chatId: chat.id,
              optionId: optId,
              error: err instanceof Error ? err.message : String(err),
            })
          }
        }
        if (pendingPatch.modeId) {
          try {
            await proc.setMode(openedSessionId, pendingPatch.modeId)
          } catch (err) {
            logger.warn('acp_pending_mode_failed', {
              chatId: chat.id,
              modeId: pendingPatch.modeId,
              error: err instanceof Error ? err.message : String(err),
            })
          }
        }
      }

      if (!preboundSession) {
        const latestSavedChat = this.store.getChat(chat.id) ?? chat
        this.store.updateChat(chat.id, {
          acpSessionId: openedSessionId,
          configOptions: session.configOptions,
          modes: session.modes,
          modeId: session.modes?.current ?? latestSavedChat.modeId,
          touchUpdatedAt: false,
        })
        if (session.title) {
          this.applyAgentTitle(chat.id, session.title, turnRef.current)
        }
        if (session.commands.length > 0) {
          this.cachedCommands.set(chat.id, session.commands)
          this.cachedAgentCommands.set(`${chat.systemUser}\u0000${chat.agentId}`, session.commands)
          turnRef.current.emit({ type: 'commands', commands: session.commands })
        }
        if (session.configOptions.length > 0 || session.modes) {
          turnRef.current.emit({
            type: 'config',
            config: session.configOptions,
            modes: session.modes,
          })
        }
      }

      if (turnRef.current.cancelled || turnRef.current.handedOff) {
        return
      }

      if (contextLost) {
        const notice = '后端重启或会话超时，已自动开启新 ACP 上下文。'
        turnRef.current.emit({ type: 'notice', text: notice })
        this.store.appendMessage({
          chatId: chat.id,
          role: 'system',
          content: notice,
          parts: [{ type: 'text', id: 'sys-1', text: notice }],
        })
      }

      const blocks =
        options?.prebuiltBlocks ??
        (await buildPromptBlocks(text, attachments, {
          supportsImage: proc.supportsImagePrompt,
          isLocal: proc.isLocalProcess,
          resolveSessionSnapshot: (targetChatId) =>
            this.getChatSnapshot(targetChatId, chat.systemUser),
        }))

      if (turnRef.current.cancelled || turnRef.current.handedOff) {
        return
      }

      const result = await proc.prompt(openedSessionId, turnRef.current, blocks, turnRef)
      const finalTurn = turnRef.current
      if (finalTurn.handedOff) {
        return
      }
      const stopReason = typeof result.stopReason === 'string' ? result.stopReason : undefined
      const modelOpt = session.configOptions.find(
        (o) => o.type === 'select' && (o.category === 'model' || o.id === 'model')
      )

      if (!finalTurn.cancelled || finalTurn.parts.length > 0 || finalTurn.plainText.length > 0) {
        savedMessage = this.store.appendMessage({
          chatId: chat.id,
          role: 'assistant',
          content: finalTurn.plainText,
          parts: finalTurn.parts,
          meta: {
            seconds: finalTurn.seconds,
            stopReason,
            model: modelOpt?.type === 'select' ? modelOpt.currentValue : undefined,
            mode: session.modes?.current,
            cancelled: finalTurn.cancelled || undefined,
          },
        })
      }

      if (!finalTurn.cancelled) {
        const latestChat = this.store.getChat(chat.id) ?? chat
        this.onNotify?.({
          kind: 'completion',
          chatId: chat.id,
          systemUser: latestChat.systemUser,
          slot: latestChat.slot,
          title: latestChat.title,
          body: finalTurn.plainText.slice(0, 140) || '回复已完成',
        })
      }
    } catch (err) {
      const finalTurn = turnRef.current
      if (finalTurn.handedOff) {
        return
      }
      const msg = err instanceof Error ? err.message : String(err)
      logger.warn('acp_turn_failed', { chatId: chat.id, agentId: chat.agentId, error: msg })
      finalTurn.addError(msg)
      savedMessage = this.store.appendMessage({
        chatId: chat.id,
        role: 'assistant',
        content: finalTurn.plainText || msg,
        parts: finalTurn.parts,
        meta: { seconds: finalTurn.seconds, cancelled: finalTurn.cancelled || undefined },
      })
    } finally {
      const finalTurn = turnRef.current
      if (this.activeTurnRefs.get(chat.id) === turnRef) {
        this.activeTurnRefs.delete(chat.id)
      }
      if (!finalTurn.handedOff) {
        let nextUserMessage: ChatMessage | undefined
        let remainingQueue: QueuedChatMessage[] | undefined
        const isCurrentTurn = this.activeTurns.get(chat.id) === finalTurn
        const shouldDrain = !finalTurn.cancelled || finalTurn.drainOnCancel

        if (isCurrentTurn) {
          this.activeTurns.delete(chat.id)
        }

        if (isCurrentTurn && shouldDrain) {
          const queue = this.queuedMessages.get(chat.id)
          const latestChat = this.store.getChat(chat.id)
          if (queue && queue.length > 0 && latestChat && !latestChat.archived) {
            const nextItem = queue.shift()!
            if (queue.length === 0) {
              this.queuedMessages.delete(chat.id)
            } else {
              this.queuedMessages.set(chat.id, queue)
            }
            remainingQueue = queue.map((item) => ({ ...item }))
            const started = this.startUserTurn(
              latestChat,
              nextItem.text,
              nextItem.attachments ?? []
            )
            nextUserMessage = started.userMessage
          }
        }

        finalTurn.finalize(savedMessage, {
          nextUserMessage,
          queuedMessages: remainingQueue,
        })
        this.emitChatStatus(chat.id)
      }
    }
  }

  private findProcessForChat(chat: StoredAcpChat): AcpProcess | undefined {
    if (chat.acpSessionId) {
      for (const proc of this.processes.values()) {
        if (
          proc.systemUser === chat.systemUser &&
          proc.spec.id === chat.agentId &&
          proc.getSession(chat.acpSessionId)
        ) {
          return proc
        }
      }
    }
    return this.processes.get(poolKey(chat.systemUser, chat.agentId, chat.modeId))
  }

  private getOrCreateProcess(systemUser: string, agentId: string, modeId?: string | null): AcpProcess {
    const key = poolKey(systemUser, agentId, modeId)
    const existing = this.processes.get(key)
    if (existing) return existing

    const baseSpec = this.specs.get(agentId)
    if (!baseSpec) {
      throw new AcpAgentError(`Unknown ACP agent: ${agentId}`)
    }
    const spec: AcpAgentSpec =
      agentId === 'dsh'
        ? {
            ...baseSpec,
            env: {
              ...baseSpec.env,
              DSH_PERMISSION_MODE: isDshPermissionMode(modeId)
                ? modeId
                : defaultDshPermissionMode(),
            },
          }
        : baseSpec
    const proc = new AcpProcess(spec, systemUser)
    proc.onAgentOptionsCached = (id, configOptions, modes) => {
      const cacheModes = id === 'dsh' ? buildDshModesState() : modes
      this.cachedAgentOptions.set(`${systemUser}\u0000${id}`, { configOptions, modes: cacheModes })
    }
    proc.onSessionMetaUpdate = (sessionId, patch) => {
      const chats = this.store.listChats({ systemUser, includeArchived: true })
      const match = chats.find((c) => c.acpSessionId === sessionId)
      if (!match) return
      if (patch.commands) {
        this.cachedCommands.set(match.id, patch.commands)
        if (patch.commands.length > 0) {
          this.cachedAgentCommands.set(`${systemUser}\u0000${match.agentId}`, patch.commands)
        }
      }
      if (patch.configOptions !== undefined || patch.modes !== undefined) {
        this.store.updateChat(match.id, {
          configOptions: patch.configOptions,
          modes: patch.modes,
          modeId: patch.modes?.current ?? match.modeId,
          touchUpdatedAt: false,
        })
      }
      if (patch.title) {
        this.applyAgentTitle(match.id, patch.title, this.activeTurns.get(match.id))
      }
    }
    proc.onSessionTasksUpdate = (sessionId, tasks) => {
      const chats = this.store.listChats({ systemUser, includeArchived: true })
      const match = chats.find((c) => c.acpSessionId === sessionId)
      if (!match) return
      const visible = tasks.filter((t) => t.kind !== 'autonomous')
      const turn = this.activeTurns.get(match.id)
      if (turn && !turn.done) {
        turn.emit({ type: 'tasks', tasks: visible })
      }
      this.emitChatStatus(match.id, match)
    }
    proc.onAutonomousTurnEvent = (sessionId, event) => {
      this.handleAutonomousTurnEvent(systemUser, sessionId, event)
    }
    proc.onAutonomousQuestion = (sessionId) => {
      const match = this.store
        .listChats({ systemUser, includeArchived: true })
        .find((c) => c.acpSessionId === sessionId)
      if (!match) return null
      const current = this.activeTurns.get(match.id)
      if (current && !current.done) return current
      const turn = this.openAutonomousTurn(match)
      this.armAutonomousTimer(match, sessionId, turn)
      return turn
    }
    proc.onUsageRecorded = (sessionId, delta) => {
      const match = this.store
        .listChats({ systemUser, includeArchived: true })
        .find((c) => c.acpSessionId === sessionId)
      if (!match) return
      const identity = this.accountIdentityResolver(match.agentId, systemUser)
      this.usageLedger.recordUsageEvent({
        systemUser: match.systemUser,
        slot: match.slot,
        chatId: match.id,
        agentId: match.agentId,
        accountKey: identity.accountKey,
        accountLabel: identity.accountLabel,
        model: delta.model ?? null,
        inputTokens: delta.tokens.inputTokens,
        outputTokens: delta.tokens.outputTokens,
        cachedReadTokens: delta.tokens.cachedReadTokens,
        cachedWriteTokens: delta.tokens.cachedWriteTokens,
        totalTokens: delta.tokens.totalTokens,
        costAmount: delta.costDelta,
        costCurrency: delta.costCurrency,
      })
      if (match.agentId !== 'dsh') {
        this.scheduleQuotaSample(systemUser)
      }
    }
    this.processes.set(key, proc)
    return proc
  }

  getSeatUsageSummary(
    systemUser: string,
    options?: { range?: UsageRangePreset; now?: Date }
  ): SeatUsageSummaryResponse {
    return this.usageLedger.getSeatUsageSummary(systemUser, options)
  }

  /**
   * Samples subscription quotas for `systemUser` and attributes any positive
   * deltas since the last sample to active seats. Throttled (60s auto, 15s
   * forced floor) to protect upstream OAuth quota endpoints from 429s.
   */
  async sampleSubscriptionQuotas(
    systemUser: string,
    options: { force?: boolean; range?: UsageRangePreset; minIntervalMs?: number } = {}
  ): Promise<{
    summary: SeatUsageSummaryResponse
    sampledProviders: string[]
    skipped: boolean
  }> {
    if (this.draining) {
      return {
        summary: this.usageLedger.getSeatUsageSummary(systemUser, { range: options.range }),
        sampledProviders: [],
        skipped: true,
      }
    }

    const minIntervalMs =
      options.minIntervalMs ?? (options.force ? 0 : 60_000)
    const nowMs = Date.now()
    const lastAt = this.lastQuotaSampleAt.get(systemUser) ?? 0
    if (minIntervalMs > 0 && nowMs - lastAt < minIntervalMs) {
      return {
        summary: this.usageLedger.getSeatUsageSummary(systemUser, { range: options.range }),
        sampledProviders: [],
        skipped: true,
      }
    }

    let inFlight = this.inFlightQuotaSamples.get(systemUser)
    if (!inFlight) {
      const localUser = os.userInfo().username
      const homeDir = systemUser !== localUser ? path.posix.join('/home', systemUser) : undefined
      inFlight = (async () => {
        try {
          const response = await this.quotaFetcher({
            systemUser,
            homeDir,
            forceRefresh: Boolean(options.force),
            cacheTtlMs: 60_000,
          })
          this.lastQuotaSampleAt.set(systemUser, Date.now())
          const sampledProviders: string[] = []
          const sampledAt = response.fetchedAt || new Date().toISOString()
          for (const provider of Object.values(response.providers)) {
            if (!provider || provider.status !== 'ok' || provider.windows.length === 0) continue
            const fallbackId = this.accountIdentityResolver(provider.provider, systemUser)
            const accountKey = provider.accountKey || fallbackId.accountKey
            const accountLabel = provider.accountLabel || fallbackId.accountLabel
            this.usageLedger.recordQuotaSnapshotAndAttribute({
              systemUser,
              provider: provider.provider,
              accountKey,
              accountLabel,
              plan: provider.plan ?? fallbackId.plan,
              windows: provider.windows,
              sampledAt,
            })
            sampledProviders.push(provider.provider)
          }
          return { sampledProviders, skipped: false }
        } catch (err) {
          logger.warn('acp_quota_sample_failed', {
            systemUser,
            error: err instanceof Error ? err.message : String(err),
          })
          return { sampledProviders: [], skipped: false }
        } finally {
          this.inFlightQuotaSamples.delete(systemUser)
        }
      })()
      this.inFlightQuotaSamples.set(systemUser, inFlight)
    }

    const result = await inFlight
    return {
      summary: this.usageLedger.getSeatUsageSummary(systemUser, { range: options.range }),
      sampledProviders: result.sampledProviders,
      skipped: result.skipped,
    }
  }

  private scheduleQuotaSample(systemUser: string): void {
    if (this.draining || this.pendingSampleTimers.has(systemUser)) return
    const timer = setTimeout(() => {
      this.pendingSampleTimers.delete(systemUser)
      if (this.draining) return
      void this.sampleSubscriptionQuotas(systemUser, { force: false, minIntervalMs: 60_000 })
    }, 1500)
    if (typeof timer.unref === 'function') timer.unref()
    this.pendingSampleTimers.set(systemUser, timer)
  }

  private applyAgentTitle(chatId: string, rawTitle: string, activeTurn?: ActiveTurn): void {
    const normalized = normalizeAgentTitle(rawTitle)
    if (!normalized) return
    const chat = this.store.getChat(chatId)
    if (!chat || chat.titleLocked || chat.title === normalized) return
    this.store.updateChat(chatId, { title: normalized, touchUpdatedAt: false })
    const turn = activeTurn ?? this.activeTurns.get(chatId)
    if (turn && !turn.done) {
      turn.emit({ type: 'title', title: normalized })
    }
  }

  private handleAutonomousTurnEvent(
    systemUser: string,
    sessionId: string,
    event:
      | { kind: 'start'; cause?: string }
      | { kind: 'update'; update: Record<string, unknown> }
      | { kind: 'end'; failed?: boolean }
  ): void {
    const chats = this.store.listChats({ systemUser, includeArchived: true })
    const match = chats.find((c) => c.acpSessionId === sessionId)
    if (!match) return

    const existingTimer = this.autonomousTurnTimers.get(match.id)
    if (existingTimer) {
      clearTimeout(existingTimer)
      this.autonomousTurnTimers.delete(match.id)
    }

    if (event.kind === 'end') {
      this.finishAutonomousTurn(match)
      return
    }

    let turn = this.activeTurns.get(match.id)
    if (!turn || turn.done) {
      // A stray `tool_call_update` while idle comes from a previously finished
      // turn's background shell/Monitor streaming output or completion — it is NOT
      // a new assistant reply and must not spawn phantom messages or alerts.
      if (event.kind === 'update' && event.update.sessionUpdate === 'tool_call_update') {
        return
      }
      turn = this.openAutonomousTurn(match)
    }
    if (event.kind === 'update') {
      turn.applyUpdate(event.update)
    }
    this.armAutonomousTimer(match, sessionId, turn)
  }

  private openAutonomousTurn(chat: StoredAcpChat): ActiveTurn {
    const turn = new ActiveTurn(chat.id)
    turn.autonomous = true
    this.alertWhenAsked(turn, chat)
    this.activeTurns.set(chat.id, turn)
    this.emitChatStatus(chat.id, chat)
    return turn
  }

  private armAutonomousTimer(match: StoredAcpChat, sessionId: string, turn: ActiveTurn): void {
    // Choose debounce based on whether the turn is still visibly mid-flight:
    // - Active native `autonomous` task, in-flight tool, or pending permission:
    //   wait for explicit `end` / tool completion (10 min safety cap only).
    // - Tool calls finished but no text yet (model thinking between steps): 30s.
    // - Assistant text produced with no open tools/task: 8s idle settle.
    const proc = this.findProcessForChat(match)
    const hasActiveAutonomousTask = Boolean(
      proc
        ?.getSessionTasks(sessionId)
        .some((t) => t.kind === 'autonomous' && isActiveTaskStatus(t.status))
    )
    const hasInFlightTool = turn.parts.some(
      (p) => p.type === 'tool' && (p.status === 'pending' || p.status === 'in_progress')
    )
    const debounceMs =
      hasActiveAutonomousTask || hasInFlightTool || turn.waitingPermission
        ? 10 * 60_000
        : turn.plainText.length === 0
          ? 30_000
          : 8_000

    const timer = setTimeout(() => {
      this.autonomousTurnTimers.delete(match.id)
      // An open question has no time limit.
      if (turn.waitingQuestion && !turn.done) this.armAutonomousTimer(match, sessionId, turn)
      else this.finishAutonomousTurn(match)
    }, debounceMs)
    if (typeof timer.unref === 'function') timer.unref()
    this.autonomousTurnTimers.set(match.id, timer)
  }

  private finishAutonomousTurn(chat: StoredAcpChat): void {
    const turn = this.activeTurns.get(chat.id)
    // A message sent during background work has replaced that turn with the user's own,
    // which ends with its prompt. Closing it here would hide the rest of the reply.
    if (!turn || turn.done || !turn.autonomous) return
    this.activeTurns.delete(chat.id)
    const hasAssistantText = turn.plainText.trim().length > 0
    const hasMeaningfulParts =
      hasAssistantText ||
      turn.parts.some(
        (p) =>
          p.type !== 'tool' ||
          p.title !== 'Tool call' ||
          Boolean(p.input) ||
          Boolean(p.output) ||
          Boolean(p.diffs && p.diffs.length > 0)
      )

    let savedMessage: ChatMessage | undefined
    if (hasMeaningfulParts && (turn.parts.length > 0 || hasAssistantText)) {
      savedMessage = this.store.appendMessage({
        chatId: chat.id,
        role: 'assistant',
        content: turn.plainText,
        parts: turn.parts,
        meta: { seconds: turn.seconds, stopReason: 'autonomous' },
      })
      // Only fire a completion alert when the agent actually delivered a text reply,
      // never for intermediate tool-call-only fragments.
      if (hasAssistantText) {
        this.onNotify?.({
          kind: 'completion',
          chatId: chat.id,
          systemUser: chat.systemUser,
          slot: chat.slot,
          title: chat.title,
          body: turn.plainText.slice(0, 140),
        })
      }
    }

    let nextUserMessage: ChatMessage | undefined
    let remainingQueue: QueuedChatMessage[] | undefined
    const queue = this.queuedMessages.get(chat.id)
    const latestChat = this.store.getChat(chat.id)
    if (queue && queue.length > 0 && latestChat && !latestChat.archived) {
      const nextItem = queue.shift()!
      if (queue.length === 0) {
        this.queuedMessages.delete(chat.id)
      } else {
        this.queuedMessages.set(chat.id, queue)
      }
      remainingQueue = queue.map((item) => ({ ...item }))
      const started = this.startUserTurn(latestChat, nextItem.text, nextItem.attachments ?? [])
      nextUserMessage = started.userMessage
    }

    turn.finalize(savedMessage, {
      nextUserMessage,
      queuedMessages: remainingQueue,
    })
    this.emitChatStatus(chat.id)
  }

  private emitChatStatus(chatId: string, knownChat?: StoredAcpChat): void {
    if (!this.onChatStatusChange) return
    const chat = knownChat ?? this.store.getChat(chatId)
    if (!chat) return
    const turn = this.activeTurns.get(chat.id)
    let liveStatus: ChatLiveStatus = 'idle'
    if (turn && !turn.done) {
      liveStatus = turn.waitingPermission ? 'waiting' : 'running'
    }
    const visibleTasks = this.getVisibleBackgroundTasks(chat)
    const activeCount = visibleTasks.filter((t) => isActiveTaskStatus(t.status)).length
    const activeBackgroundTaskCount = activeCount > 0 ? activeCount : undefined
    const statusKey = `${liveStatus}:${activeCount}`
    if (this.lastStatusKeyByChatId.get(chat.id) === statusKey) return
    this.lastStatusKeyByChatId.set(chat.id, statusKey)
    this.onChatStatusChange({
      chatId: chat.id,
      systemUser: chat.systemUser,
      slot: chat.slot,
      liveStatus,
      activeBackgroundTaskCount,
      updatedAt: chat.updatedAt,
    })
    if (this.draining) {
      this.reportOwnedChatIds(this.getOwnedChatIds(), false)
    }
  }

  private getVisibleBackgroundTasks(chat: StoredAcpChat): ChatBackgroundTask[] {
    if (!chat.acpSessionId) return []
    const proc = this.findProcessForChat(chat)
    if (!proc) return []
    return proc.getSessionTasks(chat.acpSessionId).filter((t) => t.kind !== 'autonomous')
  }

  private toSummary(chat: StoredAcpChat): AcpChatSummary {
    const turn = this.activeTurns.get(chat.id)
    let liveStatus: ChatLiveStatus = 'idle'
    if (turn && !turn.done) {
      liveStatus = turn.waitingPermission ? 'waiting' : 'running'
    }
    const visibleTasks = this.getVisibleBackgroundTasks(chat)
    const activeBackgroundTaskCount = visibleTasks.filter((t) => isActiveTaskStatus(t.status)).length
    return {
      id: chat.id,
      systemUser: chat.systemUser,
      slot: chat.slot,
      agentId: chat.agentId,
      acpSessionId: chat.acpSessionId,
      cwd: chat.cwd,
      title: chat.title,
      pinned: chat.pinned,
      archived: chat.archived,
      modeId: chat.modeId,
      configOptions: chat.configOptions,
      modes: chat.modes,
      commands:
        this.cachedCommands.get(chat.id) ??
        this.cachedAgentCommands.get(`${chat.systemUser}\u0000${chat.agentId}`) ??
        [],
      liveStatus,
      activeBackgroundTaskCount: activeBackgroundTaskCount > 0 ? activeBackgroundTaskCount : undefined,
      lastMessagePreview: chat.lastMessagePreview,
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
    }
  }

  private async reapIdleProcesses(): Promise<void> {
    for (const proc of this.processes.values()) {
      if (proc.spec.idleMinutes <= 0) continue
      if (!proc.running || proc.busy || proc.hasActiveBackgroundWork()) continue
      const limitMs = proc.spec.idleMinutes * 60_000
      if (proc.idleMs >= limitMs) {
        logger.info('acp_agent_idle_reap', {
          agentId: proc.spec.id,
          systemUser: proc.systemUser,
        })
        await proc.stop()
      }
    }
  }
}
