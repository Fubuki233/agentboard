/**
 * chatCache.ts - Local browser persistence for ACP chat summaries and message
 * details using IndexedDB via `idb-keyval`, so page reloads render cached chat
 * histories immediately without blank screens or redundant fetches.
 */
import { createStore, del, get, keys, set, type UseStore } from 'idb-keyval'
import type { AcpChatDetail, AcpChatSummary } from '@shared/acp'

const DB_NAME = 'agentboard-chat-cache'
const STORE_NAME = 'v1'
const DETAIL_KEY_PREFIX = 'detail:'
const LIST_KEY_PREFIX = 'list:'
const MAX_CACHED_CHAT_DETAILS = 40
const WRITE_DEBOUNCE_MS = 250

export interface CachedChatDetailEntry {
  detail: AcpChatDetail
  savedAt: number
}

export interface CachedChatListEntry {
  chats: AcpChatSummary[]
  savedAt: number
}

export interface ChatCacheBackend {
  get<T>(key: string): Promise<T | undefined>
  set(key: string, value: unknown): Promise<void>
  del(key: string): Promise<void>
  keys(): Promise<string[]>
}

let defaultIdbStore: UseStore | null = null

function getIdbStore(): UseStore | null {
  if (typeof indexedDB === 'undefined') return null
  if (!defaultIdbStore) {
    defaultIdbStore = createStore(DB_NAME, STORE_NAME)
  }
  return defaultIdbStore
}

const idbBackend: ChatCacheBackend = {
  async get<T>(key: string): Promise<T | undefined> {
    const store = getIdbStore()
    if (!store) return undefined
    try {
      return await get<T>(key, store)
    } catch {
      return undefined
    }
  },
  async set(key: string, value: unknown): Promise<void> {
    const store = getIdbStore()
    if (!store) return
    try {
      await set(key, value, store)
    } catch {
      // Ignore quota / private-browsing IndexedDB failures.
    }
  },
  async del(key: string): Promise<void> {
    const store = getIdbStore()
    if (!store) return
    try {
      await del(key, store)
    } catch {
      // Ignore cleanup failures.
    }
  },
  async keys(): Promise<string[]> {
    const store = getIdbStore()
    if (!store) return []
    try {
      const all = await keys(store)
      return all.map((k) => String(k))
    } catch {
      return []
    }
  },
}

let activeBackend: ChatCacheBackend = idbBackend
const pendingDetailWrites = new Map<string, ReturnType<typeof setTimeout>>()

/** Test hook to inject an in-memory async backend when indexedDB is unavailable. */
export function setChatCacheBackendForTest(backend: ChatCacheBackend | null): void {
  for (const timer of pendingDetailWrites.values()) clearTimeout(timer)
  pendingDetailWrites.clear()
  activeBackend = backend ?? idbBackend
}

function detailKey(chatId: string): string {
  return `${DETAIL_KEY_PREFIX}${chatId}`
}

function listKey(systemUser: string | undefined, slot: string | undefined): string {
  return `${LIST_KEY_PREFIX}${systemUser ?? ''}:${slot ?? 'default'}`
}

/** Strips ephemeral streaming fields so a refresh never resurrects stale running state. */
function sanitizeDetailForCache(detail: AcpChatDetail): AcpChatDetail {
  return {
    ...detail,
    liveStatus: 'idle',
    activeTurn: null,
  }
}

export async function readCachedChatDetail(chatId: string): Promise<AcpChatDetail | null> {
  const entry = await activeBackend.get<CachedChatDetailEntry>(detailKey(chatId))
  if (!entry || !entry.detail || entry.detail.id !== chatId || !Array.isArray(entry.detail.messages)) {
    return null
  }
  return entry.detail
}

async function pruneCachedChatDetails(): Promise<void> {
  const allKeys = await activeBackend.keys()
  const detailKeys = allKeys.filter((k) => k.startsWith(DETAIL_KEY_PREFIX))
  if (detailKeys.length <= MAX_CACHED_CHAT_DETAILS) return
  const entries = await Promise.all(
    detailKeys.map(async (k) => {
      const entry = await activeBackend.get<CachedChatDetailEntry>(k)
      return { key: k, savedAt: entry?.savedAt ?? 0 }
    })
  )
  entries.sort((a, b) => a.savedAt - b.savedAt)
  const excess = entries.length - MAX_CACHED_CHAT_DETAILS
  for (let i = 0; i < excess; i += 1) {
    await activeBackend.del(entries[i]!.key)
  }
}

export async function writeCachedChatDetailNow(detail: AcpChatDetail): Promise<void> {
  const entry: CachedChatDetailEntry = {
    detail: sanitizeDetailForCache(detail),
    savedAt: Date.now(),
  }
  await activeBackend.set(detailKey(detail.id), entry)
  await pruneCachedChatDetails()
}

export function scheduleCachedChatDetailWrite(detail: AcpChatDetail): void {
  const existingTimer = pendingDetailWrites.get(detail.id)
  if (existingTimer) clearTimeout(existingTimer)
  const timer = setTimeout(() => {
    pendingDetailWrites.delete(detail.id)
    void writeCachedChatDetailNow(detail)
  }, WRITE_DEBOUNCE_MS)
  pendingDetailWrites.set(detail.id, timer)
}

export async function deleteCachedChatDetail(chatId: string): Promise<void> {
  const existingTimer = pendingDetailWrites.get(chatId)
  if (existingTimer) {
    clearTimeout(existingTimer)
    pendingDetailWrites.delete(chatId)
  }
  await activeBackend.del(detailKey(chatId))
}

export async function readCachedChatList(
  systemUser: string | undefined,
  slot: string | undefined
): Promise<AcpChatSummary[] | null> {
  const entry = await activeBackend.get<CachedChatListEntry>(listKey(systemUser, slot))
  if (!entry || !Array.isArray(entry.chats)) return null
  return entry.chats
}

export async function writeCachedChatList(
  systemUser: string | undefined,
  slot: string | undefined,
  chats: AcpChatSummary[]
): Promise<void> {
  const sanitized = chats.map((c) => ({ ...c, liveStatus: 'idle' as const }))
  const entry: CachedChatListEntry = {
    chats: sanitized,
    savedAt: Date.now(),
  }
  await activeBackend.set(listKey(systemUser, slot), entry)
}
