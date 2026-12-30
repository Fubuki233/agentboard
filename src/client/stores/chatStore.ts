/**
 * Zustand store managing ACP agents, chat summaries, detailed message histories,
 * and active streaming turns with automatic SSE lifecycle management.
 */
import { create } from 'zustand'
import type {
  AcpAgentSummary,
  AcpChatDetail,
  AcpChatSummary,
  ChatAttachment,
  ChatLoadOrder,
  ChatPart,
  ChatQuestionAnswers,
  ChatRewindResult,
  ChatStreamEvent,
} from '@shared/acp'
import type { SessionBackendMode } from '../lib/sessionModeSwitch'
import { safeStorage } from '../utils/storage'
import {
  deleteCachedChatDetail,
  readCachedChatDetail,
  readCachedChatList,
  scheduleCachedChatDetailWrite,
  writeCachedChatList,
} from '../lib/chatCache'
import { deleteChatScrollPosition, getChatScrollPosition } from '../lib/chatScrollStore'
import {
  mergeStreamChunkMessages,
  resolveViewportLoadPlan,
  streamChatLoadApi,
  StreamLoadUnsupportedError,
} from '../lib/chatStreamLoad'
import { useSettingsStore } from './settingsStore'
import { playIdleSound, playPermissionSound } from '../utils/sound'
import { isPageVisible } from '../utils/unreadSessions'
import {
  answerChatPermissionApi,
  answerChatQuestionApi,
  createChatApi,
  deleteChatApi,
  fetchAcpAgents,
  fetchChatDetail,
  fetchChats,
  fetchChatTasksApi,
  fetchNewerChatMessagesApi,
  fetchOlderChatMessagesApi,
  forkChatApi,
  promoteQueuedMessageApi,
  removeQueuedMessageApi,
  resetChatContextApi,
  resumeChatSessionApi,
  rewindChatApi,
  sendChatMessageApi,
  stopChatTaskApi,
  stopChatTurnApi,
  subscribeChatStream,
  updateChatApi,
} from '../lib/chatApi'

export interface LiveChatTurn {
  startedAt: number
  parts: ChatPart[]
  waitingPermission: boolean
}

interface ChatStoreState {
  agents: AcpAgentSummary[]
  agentsLoaded: boolean
  chats: AcpChatSummary[]
  chatsLoaded: boolean
  detailsById: Record<string, AcpChatDetail>
  liveTurns: Record<string, LiveChatTurn>
  loadingChatIds: Record<string, boolean>
  loadingOlderByChatId: Record<string, boolean>
  loadingNewerByChatId: Record<string, boolean>
  errorByChatId: Record<string, string | null>
  selectedChatId: string | null
  unreadChatIds: string[]
  lastCompletedChatEvent: { chatId: string; nonce: number } | null
  defaultSessionMode: SessionBackendMode

  setSelectedChatId: (chatId: string | null) => void
  markChatUnread: (chatId: string) => void
  clearChatUnread: (chatId: string) => void
  noteChatCompleted: (chatId: string) => void
  applyChatStatusUpdate: (update: {
    chatId: string
    liveStatus: 'idle' | 'running' | 'waiting'
    activeBackgroundTaskCount?: number
    updatedAt?: string
  }) => void
  setDefaultSessionMode: (mode: SessionBackendMode) => void
  loadAgents: (systemUser?: string) => Promise<void>
  loadChats: (options: {
    systemUser?: string
    slot?: string
    includeArchived?: boolean
  }) => Promise<void>
  loadChatDetail: (
    chatId: string,
    systemUser?: string,
    options?: {
      force?: boolean
      silent?: boolean
      retryAttempt?: number
      order?: ChatLoadOrder
      anchorId?: string
      afterId?: string
    }
  ) => Promise<AcpChatDetail | null>
  loadOlderMessages: (
    chatId: string,
    systemUser?: string,
    options?: { onBeforeCommit?: () => void }
  ) => Promise<number>
  loadNewerMessages: (chatId: string, systemUser?: string) => Promise<number>
  createChat: (input: {
    systemUser?: string
    slot?: string
    agentId: string
    cwd: string
    title?: string
    acpSessionId?: string
  }) => Promise<AcpChatSummary>
  updateChat: (
    chatId: string,
    patch: {
      systemUser?: string
      title?: string
      pinned?: boolean
      archived?: boolean
      modeId?: string
      configOption?: { id: string; value: string | boolean }
    }
  ) => Promise<AcpChatSummary>
  deleteChat: (chatId: string, systemUser?: string) => Promise<void>
  forkChat: (chatId: string, systemUser?: string) => Promise<AcpChatSummary>
  resetChatContext: (chatId: string, systemUser?: string) => Promise<AcpChatSummary>
  /** /rewind: the agent's rewind to `cursorId`, then the same cut in the loaded messages. */
  rewindChat: (
    chatId: string,
    input: { systemUser?: string; cursorId: string }
  ) => Promise<ChatRewindResult>
  resumeSession: (
    chatId: string,
    input: {
      systemUser?: string
      sessionId?: string
      targetChatId?: string
      title?: string
      cwd?: string
    }
  ) => Promise<{ chat: AcpChatSummary; detail: AcpChatDetail; switched: boolean }>
  sendMessage: (
    chatId: string,
    input: {
      systemUser?: string
      text: string
      attachments?: ChatAttachment[]
      mode?: 'steer' | 'queue' | 'interrupt'
      clientMessageId?: string
    },
    options?: { timeoutMs?: number }
  ) => Promise<void>
  removeQueuedMessage: (chatId: string, queuedId: string, systemUser?: string) => Promise<void>
  promoteQueuedMessage: (chatId: string, queuedId: string, systemUser?: string) => Promise<void>
  /** `answers: null` skips the question. */
  answerQuestion: (
    chatId: string,
    requestId: string,
    answers: ChatQuestionAnswers | null,
    systemUser?: string
  ) => Promise<void>
  answerPermission: (
    chatId: string,
    requestId: string,
    optionId: string | null,
    systemUser?: string
  ) => Promise<void>
  stopTurn: (chatId: string, systemUser?: string) => Promise<void>
  refreshBackgroundTasks: (chatId: string, systemUser?: string) => Promise<void>
  stopBackgroundTask: (chatId: string, taskId: string, systemUser?: string) => Promise<void>
  attachStream: (chatId: string, systemUser?: string) => void
  clearError: (chatId: string) => void
}

const activeStreams = new Map<string, () => void>()
const streamReconnectTimers = new Map<string, ReturnType<typeof setTimeout>>()
const streamGenerations = new Map<string, number>()
const inFlightDetailLoads = new Map<string, Promise<AcpChatDetail | null>>()
const lastDetailSyncAt = new Map<string, number>()
/** Newest detail request started / applied per chat, so a late old response never wins. */
const startedDetailSeq = new Map<string, number>()
const appliedDetailSeq = new Map<string, number>()
const chatMutationVersions = new Map<string, number>()
const deletedChatIds = new Set<string>()
/** Start time of the turn each stream is showing, until its `end` arrives. */
const openTurnStarts = new Map<string, number>()
let chatsListVersion = 0

const DETAIL_FRESH_TTL_MS = 1500
const DETAIL_LOAD_TIMEOUT_MS = 30_000
/** A phone returning from the background may reuse a dead connection: give up early and retry. */
const SILENT_LOAD_TIMEOUT_MS = 8_000
const SILENT_LOAD_RETRY_DELAYS_MS = [1_000, 3_000, 8_000]
/** How long an idle chat may wait for its stream's `end` before the reply is fetched instead. */
const MISSED_END_GRACE_MS = 1_500

function getChatMutationVersion(chatId: string): number {
  return chatMutationVersions.get(chatId) ?? 0
}

function bumpChatMutationVersion(chatId: string): number {
  const next = getChatMutationVersion(chatId) + 1
  chatMutationVersions.set(chatId, next)
  return next
}

function nextStreamGeneration(chatId: string): number {
  const next = (streamGenerations.get(chatId) ?? 0) + 1
  streamGenerations.set(chatId, next)
  return next
}

function closeActiveStream(chatId: string): void {
  nextStreamGeneration(chatId)
  const existingTimer = streamReconnectTimers.get(chatId)
  if (existingTimer) {
    clearTimeout(existingTimer)
    streamReconnectTimers.delete(chatId)
  }
  activeStreams.get(chatId)?.()
  activeStreams.delete(chatId)
}

export function mergeChatDetailMessages(
  serverMessages: AcpChatDetail['messages'],
  localMessages: AcpChatDetail['messages'],
  options: {
    preserveNewerLocal: boolean
    serverHasMore?: boolean
    existingHasMore?: boolean
    serverTotalMessages?: number
  }
): {
  messages: AcpChatDetail['messages']
  hasMoreMessages: boolean | undefined
} {
  if (localMessages.length === 0) {
    return { messages: serverMessages, hasMoreMessages: options.serverHasMore }
  }
  if (serverMessages.length === 0) {
    return options.preserveNewerLocal
      ? { messages: localMessages, hasMoreMessages: options.existingHasMore ?? options.serverHasMore }
      : { messages: serverMessages, hasMoreMessages: options.serverHasMore }
  }

  const serverIds = new Set(serverMessages.map((m) => m.id))

  // Preserve contiguous older messages already loaded in this session when the
  // server only returns the newest tail page (hasMoreMessages === true).
  let olderPrefix: AcpChatDetail['messages'] = []
  if (options.serverHasMore) {
    const firstServerId = serverMessages[0]!.id
    const overlapIdx = localMessages.findIndex((m) => m.id === firstServerId)
    if (overlapIdx > 0) {
      olderPrefix = localMessages.slice(0, overlapIdx).filter((m) => !serverIds.has(m.id))
    }
  }

  let extraNewer: AcpChatDetail['messages'] = []
  if (options.preserveNewerLocal) {
    const newestServerTime = serverMessages[serverMessages.length - 1]?.createdAt ?? ''
    extraNewer = localMessages.filter(
      (m) => !serverIds.has(m.id) && (!newestServerTime || m.createdAt >= newestServerTime)
    )
  }

  const merged =
    olderPrefix.length === 0 && extraNewer.length === 0
      ? serverMessages
      : [...olderPrefix, ...serverMessages, ...extraNewer]

  let hasMoreMessages = options.serverHasMore
  if (olderPrefix.length > 0) {
    if (options.serverTotalMessages !== undefined) {
      hasMoreMessages = merged.length < options.serverTotalMessages
    } else if (options.existingHasMore !== undefined) {
      hasMoreMessages = options.existingHasMore
    }
  }

  return { messages: merged, hasMoreMessages }
}

function slotMatchesChat(chatSlot: string | null, filterSlot?: string): boolean {
  if (filterSlot === undefined) return true
  if (filterSlot === '' || filterSlot === 'default') {
    return chatSlot === null || chatSlot === '' || chatSlot === 'default'
  }
  return chatSlot === filterSlot
}

function areChatPartsEqual(a: ChatPart, b: ChatPart): boolean {
  if (a === b) return true
  if (a.type !== b.type || a.id !== b.id) return false
  if (a.type === 'text' && b.type === 'text') return a.text === b.text
  if (a.type === 'thought' && b.type === 'thought') {
    return a.text === b.text && a.seconds === b.seconds
  }
  if (a.type === 'error' && b.type === 'error') return a.message === b.message
  return JSON.stringify(a) === JSON.stringify(b)
}

export function applyLivePartEvents(
  initialLive: LiveChatTurn,
  events: ChatStreamEvent[]
): {
  live: LiveChatTurn
  liveChanged: boolean
  liveStatusHint: 'running' | 'waiting' | null
  permissionTriggered: boolean
} {
  let startedAt = initialLive.startedAt
  let parts: ChatPart[] | null = null
  let partIndexById: Map<string, number> | null = null
  let clonedIndices: Set<number> | null = null
  let waitingPermission = initialLive.waitingPermission
  let liveChanged = false
  let liveStatusHint: 'running' | 'waiting' | null = null
  let permissionTriggered = false

  const ensureMutableParts = (): { list: ChatPart[]; index: Map<string, number> } => {
    if (!parts) {
      parts = [...initialLive.parts]
      partIndexById = new Map<string, number>()
      clonedIndices = new Set<number>()
      for (let i = 0; i < parts.length; i += 1) {
        partIndexById.set(parts[i]!.id, i)
      }
    }
    return { list: parts, index: partIndexById! }
  }

  for (const event of events) {
    switch (event.type) {
      case 'turn_start': {
        // Reconnecting SSE replays `turn_start` for the SAME active turn before streaming
        // its parts across multiple packets. Keep existing parts in place so the live turn
        // never collapses to empty height (which would clamp scrollTop upward and re-pin).
        const currentParts = parts ?? initialLive.parts
        if (event.startedAt !== startedAt || currentParts.length === 0) {
          startedAt = event.startedAt
          parts = []
          partIndexById = new Map()
          clonedIndices = new Set()
          waitingPermission = false
          if (event.startedAt !== initialLive.startedAt || initialLive.parts.length > 0 || initialLive.waitingPermission) {
            liveChanged = true
          }
        }
        break
      }
      case 'part': {
        const currentList = parts ?? initialLive.parts
        const existingIdx = partIndexById
          ? partIndexById.get(event.part.id)
          : currentList.findIndex((p) => p.id === event.part.id)
        if (
          existingIdx !== undefined &&
          existingIdx >= 0 &&
          areChatPartsEqual(currentList[existingIdx]!, event.part)
        ) {
          break
        }
        const { list, index } = ensureMutableParts()
        const idx = index.get(event.part.id)
        if (idx === undefined) {
          index.set(event.part.id, list.length)
          clonedIndices!.add(list.length)
          list.push(event.part)
        } else {
          list[idx] = event.part
          clonedIndices!.add(idx)
        }
        waitingPermission = list.some(
          (p) => (p.type === 'permission' || p.type === 'question') && p.status === 'pending'
        )
        liveStatusHint = waitingPermission ? 'waiting' : 'running'
        liveChanged = true
        break
      }
      case 'permission':
      case 'question': {
        const currentList = parts ?? initialLive.parts
        const existingIdx = partIndexById
          ? partIndexById.get(event.part.id)
          : currentList.findIndex((p) => p.id === event.part.id)
        if (
          existingIdx !== undefined &&
          existingIdx >= 0 &&
          areChatPartsEqual(currentList[existingIdx]!, event.part)
        ) {
          break
        }
        const { list, index } = ensureMutableParts()
        const idx = index.get(event.part.id)
        if (idx === undefined) {
          index.set(event.part.id, list.length)
          clonedIndices!.add(list.length)
          list.push(event.part)
        } else {
          list[idx] = event.part
          clonedIndices!.add(idx)
        }
        waitingPermission = true
        liveStatusHint = 'waiting'
        permissionTriggered = true
        liveChanged = true
        break
      }
      case 'text_delta':
      case 'thought_delta': {
        const kind = event.type === 'text_delta' ? 'text' : 'thought'
        const { list, index } = ensureMutableParts()
        const idx = index.get(event.partId)
        if (idx === undefined) {
          index.set(event.partId, list.length)
          clonedIndices!.add(list.length)
          list.push({ type: kind, id: event.partId, text: event.delta })
          liveChanged = true
        } else {
          const existing = list[idx]!
          if (existing.type === kind) {
            if (!clonedIndices!.has(idx)) {
              const cloned = { ...existing, text: existing.text + event.delta }
              list[idx] = cloned
              clonedIndices!.add(idx)
            } else {
              existing.text += event.delta
            }
            liveChanged = true
          }
        }
        break
      }
      default:
        break
    }
  }

  return {
    live: liveChanged
      ? { startedAt, parts: parts ?? initialLive.parts, waitingPermission }
      : initialLive,
    liveChanged,
    liveStatusHint,
    permissionTriggered,
  }
}

function sortChats(list: AcpChatSummary[]): AcpChatSummary[] {
  return [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    return b.updatedAt.localeCompare(a.updatedAt)
  })
}

const SESSION_MODE_STORAGE_KEY = 'agentboard-default-session-mode'
const CHAT_ALERT_DEDUPE_MS = 4000
const lastChatAlertAt = new Map<string, number>()

/** Deduplicates completion/permission sound triggers between SSE stream events and WS agent-notification. */
export function claimChatAlertSound(chatId: string, kind: 'completion' | 'permission'): boolean {
  const key = `${kind}:${chatId}`
  const now = Date.now()
  const prev = lastChatAlertAt.get(key)
  if (prev !== undefined && now - prev < CHAT_ALERT_DEDUPE_MS) {
    return false
  }
  lastChatAlertAt.set(key, now)
  return true
}

/**
 * The server says the turn is over while this page still shows it. A live stream normally
 * delivers the reply itself; one that is gone or died silently never will, so fetch it.
 */
function recoverMissedEnd(get: () => ChatStoreState, chatId: string): void {
  const generation = streamGenerations.get(chatId)
  const startedAt = get().liveTurns[chatId]?.startedAt
  const fetchReply = async () => {
    const { chats, detailsById, loadChatDetail } = get()
    if (!detailsById[chatId]) return
    const systemUser = chats.find((c) => c.id === chatId)?.systemUser
    await loadChatDetail(chatId, systemUser, { force: true, silent: true })
    if (streamGenerations.get(chatId) === generation && !get().liveTurns[chatId]) {
      closeActiveStream(chatId)
    }
  }
  if (!activeStreams.has(chatId)) {
    queueMicrotask(() => void fetchReply())
    return
  }
  setTimeout(() => {
    if (streamGenerations.get(chatId) !== generation) return
    if (startedAt !== undefined && get().liveTurns[chatId]?.startedAt === startedAt) {
      void fetchReply()
    }
  }, MISSED_END_GRACE_MS)
}

function readInitialSessionMode(): SessionBackendMode {
  try {
    const raw = safeStorage.getItem(SESSION_MODE_STORAGE_KEY)
    return raw === 'tmux' ? 'tmux' : 'acp'
  } catch {
    return 'acp'
  }
}

export const useChatStore = create<ChatStoreState>((set, get) => ({
  agents: [],
  agentsLoaded: false,
  chats: [],
  chatsLoaded: false,
  detailsById: {},
  liveTurns: {},
  loadingChatIds: {},
  loadingOlderByChatId: {},
  loadingNewerByChatId: {},
  errorByChatId: {},
  selectedChatId: null,
  unreadChatIds: [],
  lastCompletedChatEvent: null,
  defaultSessionMode: readInitialSessionMode(),

  setSelectedChatId: (selectedChatId) =>
    set((state) => ({
      selectedChatId,
      unreadChatIds:
        selectedChatId && state.unreadChatIds.includes(selectedChatId)
          ? state.unreadChatIds.filter((id) => id !== selectedChatId)
          : state.unreadChatIds,
    })),
  markChatUnread: (chatId) =>
    set((state) =>
      state.unreadChatIds.includes(chatId)
        ? state
        : { unreadChatIds: [...state.unreadChatIds, chatId] }
    ),
  clearChatUnread: (chatId) =>
    set((state) =>
      state.unreadChatIds.includes(chatId)
        ? { unreadChatIds: state.unreadChatIds.filter((id) => id !== chatId) }
        : state
    ),
  noteChatCompleted: (chatId) =>
    set((state) => {
      const viewedNow = state.selectedChatId === chatId && isPageVisible()
      const nextUnread =
        viewedNow || state.unreadChatIds.includes(chatId)
          ? state.unreadChatIds
          : [...state.unreadChatIds, chatId]
      const clearStaleLive = !activeStreams.has(chatId) && Boolean(state.liveTurns[chatId])
      let nextLiveTurns = state.liveTurns
      let nextChats = state.chats
      let nextDetailsById = state.detailsById
      if (clearStaleLive) {
        nextLiveTurns = { ...state.liveTurns }
        delete nextLiveTurns[chatId]
        nextChats = state.chats.map((c) =>
          c.id === chatId && c.liveStatus !== 'idle' ? { ...c, liveStatus: 'idle' as const } : c
        )
        const existingDetail = state.detailsById[chatId]
        if (existingDetail) {
          nextDetailsById = {
            ...state.detailsById,
            [chatId]: { ...existingDetail, liveStatus: 'idle', activeTurn: null },
          }
        }
      }
      return {
        unreadChatIds: nextUnread,
        liveTurns: nextLiveTurns,
        chats: nextChats,
        detailsById: nextDetailsById,
        lastCompletedChatEvent: {
          chatId,
          nonce: (state.lastCompletedChatEvent?.nonce ?? 0) + 1,
        },
      }
    }),
  applyChatStatusUpdate: ({ chatId, liveStatus, activeBackgroundTaskCount, updatedAt }) => {
    if (liveStatus === 'idle' && get().liveTurns[chatId]) recoverMissedEnd(get, chatId)
    set((state) => {
      const hasActiveStream = activeStreams.has(chatId)
      const existingChat = state.chats.find((c) => c.id === chatId)
      const existingDetail = state.detailsById[chatId]
      const existingLive = state.liveTurns[chatId]

      let nextLiveTurns = state.liveTurns
      if (liveStatus === 'idle' && existingLive && !hasActiveStream) {
        nextLiveTurns = { ...state.liveTurns }
        delete nextLiveTurns[chatId]
      } else if (liveStatus === 'waiting' && existingLive && !existingLive.waitingPermission) {
        nextLiveTurns = {
          ...state.liveTurns,
          [chatId]: { ...existingLive, waitingPermission: true },
        }
      } else if (liveStatus === 'running' && existingLive && existingLive.waitingPermission) {
        nextLiveTurns = {
          ...state.liveTurns,
          [chatId]: { ...existingLive, waitingPermission: false },
        }
      }

      const nextChats = existingChat
        ? state.chats.map((c) =>
            c.id === chatId
              ? {
                  ...c,
                  liveStatus,
                  activeBackgroundTaskCount,
                  updatedAt: updatedAt && updatedAt > c.updatedAt ? updatedAt : c.updatedAt,
                }
              : c
          )
        : state.chats

      const nextDetailsById = existingDetail
        ? {
            ...state.detailsById,
            [chatId]: {
              ...existingDetail,
              liveStatus,
              activeBackgroundTaskCount,
              activeTurn:
                liveStatus === 'idle' && !hasActiveStream ? null : existingDetail.activeTurn,
              updatedAt:
                updatedAt && updatedAt > existingDetail.updatedAt
                  ? updatedAt
                  : existingDetail.updatedAt,
            },
          }
        : state.detailsById

      return {
        chats: nextChats,
        detailsById: nextDetailsById,
        liveTurns: nextLiveTurns,
      }
    })
  },
  setDefaultSessionMode: (defaultSessionMode) => {
    try {
      safeStorage.setItem(SESSION_MODE_STORAGE_KEY, defaultSessionMode)
    } catch {
      // Ignore storage write errors in restricted contexts.
    }
    set({ defaultSessionMode })
  },

  clearError: (chatId) =>
    set((state) => ({
      errorByChatId: { ...state.errorByChatId, [chatId]: null },
    })),

  loadAgents: async (systemUser) => {
    try {
      const agents = await fetchAcpAgents(systemUser)
      set({ agents, agentsLoaded: true })
    } catch {
      set({ agentsLoaded: true })
    }
  },

  loadChats: async (options) => {
    const startVersion = chatsListVersion
    const startMutationVersions = new Map(chatMutationVersions)
    // Hydrate locally cached chat summaries immediately on first load after refresh.
    if (!get().chatsLoaded && get().chats.length === 0) {
      const cachedList = await readCachedChatList(options.systemUser, options.slot)
      if (cachedList && cachedList.length > 0 && get().chats.length === 0) {
        set({ chats: sortChats(cachedList.filter((c) => !deletedChatIds.has(c.id))) })
      }
    }
    try {
      const fetched = await fetchChats(options)
      let selectedRunningToSync: string | null = null
      let sortedMerged: AcpChatSummary[] = []
      const endedUnseen: string[] = []
      set((state) => {
        const fetchedIds = new Set(fetched.map((c) => c.id))
        let nextLiveTurns = state.liveTurns
        let nextDetailsById = state.detailsById
        const merged = fetched
          .filter((c) => !deletedChatIds.has(c.id))
          .map((c) => {
            const live = state.liveTurns[c.id]
            const mutatedDuringFetch =
              getChatMutationVersion(c.id) !== (startMutationVersions.get(c.id) ?? 0)
            const hasStream = activeStreams.has(c.id)
            if (live && c.liveStatus === 'idle') {
              // Only keep local live state over server `idle` when an SSE stream or
              // send/promote mutation is actively in flight; otherwise clear stale liveTurn.
              if (hasStream || mutatedDuringFetch) {
                if (!mutatedDuringFetch) endedUnseen.push(c.id)
                return {
                  ...c,
                  liveStatus: live.waitingPermission ? ('waiting' as const) : ('running' as const),
                }
              }
              if (nextLiveTurns === state.liveTurns) {
                nextLiveTurns = { ...state.liveTurns }
              }
              delete nextLiveTurns[c.id]
              endedUnseen.push(c.id)
              const cachedDetail = nextDetailsById[c.id]
              if (cachedDetail && (cachedDetail.liveStatus !== 'idle' || cachedDetail.activeTurn)) {
                if (nextDetailsById === state.detailsById) {
                  nextDetailsById = { ...state.detailsById }
                }
                nextDetailsById[c.id] = {
                  ...cachedDetail,
                  liveStatus: 'idle',
                  activeTurn: null,
                  activeBackgroundTaskCount: c.activeBackgroundTaskCount,
                }
              }
              return c
            }
            if (c.liveStatus !== 'idle' && c.id === state.selectedChatId && !hasStream) {
              selectedRunningToSync = c.id
            }
            const cachedDetail = nextDetailsById[c.id]
            if (
              cachedDetail &&
              (cachedDetail.liveStatus !== c.liveStatus ||
                cachedDetail.activeBackgroundTaskCount !== c.activeBackgroundTaskCount)
            ) {
              if (nextDetailsById === state.detailsById) {
                nextDetailsById = { ...state.detailsById }
              }
              nextDetailsById[c.id] = {
                ...cachedDetail,
                liveStatus: c.liveStatus,
                activeBackgroundTaskCount: c.activeBackgroundTaskCount,
              }
            }
            return c
          })

        if (chatsListVersion !== startVersion) {
          for (const localChat of state.chats) {
            if (
              !fetchedIds.has(localChat.id) &&
              !deletedChatIds.has(localChat.id) &&
              slotMatchesChat(localChat.slot, options.slot)
            ) {
              merged.push(localChat)
            }
          }
        }

        sortedMerged = sortChats(merged)
        return {
          chats: sortedMerged,
          chatsLoaded: true,
          liveTurns: nextLiveTurns,
          detailsById: nextDetailsById,
        }
      })
      void writeCachedChatList(options.systemUser, options.slot, sortedMerged)
      if (selectedRunningToSync) {
        void get().loadChatDetail(selectedRunningToSync, options.systemUser, {
          force: true,
          silent: true,
        })
      }
      for (const chatId of endedUnseen) recoverMissedEnd(get, chatId)
    } catch {
      set({ chatsLoaded: true })
    }
  },

  loadChatDetail: async (chatId, systemUser, options) => {
    const state = get()
    const cached = state.detailsById[chatId]
    const summary = state.chats.find((c) => c.id === chatId)
    const lastSynced = lastDetailSyncAt.get(chatId) ?? 0
    const recentlySynced = Date.now() - lastSynced < DETAIL_FRESH_TTL_MS
    if (
      !options?.force &&
      cached &&
      summary &&
      recentlySynced &&
      cached.updatedAt === summary.updatedAt &&
      cached.liveStatus === 'idle' &&
      summary.liveStatus === 'idle' &&
      !state.liveTurns[chatId]
    ) {
      return cached
    }

    // A forced load means something changed: joining a request that began earlier could
    // return the state before that change, or wait forever on a dead connection.
    const existingPromise = inFlightDetailLoads.get(chatId)
    if (existingPromise && !options?.force) {
      return existingPromise
    }

    const startVersion = getChatMutationVersion(chatId)
    const seq = (startedDetailSeq.get(chatId) ?? 0) + 1
    startedDetailSeq.set(chatId, seq)
    const isSuperseded = () => (appliedDetailSeq.get(chatId) ?? 0) > seq
    const retryAttempt = options?.retryAttempt ?? 0

    const request = (async (): Promise<AcpChatDetail | null> => {
      let hasLocalDetail = Boolean(get().detailsById[chatId])
      if (!hasLocalDetail) {
        const diskCached = await readCachedChatDetail(chatId)
        if (diskCached && !get().detailsById[chatId] && !deletedChatIds.has(chatId)) {
          hasLocalDetail = true
          set((s) => ({
            detailsById: { ...s.detailsById, [chatId]: diskCached },
          }))
          // Always check with the server below: a cached copy can miss a reply that finished
          // while the page was in the background and still carry the same `updatedAt`.
        }
      }

      const showLoading = !hasLocalDetail && !options?.silent
      if (showLoading) {
        set((s) => ({
          loadingChatIds: { ...s.loadingChatIds, [chatId]: true },
          errorByChatId: { ...s.errorByChatId, [chatId]: null },
        }))
      }
      let shouldFollowUpSync = false
      const timeoutMs = options?.silent
        ? SILENT_LOAD_TIMEOUT_MS * 2 ** retryAttempt
        : DETAIL_LOAD_TIMEOUT_MS

      const applyStreamedDetailState = (
        meta: Omit<AcpChatDetail, 'messages'>,
        chunkMessages: AcpChatDetail['messages'],
        direction: ChatLoadOrder,
        chunkIndex: number,
        flags: { hasMoreMessages: boolean; hasMoreNewerMessages: boolean; totalMessages: number },
        mutatedDuringFlight: boolean,
        incrementalAppend: boolean
      ): { shouldAttachStream: boolean; persistedDetail: AcpChatDetail } => {
        let shouldAttachStream = false
        let persistedDetail!: AcpChatDetail
        set((s) => {
          const existing = s.detailsById[chatId]
          let nextMessages: AcpChatDetail['messages']
          if (chunkIndex === 0) {
            if (incrementalAppend && existing) {
              nextMessages = mergeStreamChunkMessages(existing.messages, chunkMessages, direction)
            } else if (existing && mutatedDuringFlight) {
              const merged = mergeChatDetailMessages(chunkMessages, existing.messages, {
                preserveNewerLocal: true,
                serverHasMore: flags.hasMoreMessages,
                existingHasMore: existing.hasMoreMessages,
                serverTotalMessages: flags.totalMessages,
              })
              nextMessages = merged.messages
            } else {
              nextMessages = [...chunkMessages]
            }
          } else {
            const base = existing?.messages ?? []
            nextMessages = mergeStreamChunkMessages(base, chunkMessages, direction)
          }

          const nextLive = { ...s.liveTurns }
          if (meta.activeTurn) {
            const currentLive = s.liveTurns[chatId]
            const hasStream = activeStreams.has(chatId)
            if (
              currentLive &&
              currentLive.startedAt === meta.activeTurn.startedAt &&
              (hasStream || currentLive.parts.length >= meta.activeTurn.parts.length) &&
              currentLive.parts.length >= meta.activeTurn.parts.length
            ) {
              nextLive[chatId] = currentLive
            } else {
              nextLive[chatId] = {
                startedAt: meta.activeTurn.startedAt,
                parts: meta.activeTurn.parts,
                waitingPermission: meta.activeTurn.waitingPermission,
              }
            }
            if (!hasStream) shouldAttachStream = true
          } else if (!mutatedDuringFlight && chunkIndex === 0) {
            delete nextLive[chatId]
          }

          const effectiveQueued =
            mutatedDuringFlight &&
            existing?.queuedMessages &&
            existing.queuedMessages.length > 0 &&
            (!meta.queuedMessages || meta.queuedMessages.length === 0)
              ? existing.queuedMessages
              : meta.queuedMessages

          const activeLive = nextLive[chatId]
          const effectiveLiveStatus = activeLive
            ? activeLive.waitingPermission
              ? ('waiting' as const)
              : ('running' as const)
            : meta.liveStatus

          const effectiveHasMoreOlder =
            incrementalAppend && existing?.hasMoreMessages !== undefined
              ? existing.hasMoreMessages
              : flags.hasMoreMessages

          const mergedDetail: AcpChatDetail = {
            ...meta,
            liveStatus: effectiveLiveStatus,
            messages: nextMessages,
            hasMoreMessages: effectiveHasMoreOlder,
            hasMoreNewerMessages: flags.hasMoreNewerMessages,
            totalMessages: flags.totalMessages,
            activeTurn: activeLive ?? meta.activeTurn,
            queuedMessages: effectiveQueued,
            updatedAt:
              existing && mutatedDuringFlight && existing.updatedAt > meta.updatedAt
                ? existing.updatedAt
                : meta.updatedAt,
          }
          persistedDetail = mergedDetail

          const summaryItem: AcpChatSummary = {
            id: mergedDetail.id,
            systemUser: mergedDetail.systemUser,
            slot: mergedDetail.slot,
            agentId: mergedDetail.agentId,
            acpSessionId: mergedDetail.acpSessionId,
            cwd: mergedDetail.cwd,
            title: mergedDetail.title,
            pinned: mergedDetail.pinned,
            archived: mergedDetail.archived,
            modeId: mergedDetail.modeId,
            configOptions: mergedDetail.configOptions,
            modes: mergedDetail.modes,
            commands: mergedDetail.commands,
            liveStatus: mergedDetail.liveStatus,
            activeBackgroundTaskCount: mergedDetail.activeBackgroundTaskCount,
            lastMessagePreview: mergedDetail.lastMessagePreview,
            createdAt: mergedDetail.createdAt,
            updatedAt: mergedDetail.updatedAt,
          }
          const exists = s.chats.some((c) => c.id === chatId)
          const nextChats = exists
            ? s.chats.map((c) => (c.id === chatId ? summaryItem : c))
            : [summaryItem, ...s.chats]

          return {
            detailsById: { ...s.detailsById, [chatId]: mergedDetail },
            liveTurns: nextLive,
            chats: sortChats(nextChats),
            loadingChatIds: s.loadingChatIds[chatId]
              ? { ...s.loadingChatIds, [chatId]: false }
              : s.loadingChatIds,
          }
        })
        return { shouldAttachStream, persistedDetail }
      }

      try {
        const plan = options?.order
          ? {
              order: options.order,
              anchorId: options.anchorId,
              afterId: options.afterId,
            }
          : resolveViewportLoadPlan(getChatScrollPosition(chatId), get().detailsById[chatId])

        let streamMeta: Omit<AcpChatDetail, 'messages'> | null = null
        let sawAnyChunk = false
        let lastPersisted: AcpChatDetail | null = null
        let attachedStream = false
        const incrementalAppend = Boolean(plan.order === 'forward' && plan.afterId)

        let streamSucceeded = false
        try {
          await streamChatLoadApi(
            chatId,
            {
              systemUser,
              order: plan.order,
              anchorId: plan.anchorId,
              afterId: plan.afterId,
              timeoutMs,
            },
            {
              onMeta: (frame) => {
                if (isSuperseded()) return
                appliedDetailSeq.set(chatId, seq)
                streamMeta = frame.chat
              },
              onChunk: (frame, chunkIndex) => {
                if (isSuperseded() || !streamMeta) return
                sawAnyChunk = true
                const mutatedDuringFlight = getChatMutationVersion(chatId) !== startVersion
                if (mutatedDuringFlight) shouldFollowUpSync = true
                const res = applyStreamedDetailState(
                  streamMeta,
                  frame.messages,
                  frame.direction,
                  chunkIndex,
                  {
                    hasMoreMessages: frame.hasMoreMessages,
                    hasMoreNewerMessages: frame.hasMoreNewerMessages,
                    totalMessages: frame.totalMessages,
                  },
                  mutatedDuringFlight,
                  incrementalAppend
                )
                lastPersisted = res.persistedDetail
                if (res.shouldAttachStream && !attachedStream) {
                  attachedStream = true
                  get().attachStream(chatId, systemUser)
                }
              },
              onDone: (frame) => {
                if (isSuperseded() || !streamMeta) return
                const mutatedDuringFlight = getChatMutationVersion(chatId) !== startVersion
                if (mutatedDuringFlight) shouldFollowUpSync = true
                else lastDetailSyncAt.set(chatId, Date.now())
                if (!sawAnyChunk) {
                  const res = applyStreamedDetailState(
                    streamMeta,
                    [],
                    plan.order,
                    0,
                    {
                      hasMoreMessages: frame.hasMoreMessages,
                      hasMoreNewerMessages: frame.hasMoreNewerMessages,
                      totalMessages: frame.totalMessages,
                    },
                    mutatedDuringFlight,
                    incrementalAppend
                  )
                  lastPersisted = res.persistedDetail
                  if (res.shouldAttachStream && !attachedStream) {
                    attachedStream = true
                    get().attachStream(chatId, systemUser)
                  }
                } else {
                  set((s) => {
                    const cur = s.detailsById[chatId]
                    if (!cur) return s
                    const updated: AcpChatDetail = {
                      ...cur,
                      hasMoreMessages:
                        incrementalAppend && cur.hasMoreMessages !== undefined
                          ? cur.hasMoreMessages
                          : frame.hasMoreMessages,
                      hasMoreNewerMessages: frame.hasMoreNewerMessages,
                      totalMessages: frame.totalMessages,
                    }
                    lastPersisted = updated
                    return {
                      detailsById: { ...s.detailsById, [chatId]: updated },
                    }
                  })
                }
              },
            }
          )
          streamSucceeded = Boolean(streamMeta)
        } catch (streamErr) {
          if (!(streamErr instanceof StreamLoadUnsupportedError)) {
            throw streamErr
          }
        }

        if (streamSucceeded) {
          if (lastPersisted) {
            scheduleCachedChatDetailWrite(lastPersisted)
          }
          return get().detailsById[chatId] ?? null
        }

        const detail = await fetchChatDetail(chatId, systemUser, { timeoutMs })
        if (isSuperseded()) return get().detailsById[chatId] ?? detail
        appliedDetailSeq.set(chatId, seq)
        const mutatedDuringFlight = getChatMutationVersion(chatId) !== startVersion
        if (mutatedDuringFlight) {
          shouldFollowUpSync = true
        } else {
          lastDetailSyncAt.set(chatId, Date.now())
        }

        let shouldAttachStream = false
        let persistedDetail: AcpChatDetail | null = null
        set((s) => {
          const existing = s.detailsById[chatId]
          const mergedResult = existing
            ? mergeChatDetailMessages(detail.messages, existing.messages, {
                preserveNewerLocal: mutatedDuringFlight,
                serverHasMore: detail.hasMoreMessages,
                existingHasMore: existing.hasMoreMessages,
                serverTotalMessages: detail.totalMessages,
              })
            : { messages: detail.messages, hasMoreMessages: detail.hasMoreMessages }
          const mergedMessages = mergedResult.messages

          const nextLive = { ...s.liveTurns }
          if (detail.activeTurn) {
            const currentLive = s.liveTurns[chatId]
            const hasStream = activeStreams.has(chatId)
            // Keep fresher local streaming parts if stream is already attached for this turn
            if (
              currentLive &&
              currentLive.startedAt === detail.activeTurn.startedAt &&
              (hasStream || currentLive.parts.length >= detail.activeTurn.parts.length) &&
              currentLive.parts.length >= detail.activeTurn.parts.length
            ) {
              nextLive[chatId] = currentLive
            } else {
              nextLive[chatId] = {
                startedAt: detail.activeTurn.startedAt,
                parts: detail.activeTurn.parts,
                waitingPermission: detail.activeTurn.waitingPermission,
              }
            }
            if (!hasStream) {
              shouldAttachStream = true
            }
          } else if (!mutatedDuringFlight) {
            delete nextLive[chatId]
          }

          const effectiveQueued =
            mutatedDuringFlight &&
            existing?.queuedMessages &&
            existing.queuedMessages.length > 0 &&
            (!detail.queuedMessages || detail.queuedMessages.length === 0)
              ? existing.queuedMessages
              : detail.queuedMessages

          const activeLive = nextLive[chatId]
          const effectiveLiveStatus = activeLive
            ? activeLive.waitingPermission
              ? ('waiting' as const)
              : ('running' as const)
            : detail.liveStatus

          const mergedDetail: AcpChatDetail = {
            ...detail,
            liveStatus: effectiveLiveStatus,
            messages: mergedMessages,
            hasMoreMessages: mergedResult.hasMoreMessages,
            activeTurn: activeLive ?? detail.activeTurn,
            queuedMessages: effectiveQueued,
            updatedAt:
              existing && mutatedDuringFlight && existing.updatedAt > detail.updatedAt
                ? existing.updatedAt
                : detail.updatedAt,
          }
          persistedDetail = mergedDetail

          const summaryItem: AcpChatSummary = {
            id: mergedDetail.id,
            systemUser: mergedDetail.systemUser,
            slot: mergedDetail.slot,
            agentId: mergedDetail.agentId,
            acpSessionId: mergedDetail.acpSessionId,
            cwd: mergedDetail.cwd,
            title: mergedDetail.title,
            pinned: mergedDetail.pinned,
            archived: mergedDetail.archived,
            modeId: mergedDetail.modeId,
            configOptions: mergedDetail.configOptions,
            modes: mergedDetail.modes,
            commands: mergedDetail.commands,
            liveStatus: mergedDetail.liveStatus,
            activeBackgroundTaskCount: mergedDetail.activeBackgroundTaskCount,
            lastMessagePreview: mergedDetail.lastMessagePreview,
            createdAt: mergedDetail.createdAt,
            updatedAt: mergedDetail.updatedAt,
          }
          const exists = s.chats.some((c) => c.id === chatId)
          const nextChats = exists
            ? s.chats.map((c) => (c.id === chatId ? summaryItem : c))
            : [summaryItem, ...s.chats]

          return {
            detailsById: { ...s.detailsById, [chatId]: mergedDetail },
            liveTurns: nextLive,
            chats: sortChats(nextChats),
            loadingChatIds: s.loadingChatIds[chatId]
              ? { ...s.loadingChatIds, [chatId]: false }
              : s.loadingChatIds,
          }
        })

        if (persistedDetail) {
          scheduleCachedChatDetailWrite(persistedDetail)
        }
        if (shouldAttachStream) {
          get().attachStream(chatId, systemUser)
        }
        return get().detailsById[chatId] ?? detail
      } catch (err) {
        if (isSuperseded()) return get().detailsById[chatId] ?? null
        const retryDelay = SILENT_LOAD_RETRY_DELAYS_MS[retryAttempt]
        if (options?.silent && retryDelay !== undefined) {
          setTimeout(() => {
            if (startedDetailSeq.get(chatId) !== seq || !get().detailsById[chatId]) return
            void get().loadChatDetail(chatId, systemUser, {
              force: true,
              silent: true,
              retryAttempt: retryAttempt + 1,
            })
          }, retryDelay)
        }
        const message = err instanceof Error ? err.message : String(err)
        set((s) => ({
          loadingChatIds: showLoading
            ? { ...s.loadingChatIds, [chatId]: false }
            : s.loadingChatIds,
          errorByChatId: options?.silent
            ? s.errorByChatId
            : { ...s.errorByChatId, [chatId]: message },
        }))
        return null
      } finally {
        if (startedDetailSeq.get(chatId) === seq) inFlightDetailLoads.delete(chatId)
        if (shouldFollowUpSync && !options?.silent) {
          queueMicrotask(() => {
            void get().loadChatDetail(chatId, systemUser, { force: true, silent: true })
          })
        }
      }
    })()

    inFlightDetailLoads.set(chatId, request)
    return request
  },

  loadOlderMessages: async (chatId, systemUser, options) => {
    const state = get()
    const detail = state.detailsById[chatId]
    if (!detail || !detail.hasMoreMessages || state.loadingOlderByChatId[chatId]) return 0
    const oldest = detail.messages[0]
    if (!oldest) return 0

    set((s) => ({
      loadingOlderByChatId: { ...s.loadingOlderByChatId, [chatId]: true },
    }))
    try {
      const page = await fetchOlderChatMessagesApi(chatId, {
        systemUser,
        beforeId: oldest.id,
        limit: 30,
      })
      const currentBeforeSet = get().detailsById[chatId]
      let freshCount = 0
      if (currentBeforeSet) {
        const existingIds = new Set(currentBeforeSet.messages.map((m) => m.id))
        freshCount = page.messages.filter((m) => !existingIds.has(m.id)).length
      }
      if (freshCount > 0) {
        options?.onBeforeCommit?.()
      }
      let updatedDetail: AcpChatDetail | null = null
      set((s) => {
        const cur = s.detailsById[chatId]
        if (!cur) return { loadingOlderByChatId: { ...s.loadingOlderByChatId, [chatId]: false } }
        const existingIds = new Set(cur.messages.map((m) => m.id))
        const fresh = page.messages.filter((m) => !existingIds.has(m.id))
        updatedDetail = {
          ...cur,
          messages: [...fresh, ...cur.messages],
          hasMoreMessages: page.hasMore,
          totalMessages: page.total,
        }
        return {
          detailsById: {
            ...s.detailsById,
            [chatId]: updatedDetail,
          },
          loadingOlderByChatId: { ...s.loadingOlderByChatId, [chatId]: false },
        }
      })
      if (updatedDetail) {
        scheduleCachedChatDetailWrite(updatedDetail)
      }
      return freshCount
    } catch {
      set((s) => ({
        loadingOlderByChatId: { ...s.loadingOlderByChatId, [chatId]: false },
      }))
      return 0
    }
  },

  loadNewerMessages: async (chatId, systemUser) => {
    const state = get()
    const detail = state.detailsById[chatId]
    if (!detail || !detail.hasMoreNewerMessages || state.loadingNewerByChatId[chatId]) return 0
    const newest = detail.messages[detail.messages.length - 1]
    if (!newest) return 0

    set((s) => ({
      loadingNewerByChatId: { ...s.loadingNewerByChatId, [chatId]: true },
    }))
    try {
      const page = await fetchNewerChatMessagesApi(chatId, {
        systemUser,
        afterId: newest.id,
        limit: 30,
      })
      let freshCount = 0
      let updatedDetail: AcpChatDetail | null = null
      set((s) => {
        const cur = s.detailsById[chatId]
        if (!cur) return { loadingNewerByChatId: { ...s.loadingNewerByChatId, [chatId]: false } }
        const existingIds = new Set(cur.messages.map((m) => m.id))
        freshCount = page.messages.filter((m) => !existingIds.has(m.id)).length
        const merged = mergeStreamChunkMessages(cur.messages, page.messages, 'forward')
        updatedDetail = {
          ...cur,
          messages: merged,
          hasMoreNewerMessages: page.hasMoreNewer,
          totalMessages: page.total,
        }
        return {
          detailsById: {
            ...s.detailsById,
            [chatId]: updatedDetail,
          },
          loadingNewerByChatId: { ...s.loadingNewerByChatId, [chatId]: false },
        }
      })
      if (updatedDetail) {
        scheduleCachedChatDetailWrite(updatedDetail)
      }
      return freshCount
    } catch {
      set((s) => ({
        loadingNewerByChatId: { ...s.loadingNewerByChatId, [chatId]: false },
      }))
      return 0
    }
  },

  createChat: async (input) => {
    const chat = await createChatApi(input)
    deletedChatIds.delete(chat.id)
    chatsListVersion += 1
    bumpChatMutationVersion(chat.id)
    lastDetailSyncAt.set(chat.id, Date.now())
    const detail: AcpChatDetail = {
      ...chat,
      messages: [],
      activeTurn: null,
    }
    set((state) => ({
      chats: sortChats([chat, ...state.chats.filter((c) => c.id !== chat.id)]),
      detailsById: { ...state.detailsById, [chat.id]: detail },
      selectedChatId: chat.id,
    }))
    return chat
  },

  updateChat: async (chatId, patch) => {
    set((state) => ({
      errorByChatId: { ...state.errorByChatId, [chatId]: null },
    }))
    try {
      const updated = await updateChatApi(chatId, patch)
      set((state) => {
        const existingDetail = state.detailsById[chatId]
        return {
          chats: sortChats(state.chats.map((c) => (c.id === chatId ? updated : c))),
          detailsById: existingDetail
            ? {
                ...state.detailsById,
                [chatId]: {
                  ...existingDetail,
                  ...updated,
                },
              }
            : state.detailsById,
        }
      })
      const updatedDetail = get().detailsById[chatId]
      if (updatedDetail) scheduleCachedChatDetailWrite(updatedDetail)
      return updated
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      set((state) => ({
        errorByChatId: { ...state.errorByChatId, [chatId]: message },
      }))
      throw err
    }
  },

  deleteChat: async (chatId, systemUser) => {
    closeActiveStream(chatId)
    deletedChatIds.add(chatId)
    chatsListVersion += 1
    bumpChatMutationVersion(chatId)
    lastDetailSyncAt.delete(chatId)
    void deleteCachedChatDetail(chatId)
    deleteChatScrollPosition(chatId)
    await deleteChatApi(chatId, systemUser)
    set((state) => {
      const nextDetails = { ...state.detailsById }
      delete nextDetails[chatId]
      const nextLive = { ...state.liveTurns }
      delete nextLive[chatId]
      return {
        chats: state.chats.filter((c) => c.id !== chatId),
        detailsById: nextDetails,
        liveTurns: nextLive,
        selectedChatId: state.selectedChatId === chatId ? null : state.selectedChatId,
      }
    })
  },

  forkChat: async (chatId, systemUser) => {
    const forked = await forkChatApi(chatId, systemUser)
    deletedChatIds.delete(forked.id)
    chatsListVersion += 1
    bumpChatMutationVersion(forked.id)
    set((state) => ({
      chats: sortChats([forked, ...state.chats.filter((c) => c.id !== forked.id)]),
      selectedChatId: forked.id,
    }))
    void get().loadChatDetail(forked.id, systemUser, { force: true })
    return forked
  },

  resetChatContext: async (chatId, systemUser) => {
    closeActiveStream(chatId)
    bumpChatMutationVersion(chatId)
    const { chat, systemMessage } = await resetChatContextApi(chatId, systemUser)
    bumpChatMutationVersion(chatId)
    set((state) => {
      const existingDetail = state.detailsById[chatId]
      const nextLive = { ...state.liveTurns }
      delete nextLive[chatId]
      return {
        chats: sortChats(state.chats.map((c) => (c.id === chatId ? chat : c))),
        detailsById: existingDetail
          ? {
              ...state.detailsById,
              [chatId]: {
                ...existingDetail,
                ...chat,
                activeTurn: null,
                queuedMessages: [],
                messages: [...existingDetail.messages, systemMessage],
              },
            }
          : state.detailsById,
        liveTurns: nextLive,
      }
    })
    const detailAfterReset = get().detailsById[chatId]
    if (detailAfterReset) scheduleCachedChatDetailWrite(detailAfterReset)
    return chat
  },

  rewindChat: async (chatId, input) => {
    bumpChatMutationVersion(chatId)
    const result = await rewindChatApi(chatId, input)
    if (!result.rewound) return result
    bumpChatMutationVersion(chatId)
    const removed = new Set(result.removedMessageIds)
    set((state) => {
      const existingDetail = state.detailsById[chatId]
      const chat = result.chat
      return {
        chats: chat ? sortChats(state.chats.map((c) => (c.id === chatId ? chat : c))) : state.chats,
        detailsById: existingDetail
          ? {
              ...state.detailsById,
              [chatId]: {
                ...existingDetail,
                ...chat,
                messages: existingDetail.messages.filter((m) => !removed.has(m.id)),
                totalMessages:
                  existingDetail.totalMessages !== undefined
                    ? Math.max(0, existingDetail.totalMessages - removed.size)
                    : undefined,
              },
            }
          : state.detailsById,
      }
    })
    const detailAfterRewind = get().detailsById[chatId]
    if (detailAfterRewind) scheduleCachedChatDetailWrite(detailAfterRewind)
    return result
  },

  resumeSession: async (chatId, input) => {
    const result = await resumeChatSessionApi(chatId, input)
    const { chat, detail } = result
    deletedChatIds.delete(chat.id)
    chatsListVersion += 1
    bumpChatMutationVersion(chat.id)
    lastDetailSyncAt.set(chat.id, Date.now())
    set((state) => {
      const exists = state.chats.some((c) => c.id === chat.id)
      const nextChats = exists
        ? state.chats.map((c) => (c.id === chat.id ? chat : c))
        : [chat, ...state.chats]
      return {
        chats: sortChats(nextChats),
        detailsById: {
          ...state.detailsById,
          [chat.id]: detail,
        },
        selectedChatId: chat.id,
      }
    })
    scheduleCachedChatDetailWrite(detail)
    return result
  },

  sendMessage: async (chatId, input, options) => {
    bumpChatMutationVersion(chatId)
    set((state) => ({
      errorByChatId: { ...state.errorByChatId, [chatId]: null },
    }))
    try {
      const result = await sendChatMessageApi(chatId, input, options)
      const { userMessage, previousMessage, chat, queued, queuedMessages } = result
      bumpChatMutationVersion(chatId)
      const hadDetail = Boolean(get().detailsById[chatId])
      if (queued || !userMessage) {
        set((state) => {
          const existingDetail = state.detailsById[chatId]
          const existsInChats = state.chats.some((c) => c.id === chatId)
          const nextChats = existsInChats
            ? state.chats.map((c) => (c.id === chatId ? { ...c, ...chat } : c))
            : [chat, ...state.chats]
          return {
            chats: sortChats(nextChats),
            detailsById: existingDetail
              ? {
                  ...state.detailsById,
                  [chatId]: {
                    ...existingDetail,
                    ...chat,
                    queuedMessages: queuedMessages ?? existingDetail.queuedMessages ?? [],
                  },
                }
              : state.detailsById,
          }
        })
        if (!hadDetail) {
          void get().loadChatDetail(chatId, input.systemUser, { force: true, silent: true })
        }
        if (!activeStreams.has(chatId)) {
          get().attachStream(chatId, input.systemUser)
        }
        return
      }
      let alreadyAppliedByStream = false
      set((state) => {
        const existingDetail = state.detailsById[chatId]
        const existingMessages = existingDetail?.messages ?? []
        alreadyAppliedByStream = existingMessages.some((m) => m.id === userMessage.id)
        let dedupedMessages = existingMessages
        if (previousMessage && !dedupedMessages.some((m) => m.id === previousMessage.id)) {
          dedupedMessages = [...dedupedMessages, previousMessage]
        }
        if (!dedupedMessages.some((m) => m.id === userMessage.id)) {
          dedupedMessages = [...dedupedMessages, userMessage]
        }
        const existingLive = state.liveTurns[chatId]
        const nextLiveTurn =
          alreadyAppliedByStream && existingLive
            ? existingLive
            : { startedAt: Date.now(), parts: [], waitingPermission: false }
        const nextDetail: AcpChatDetail = existingDetail
          ? {
              ...existingDetail,
              ...chat,
              liveStatus: 'running',
              messages: dedupedMessages,
              queuedMessages: queuedMessages ?? existingDetail.queuedMessages ?? [],
            }
          : {
              ...chat,
              liveStatus: 'running',
              messages: previousMessage ? [previousMessage, userMessage] : [userMessage],
              activeTurn: { startedAt: Date.now(), parts: [], waitingPermission: false },
              queuedMessages: queuedMessages ?? [],
            }
        const existsInChats = state.chats.some((c) => c.id === chatId)
        const nextChats = existsInChats
          ? state.chats.map((c) => (c.id === chatId ? { ...chat, liveStatus: 'running' as const } : c))
          : [{ ...chat, liveStatus: 'running' as const }, ...state.chats]
        return {
          chats: sortChats(nextChats),
          detailsById: { ...state.detailsById, [chatId]: nextDetail },
          liveTurns: {
            ...state.liveTurns,
            [chatId]: nextLiveTurn,
          },
        }
      })
      const latestAfterSend = get().detailsById[chatId]
      if (latestAfterSend) {
        scheduleCachedChatDetailWrite(latestAfterSend)
      }
      if (!alreadyAppliedByStream || !activeStreams.has(chatId)) {
        get().attachStream(chatId, input.systemUser)
      }
      if (!hadDetail) {
        void get().loadChatDetail(chatId, input.systemUser, { force: true, silent: true })
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      set((state) => ({
        errorByChatId: { ...state.errorByChatId, [chatId]: message },
      }))
      throw err
    }
  },

  removeQueuedMessage: async (chatId, queuedId, systemUser) => {
    bumpChatMutationVersion(chatId)
    const { queuedMessages } = await removeQueuedMessageApi(chatId, queuedId, systemUser)
    bumpChatMutationVersion(chatId)
    set((state) => {
      const detail = state.detailsById[chatId]
      if (!detail) return state
      return {
        detailsById: {
          ...state.detailsById,
          [chatId]: { ...detail, queuedMessages },
        },
      }
    })
  },

  promoteQueuedMessage: async (chatId, queuedId, systemUser) => {
    bumpChatMutationVersion(chatId)
    set((state) => ({
      errorByChatId: { ...state.errorByChatId, [chatId]: null },
    }))
    try {
      const { started, previousMessage, userMessage, queuedMessages, chat } =
        await promoteQueuedMessageApi(chatId, queuedId, systemUser)
      bumpChatMutationVersion(chatId)
      let alreadyAppliedByStream = false
      set((state) => {
        const existingDetail = state.detailsById[chatId]
        if (!existingDetail) return state
        if (started && userMessage) {
          alreadyAppliedByStream = existingDetail.messages.some((m) => m.id === userMessage.id)
          let dedupedMessages = existingDetail.messages
          if (previousMessage && !dedupedMessages.some((m) => m.id === previousMessage.id)) {
            dedupedMessages = [...dedupedMessages, previousMessage]
          }
          if (!dedupedMessages.some((m) => m.id === userMessage.id)) {
            dedupedMessages = [...dedupedMessages, userMessage]
          }
          const existingLive = state.liveTurns[chatId]
          const nextLiveTurn =
            alreadyAppliedByStream && existingLive
              ? existingLive
              : { startedAt: Date.now(), parts: [], waitingPermission: false }
          return {
            chats: sortChats(
              state.chats.map((c) => (c.id === chatId ? { ...chat, liveStatus: 'running' } : c))
            ),
            detailsById: {
              ...state.detailsById,
              [chatId]: {
                ...existingDetail,
                ...chat,
                liveStatus: 'running',
                messages: dedupedMessages,
                queuedMessages,
              },
            },
            liveTurns: {
              ...state.liveTurns,
              [chatId]: nextLiveTurn,
            },
          }
        }
        return {
          detailsById: {
            ...state.detailsById,
            [chatId]: {
              ...existingDetail,
              ...chat,
              queuedMessages,
            },
          },
        }
      })
      if (started && userMessage) {
        if (!alreadyAppliedByStream || !activeStreams.has(chatId)) {
          get().attachStream(chatId, systemUser)
        }
      } else if (!activeStreams.has(chatId)) {
        get().attachStream(chatId, systemUser)
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      set((state) => ({
        errorByChatId: { ...state.errorByChatId, [chatId]: message },
      }))
      throw err
    }
  },

  answerQuestion: async (chatId, requestId, answers, systemUser) => {
    await answerChatQuestionApi(chatId, { systemUser, requestId, answers })
  },

  answerPermission: async (chatId, requestId, optionId, systemUser) => {
    await answerChatPermissionApi(chatId, { systemUser, requestId, optionId })
  },

  stopTurn: async (chatId, systemUser) => {
    await stopChatTurnApi(chatId, systemUser)
    if (!activeStreams.has(chatId)) {
      void get().loadChatDetail(chatId, systemUser, { force: true, silent: true })
    }
  },

  refreshBackgroundTasks: async (chatId, systemUser) => {
    try {
      const tasks = await fetchChatTasksApi(chatId, systemUser)
      const activeCount = tasks.filter(
        (t) => t.status === 'running' || t.status === 'paused'
      ).length
      set((state) => {
        const detail = state.detailsById[chatId]
        return {
          chats: state.chats.map((c) =>
            c.id === chatId
              ? { ...c, activeBackgroundTaskCount: activeCount > 0 ? activeCount : undefined }
              : c
          ),
          detailsById: detail
            ? {
                ...state.detailsById,
                [chatId]: {
                  ...detail,
                  backgroundTasks: tasks,
                  activeBackgroundTaskCount: activeCount > 0 ? activeCount : undefined,
                },
              }
            : state.detailsById,
        }
      })
    } catch {
      // Ignore transient poll errors.
    }
  },

  stopBackgroundTask: async (chatId, taskId, systemUser) => {
    try {
      const { tasks } = await stopChatTaskApi(chatId, taskId, systemUser)
      const activeCount = tasks.filter(
        (t) => t.status === 'running' || t.status === 'paused'
      ).length
      set((state) => {
        const detail = state.detailsById[chatId]
        return {
          chats: state.chats.map((c) =>
            c.id === chatId
              ? { ...c, activeBackgroundTaskCount: activeCount > 0 ? activeCount : undefined }
              : c
          ),
          detailsById: detail
            ? {
                ...state.detailsById,
                [chatId]: {
                  ...detail,
                  backgroundTasks: tasks,
                  activeBackgroundTaskCount: activeCount > 0 ? activeCount : undefined,
                },
              }
            : state.detailsById,
        }
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      set((state) => ({
        errorByChatId: { ...state.errorByChatId, [chatId]: message },
      }))
    }
  },

  attachStream: (chatId, systemUser) => {
    closeActiveStream(chatId)
    const gen = streamGenerations.get(chatId) ?? 0

    const connectWithRetry = (attempt: number) => {
      if (streamGenerations.get(chatId) !== gen) return
      const pendingEvents: ChatStreamEvent[] = []
      let flushTimer: ReturnType<typeof setTimeout> | null = null
      let flushQueuedMicrotask = false

      const cancelScheduledFlush = () => {
        if (flushTimer !== null) {
          clearTimeout(flushTimer)
          flushTimer = null
        }
        flushQueuedMicrotask = false
      }

      const flushPendingEvents = () => {
        cancelScheduledFlush()
        if (streamGenerations.get(chatId) !== gen || pendingEvents.length === 0) {
          pendingEvents.length = 0
          return
        }
        const batch = pendingEvents.splice(0, pendingEvents.length)
        let shouldReconcileDetail = false
        let shouldReattachNextTurn = false

        for (const event of batch) {
          if (event.type === 'turn_start') {
            // Another turn than the one last shown: that one ended while disconnected.
            const open = openTurnStarts.get(chatId)
            if (open !== undefined && open !== event.startedAt) shouldReconcileDetail = true
            openTurnStarts.set(chatId, event.startedAt)
          } else if (event.type === 'end') {
            openTurnStarts.delete(chatId)
          }
        }

        set((state) => {
          const currentLive = state.liveTurns[chatId] ?? {
            startedAt: Date.now(),
            parts: [],
            waitingPermission: false,
          }
          const detail = state.detailsById[chatId]

          const { live: nextLiveTurn, liveChanged, liveStatusHint, permissionTriggered } =
            applyLivePartEvents(currentLive, batch)

          if (
            permissionTriggered &&
            useSettingsStore.getState().soundOnPermission &&
            claimChatAlertSound(chatId, 'permission')
          ) {
            void playPermissionSound()
          }

          let latestConfig: Extract<ChatStreamEvent, { type: 'config' }> | null = null
          let latestModes: Extract<ChatStreamEvent, { type: 'modes' }> | null = null
          let latestCommands: Extract<ChatStreamEvent, { type: 'commands' }> | null = null
          let latestTitle: string | null = null
          let latestQueue: Extract<ChatStreamEvent, { type: 'queue_update' }> | null = null
          let latestTasks: Extract<ChatStreamEvent, { type: 'tasks' }> | null = null
          let latestError: string | null = null
          let endEvent: Extract<ChatStreamEvent, { type: 'end' }> | null = null

          for (const event of batch) {
            switch (event.type) {
              case 'config':
                latestConfig = event
                break
              case 'modes':
                latestModes = event
                break
              case 'commands':
                latestCommands = event
                break
              case 'title':
                latestTitle = event.title
                break
              case 'queue_update':
                latestQueue = event
                break
              case 'tasks':
                latestTasks = event
                break
              case 'error':
                latestError = event.message
                break
              case 'end':
                endEvent = event
                break
              default:
                break
            }
          }

          if (latestTitle !== null || latestQueue !== null || endEvent !== null) {
            bumpChatMutationVersion(chatId)
          }

          let nextLiveTurns = state.liveTurns
          if (liveChanged) {
            nextLiveTurns = { ...state.liveTurns, [chatId]: nextLiveTurn }
          }

          let nextDetail = detail
          const chatPatch: Partial<AcpChatSummary> = {}
          let hasChatPatch = false

          const patchChatField = <K extends keyof AcpChatSummary>(
            key: K,
            value: AcpChatSummary[K]
          ) => {
            chatPatch[key] = value
            hasChatPatch = true
          }

          if (liveStatusHint) {
            const existingChat = state.chats.find((c) => c.id === chatId)
            if (existingChat && existingChat.liveStatus !== liveStatusHint) {
              patchChatField('liveStatus', liveStatusHint)
            }
          }

          if (latestConfig) {
            patchChatField('configOptions', latestConfig.config)
            if (latestConfig.modes !== undefined) {
              patchChatField('modes', latestConfig.modes)
            }
            if (nextDetail) {
              nextDetail = {
                ...nextDetail,
                configOptions: latestConfig.config,
                modes: latestConfig.modes !== undefined ? latestConfig.modes : nextDetail.modes,
              }
            }
          }

          if (latestModes) {
            patchChatField('modes', latestModes.modes)
            patchChatField('modeId', latestModes.modes.current)
            if (nextDetail) {
              nextDetail = {
                ...nextDetail,
                modes: latestModes.modes,
                modeId: latestModes.modes.current,
              }
            }
          }

          if (latestCommands) {
            patchChatField('commands', latestCommands.commands)
            if (nextDetail) {
              nextDetail = { ...nextDetail, commands: latestCommands.commands }
            }
          }

          if (latestTitle !== null) {
            patchChatField('title', latestTitle)
            if (nextDetail) {
              nextDetail = { ...nextDetail, title: latestTitle }
            }
          }

          if (latestQueue && nextDetail) {
            nextDetail = { ...nextDetail, queuedMessages: latestQueue.queued }
          }

          if (latestTasks) {
            const activeCount = latestTasks.tasks.filter(
              (t) => t.status === 'running' || t.status === 'paused'
            ).length
            const nextCount = activeCount > 0 ? activeCount : undefined
            const existingChat = state.chats.find((c) => c.id === chatId)
            if (existingChat && existingChat.activeBackgroundTaskCount !== nextCount) {
              patchChatField('activeBackgroundTaskCount', nextCount)
            }
            if (nextDetail) {
              nextDetail = {
                ...nextDetail,
                backgroundTasks: latestTasks.tasks,
                activeBackgroundTaskCount: nextCount,
              }
            }
          }

          const nextErrorByChatId =
            latestError !== null
              ? { ...state.errorByChatId, [chatId]: latestError }
              : state.errorByChatId

          if (endEvent) {
            if (streamGenerations.get(chatId) === gen) {
              activeStreams.delete(chatId)
            }
            nextLiveTurns = { ...state.liveTurns }
            const savedMessage = endEvent.message
            const nextUserMessage = endEvent.nextUserMessage
            const hasNextTurn = Boolean(nextUserMessage)

            if (hasNextTurn) {
              nextLiveTurns[chatId] = { startedAt: Date.now(), parts: [], waitingPermission: false }
              shouldReattachNextTurn = true
            } else {
              delete nextLiveTurns[chatId]
            }

            if (endEvent.reconcile || (!savedMessage && !endEvent.cancelled && !hasNextTurn)) {
              shouldReconcileDetail = true
            }

            if (nextDetail) {
              let nextMessages = nextDetail.messages
              if (savedMessage && !nextMessages.some((m) => m.id === savedMessage.id)) {
                nextMessages = [...nextMessages, savedMessage]
              }
              if (nextUserMessage && !nextMessages.some((m) => m.id === nextUserMessage.id)) {
                nextMessages = [...nextMessages, nextUserMessage]
              }
              nextDetail = {
                ...nextDetail,
                liveStatus: hasNextTurn ? 'running' : 'idle',
                activeTurn: hasNextTurn
                  ? { startedAt: Date.now(), parts: [], waitingPermission: false }
                  : null,
                messages: nextMessages,
                queuedMessages:
                  endEvent.queuedMessages !== undefined
                    ? endEvent.queuedMessages
                    : nextDetail.queuedMessages,
                updatedAt:
                  nextUserMessage?.createdAt ?? savedMessage?.createdAt ?? nextDetail.updatedAt,
              }
            }

            const isSilentAutonomousToolFragment =
              savedMessage?.meta?.stopReason === 'autonomous' &&
              !savedMessage.content.trim()
            const finishedCleanTurn =
              !hasNextTurn &&
              !endEvent.cancelled &&
              !isSilentAutonomousToolFragment &&
              Boolean(savedMessage || nextLiveTurn.parts.length > 0)
            if (finishedCleanTurn) {
              if (
                useSettingsStore.getState().soundOnIdle &&
                claimChatAlertSound(chatId, 'completion')
              ) {
                void playIdleSound()
              }
            }
            const viewedNow = state.selectedChatId === chatId && isPageVisible()
            const nextUnreadChatIds =
              finishedCleanTurn && !viewedNow && !state.unreadChatIds.includes(chatId)
                ? [...state.unreadChatIds, chatId]
                : state.unreadChatIds

            const nextChats = sortChats(
              state.chats.map((c) =>
                c.id === chatId
                  ? {
                      ...c,
                      ...chatPatch,
                      liveStatus: hasNextTurn ? 'running' : 'idle',
                      lastMessagePreview: savedMessage?.content
                        ? savedMessage.content.replace(/\s+/g, ' ').slice(0, 160)
                        : c.lastMessagePreview,
                      updatedAt:
                        nextUserMessage?.createdAt ?? savedMessage?.createdAt ?? c.updatedAt,
                    }
                  : c
              )
            )

            return {
              liveTurns: nextLiveTurns,
              detailsById: nextDetail
                ? { ...state.detailsById, [chatId]: nextDetail }
                : state.detailsById,
              errorByChatId: nextErrorByChatId,
              unreadChatIds: nextUnreadChatIds,
              ...(finishedCleanTurn
                ? {
                    lastCompletedChatEvent: {
                      chatId,
                      nonce: (state.lastCompletedChatEvent?.nonce ?? 0) + 1,
                    },
                  }
                : {}),
              chats: nextChats,
            }
          }

          if (
            nextLiveTurns === state.liveTurns &&
            nextDetail === detail &&
            !hasChatPatch &&
            nextErrorByChatId === state.errorByChatId
          ) {
            return state
          }

          const nextChats = hasChatPatch
            ? state.chats.map((c) => (c.id === chatId ? { ...c, ...chatPatch } : c))
            : state.chats

          return {
            liveTurns: nextLiveTurns,
            detailsById:
              nextDetail && nextDetail !== detail
                ? { ...state.detailsById, [chatId]: nextDetail }
                : state.detailsById,
            errorByChatId: nextErrorByChatId,
            chats: nextChats,
          }
        })

        if (shouldReattachNextTurn) {
          queueMicrotask(() => {
            get().attachStream(chatId, systemUser)
          })
        }
        const detailAfterStream = get().detailsById[chatId]
        if (detailAfterStream && !get().liveTurns[chatId]) {
          scheduleCachedChatDetailWrite(detailAfterStream)
        }
        if (shouldReconcileDetail) {
          queueMicrotask(() => {
            void get().loadChatDetail(chatId, systemUser, { force: true, silent: true })
          })
        }
      }

      const scheduleFlush = () => {
        if (flushTimer !== null || flushQueuedMicrotask) return
        if (
          typeof window !== 'undefined' &&
          typeof window.requestAnimationFrame === 'function'
        ) {
          // Coalesce high-frequency token deltas & SSE replay bursts into ~20fps React renders.
          flushTimer = setTimeout(flushPendingEvents, 48)
        } else {
          flushQueuedMicrotask = true
          queueMicrotask(flushPendingEvents)
        }
      }

      const rawUnsub = subscribeChatStream(
        chatId,
        systemUser,
        (event: ChatStreamEvent) => {
          if (streamGenerations.get(chatId) !== gen) return
          pendingEvents.push(event)
          if (event.type === 'end' || event.type === 'permission' || event.type === 'question') {
            flushPendingEvents()
          } else {
            scheduleFlush()
          }
        },
        () => {
          cancelScheduledFlush()
          pendingEvents.length = 0
          if (streamGenerations.get(chatId) !== gen) return
          activeStreams.delete(chatId)
          // Immediately reconcile once on first drop so an already-finished turn clears
          // right away instead of sticking in "running" for 10s of reconnect retries.
          if (attempt === 0) {
            void get().loadChatDetail(chatId, systemUser, { force: true, silent: true })
          }
          // Auto-reconnect across brief web-server restarts while the ACP sidecar keeps running.
          if (attempt < 5 && get().liveTurns[chatId]) {
            const delayMs = 800 + attempt * 500
            const timer = setTimeout(() => {
              streamReconnectTimers.delete(chatId)
              if (streamGenerations.get(chatId) === gen && get().liveTurns[chatId]) {
                connectWithRetry(attempt + 1)
              }
            }, delayMs)
            streamReconnectTimers.set(chatId, timer)
            return
          }
          if (attempt > 0) {
            void get().loadChatDetail(chatId, systemUser, { force: true, silent: true })
          }
        }
      )
      const unsub = () => {
        cancelScheduledFlush()
        pendingEvents.length = 0
        rawUnsub()
      }
      if (streamGenerations.get(chatId) !== gen) {
        unsub()
        return
      }
      activeStreams.set(chatId, unsub)
    }

    connectWithRetry(0)
  },
}))
