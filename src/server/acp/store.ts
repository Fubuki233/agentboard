/**
 * SQLite persistence for ACP chats and messages inside Agentboard's agentboard.db.
 */
import crypto from 'node:crypto'
import type { Database as SQLiteDatabase } from 'bun:sqlite'
import type {
  AcpConfigOption,
  AcpModesState,
  ChatAttachment,
  ChatMessage,
  ChatMessageMeta,
  ChatPart,
} from '../../shared/acp'

export interface StoredAcpChat {
  id: string
  systemUser: string
  slot: string | null
  agentId: string
  acpSessionId: string | null
  cwd: string
  title: string
  titleLocked: boolean
  pinned: boolean
  archived: boolean
  modeId: string | null
  configOptions: AcpConfigOption[]
  modes: AcpModesState | null
  lastMessagePreview: string | null
  createdAt: string
  updatedAt: string
}

const CREATE_ACP_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS acp_chats (
  id TEXT PRIMARY KEY,
  system_user TEXT NOT NULL,
  slot TEXT,
  agent_id TEXT NOT NULL,
  acp_session_id TEXT,
  cwd TEXT NOT NULL,
  title TEXT NOT NULL,
  title_locked INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  mode_id TEXT,
  config_json TEXT,
  modes_json TEXT,
  last_message_preview TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_acp_chats_user_updated
  ON acp_chats (system_user, archived, updated_at DESC);

CREATE TABLE IF NOT EXISTS acp_messages (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES acp_chats(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL,
  parts_json TEXT NOT NULL,
  attachments_json TEXT,
  meta_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_acp_messages_chat_created
  ON acp_messages (chat_id, created_at ASC);
`

interface ChatRow {
  id: string
  system_user: string
  slot: string | null
  agent_id: string
  acp_session_id: string | null
  cwd: string
  title: string
  title_locked?: number
  pinned: number
  archived: number
  mode_id: string | null
  config_json: string | null
  modes_json: string | null
  last_message_preview: string | null
  created_at: string
  updated_at: string
}

interface MessageRow {
  id: string
  chat_id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  parts_json: string
  attachments_json: string | null
  meta_json: string | null
  created_at: string
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function rowToChat(row: ChatRow): StoredAcpChat {
  return {
    id: row.id,
    systemUser: row.system_user,
    slot: row.slot,
    agentId: row.agent_id,
    acpSessionId: row.acp_session_id,
    cwd: row.cwd,
    title: row.title,
    titleLocked: row.title_locked === 1,
    pinned: row.pinned === 1,
    archived: row.archived === 1,
    modeId: row.mode_id,
    configOptions: parseJson<AcpConfigOption[]>(row.config_json, []),
    modes: parseJson<AcpModesState | null>(row.modes_json, null),
    lastMessagePreview: row.last_message_preview,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function rowToMessage(row: MessageRow): ChatMessage {
  return {
    id: row.id,
    chatId: row.chat_id,
    role: row.role,
    content: row.content,
    parts: parseJson<ChatPart[]>(row.parts_json, []),
    attachments: parseJson<ChatAttachment[] | undefined>(row.attachments_json, undefined),
    meta: parseJson<ChatMessageMeta | undefined>(row.meta_json, undefined),
    createdAt: row.created_at,
  }
}

export interface AcpStoreMutationObserver {
  onMessageAppended?: (chatId: string, message: ChatMessage) => void
  onChatInvalidated?: (chatId: string) => void
}

export class AcpChatStore {
  private readonly observers = new Set<AcpStoreMutationObserver>()

  constructor(private readonly db: SQLiteDatabase) {
    this.db.exec('PRAGMA foreign_keys = ON')
    this.db.exec(CREATE_ACP_TABLES_SQL)
    const columns = this.db.prepare('PRAGMA table_info(acp_chats)').all() as Array<{ name: string }>
    if (!columns.some((col) => col.name === 'title_locked')) {
      this.db.exec('ALTER TABLE acp_chats ADD COLUMN title_locked INTEGER NOT NULL DEFAULT 0')
    }
  }

  addObserver(observer: AcpStoreMutationObserver): () => void {
    this.observers.add(observer)
    return () => {
      this.observers.delete(observer)
    }
  }

  listChats(options: {
    systemUser: string
    slot?: string | null
    includeArchived?: boolean
  }): StoredAcpChat[] {
    const conditions = ['system_user = $systemUser']
    const params: Record<string, string | number | null> = {
      $systemUser: options.systemUser,
    }
    if (!options.includeArchived) {
      conditions.push('archived = 0')
    }
    if (options.slot !== undefined && options.slot !== null) {
      if (options.slot === '' || options.slot === 'default') {
        conditions.push("(slot IS NULL OR slot = '' OR slot = 'default')")
      } else {
        conditions.push('slot = $slot')
        params.$slot = options.slot
      }
    }
    const sql = `
      SELECT * FROM acp_chats
      WHERE ${conditions.join(' AND ')}
      ORDER BY pinned DESC, updated_at DESC
    `
    const rows = this.db.prepare(sql).all(params) as ChatRow[]
    return rows.map(rowToChat)
  }

  getChat(chatId: string): StoredAcpChat | null {
    const row = this.db
      .prepare('SELECT * FROM acp_chats WHERE id = $id')
      .get({ $id: chatId }) as ChatRow | undefined
    return row ? rowToChat(row) : null
  }

  createChat(input: {
    id?: string
    systemUser: string
    slot?: string | null
    agentId: string
    cwd: string
    title?: string
    acpSessionId?: string | null
    modeId?: string | null
    configOptions?: AcpConfigOption[]
    modes?: AcpModesState | null
  }): StoredAcpChat {
    const now = new Date().toISOString()
    const id = input.id ?? crypto.randomUUID()
    const title = input.title?.trim() || '新聊天'
    this.db
      .prepare(
        `INSERT INTO acp_chats
          (id, system_user, slot, agent_id, acp_session_id, cwd, title, pinned, archived, mode_id, config_json, modes_json, last_message_preview, created_at, updated_at)
         VALUES ($id, $systemUser, $slot, $agentId, $acpSessionId, $cwd, $title, 0, 0, $modeId, $configJson, $modesJson, NULL, $now, $now)`
      )
      .run({
        $id: id,
        $systemUser: input.systemUser,
        $slot: input.slot ?? null,
        $agentId: input.agentId,
        $acpSessionId: input.acpSessionId ?? null,
        $cwd: input.cwd,
        $title: title,
        $modeId: input.modeId ?? null,
        $configJson: input.configOptions ? JSON.stringify(input.configOptions) : null,
        $modesJson: input.modes ? JSON.stringify(input.modes) : null,
        $now: now,
      })
    return this.getChat(id)!
  }

  updateChat(
    chatId: string,
    patch: Partial<{
      title: string
      titleLocked: boolean
      pinned: boolean
      archived: boolean
      acpSessionId: string | null
      agentId: string
      cwd: string
      modeId: string | null
      configOptions: AcpConfigOption[]
      modes: AcpModesState | null
      lastMessagePreview: string | null
      touchUpdatedAt: boolean
    }>
  ): StoredAcpChat | null {
    const existing = this.getChat(chatId)
    if (!existing) return null

    const sets: string[] = []
    const params: Record<string, string | number | null> = { $id: chatId }

    if (patch.title !== undefined) {
      sets.push('title = $title')
      params.$title = patch.title.trim() || existing.title
    }
    if (patch.titleLocked !== undefined) {
      sets.push('title_locked = $titleLocked')
      params.$titleLocked = patch.titleLocked ? 1 : 0
    }
    if (patch.pinned !== undefined) {
      sets.push('pinned = $pinned')
      params.$pinned = patch.pinned ? 1 : 0
    }
    if (patch.archived !== undefined) {
      sets.push('archived = $archived')
      params.$archived = patch.archived ? 1 : 0
    }
    if (patch.acpSessionId !== undefined) {
      sets.push('acp_session_id = $acpSessionId')
      params.$acpSessionId = patch.acpSessionId
    }
    if (patch.agentId !== undefined) {
      sets.push('agent_id = $agentId')
      params.$agentId = patch.agentId
    }
    if (patch.cwd !== undefined) {
      sets.push('cwd = $cwd')
      params.$cwd = patch.cwd
    }
    if (patch.modeId !== undefined) {
      sets.push('mode_id = $modeId')
      params.$modeId = patch.modeId
    }
    if (patch.configOptions !== undefined) {
      sets.push('config_json = $configJson')
      params.$configJson = JSON.stringify(patch.configOptions)
    }
    if (patch.modes !== undefined) {
      sets.push('modes_json = $modesJson')
      params.$modesJson = patch.modes ? JSON.stringify(patch.modes) : null
    }
    if (patch.lastMessagePreview !== undefined) {
      sets.push('last_message_preview = $preview')
      params.$preview = patch.lastMessagePreview
        ? patch.lastMessagePreview.slice(0, 240)
        : null
    }
    if (patch.touchUpdatedAt !== false) {
      sets.push('updated_at = $updatedAt')
      params.$updatedAt = new Date().toISOString()
    }

    if (sets.length === 0) return existing
    this.db
      .prepare(`UPDATE acp_chats SET ${sets.join(', ')} WHERE id = $id`)
      .run(params)
    return this.getChat(chatId)
  }

  deleteChat(chatId: string): boolean {
    const result = this.db
      .prepare('DELETE FROM acp_chats WHERE id = $id')
      .run({ $id: chatId })
    if (result.changes > 0) {
      for (const observer of this.observers) observer.onChatInvalidated?.(chatId)
    }
    return result.changes > 0
  }

  hasMessages(chatId: string): boolean {
    const row = this.db
      .prepare('SELECT 1 AS ok FROM acp_messages WHERE chat_id = $chatId LIMIT 1')
      .get({ $chatId: chatId }) as { ok: number } | undefined
    return Boolean(row)
  }

  countMessages(chatId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM acp_messages WHERE chat_id = $chatId')
      .get({ $chatId: chatId }) as { cnt: number } | undefined
    return row?.cnt ?? 0
  }

  listMessages(chatId: string): ChatMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM acp_messages WHERE chat_id = $chatId ORDER BY created_at ASC, rowid ASC')
      .all({ $chatId: chatId }) as MessageRow[]
    return rows.map(rowToMessage)
  }

  private getMessageCursor(
    chatId: string,
    messageId: string
  ): { created_at: string; rowid: number } | undefined {
    return this.db
      .prepare('SELECT created_at, rowid FROM acp_messages WHERE id = $id AND chat_id = $chatId')
      .get({ $id: messageId, $chatId: chatId }) as
      | { created_at: string; rowid: number }
      | undefined
  }

  hasOlderMessages(chatId: string, messageId: string): boolean {
    const anchor = this.getMessageCursor(chatId, messageId)
    if (!anchor) return false
    const row = this.db
      .prepare(
        `SELECT 1 AS ok FROM acp_messages
         WHERE chat_id = $chatId
           AND (created_at < $createdAt OR (created_at = $createdAt AND rowid < $rowid))
         LIMIT 1`
      )
      .get({ $chatId: chatId, $createdAt: anchor.created_at, $rowid: anchor.rowid }) as
      | { ok: number }
      | undefined
    return Boolean(row)
  }

  hasNewerMessages(chatId: string, messageId: string): boolean {
    const anchor = this.getMessageCursor(chatId, messageId)
    if (!anchor) return false
    const row = this.db
      .prepare(
        `SELECT 1 AS ok FROM acp_messages
         WHERE chat_id = $chatId
           AND (created_at > $createdAt OR (created_at = $createdAt AND rowid > $rowid))
         LIMIT 1`
      )
      .get({ $chatId: chatId, $createdAt: anchor.created_at, $rowid: anchor.rowid }) as
      | { ok: number }
      | undefined
    return Boolean(row)
  }

  listMessagesPage(
    chatId: string,
    options: { limit?: number; beforeId?: string; afterId?: string; fromId?: string } = {}
  ): { messages: ChatMessage[]; hasMore: boolean; hasMoreNewer: boolean; total: number } {
    const total = this.countMessages(chatId)
    const limit = options.limit && options.limit > 0 ? Math.min(options.limit, 200) : 0
    if (limit === 0 && !options.beforeId && !options.afterId && !options.fromId) {
      return { messages: this.listMessages(chatId), hasMore: false, hasMoreNewer: false, total }
    }

    const effectiveLimit = limit > 0 ? limit : 30

    if (options.afterId) {
      const anchor = this.getMessageCursor(chatId, options.afterId)
      if (!anchor) {
        return { messages: [], hasMore: false, hasMoreNewer: false, total }
      }
      const rows = this.db
        .prepare(
          `SELECT * FROM acp_messages
           WHERE chat_id = $chatId
             AND (created_at > $afterCreatedAt OR (created_at = $afterCreatedAt AND rowid > $afterRowid))
           ORDER BY created_at ASC, rowid ASC
           LIMIT $limit`
        )
        .all({
          $chatId: chatId,
          $afterCreatedAt: anchor.created_at,
          $afterRowid: anchor.rowid,
          $limit: effectiveLimit + 1,
        }) as MessageRow[]
      const hasMoreNewer = rows.length > effectiveLimit
      const slice = hasMoreNewer ? rows.slice(0, effectiveLimit) : rows
      return {
        messages: slice.map(rowToMessage),
        hasMore: true,
        hasMoreNewer,
        total,
      }
    }

    if (options.fromId) {
      const anchor = this.getMessageCursor(chatId, options.fromId)
      if (!anchor) {
        return { messages: [], hasMore: false, hasMoreNewer: false, total }
      }
      const rows = this.db
        .prepare(
          `SELECT * FROM acp_messages
           WHERE chat_id = $chatId
             AND (created_at > $fromCreatedAt OR (created_at = $fromCreatedAt AND rowid >= $fromRowid))
           ORDER BY created_at ASC, rowid ASC
           LIMIT $limit`
        )
        .all({
          $chatId: chatId,
          $fromCreatedAt: anchor.created_at,
          $fromRowid: anchor.rowid,
          $limit: effectiveLimit + 1,
        }) as MessageRow[]
      const hasMoreNewer = rows.length > effectiveLimit
      const slice = hasMoreNewer ? rows.slice(0, effectiveLimit) : rows
      return {
        messages: slice.map(rowToMessage),
        hasMore: this.hasOlderMessages(chatId, options.fromId),
        hasMoreNewer,
        total,
      }
    }

    let rows: MessageRow[]
    let hasMoreNewer = false
    if (options.beforeId) {
      const anchor = this.getMessageCursor(chatId, options.beforeId)
      if (!anchor) {
        return { messages: [], hasMore: false, hasMoreNewer: false, total }
      }
      hasMoreNewer = true
      rows = this.db
        .prepare(
          `SELECT * FROM acp_messages
           WHERE chat_id = $chatId
             AND (created_at < $beforeCreatedAt OR (created_at = $beforeCreatedAt AND rowid < $beforeRowid))
           ORDER BY created_at DESC, rowid DESC
           LIMIT $limit`
        )
        .all({
          $chatId: chatId,
          $beforeCreatedAt: anchor.created_at,
          $beforeRowid: anchor.rowid,
          $limit: effectiveLimit + 1,
        }) as MessageRow[]
    } else {
      rows = this.db
        .prepare(
          `SELECT * FROM acp_messages
           WHERE chat_id = $chatId
           ORDER BY created_at DESC, rowid DESC
           LIMIT $limit`
        )
        .all({
          $chatId: chatId,
          $limit: effectiveLimit + 1,
        }) as MessageRow[]
    }

    const hasMore = rows.length > effectiveLimit
    const slice = hasMore ? rows.slice(0, effectiveLimit) : rows
    slice.reverse()
    return {
      messages: slice.map(rowToMessage),
      hasMore,
      hasMoreNewer,
      total,
    }
  }

  appendMessage(input: {
    chatId: string
    role: 'user' | 'assistant' | 'system'
    content: string
    parts: ChatPart[]
    attachments?: ChatAttachment[]
    meta?: ChatMessageMeta
  }): ChatMessage {
    const id = crypto.randomUUID()
    const createdAt = new Date().toISOString()
    this.db
      .prepare(
        `INSERT INTO acp_messages
          (id, chat_id, role, content, parts_json, attachments_json, meta_json, created_at)
         VALUES ($id, $chatId, $role, $content, $partsJson, $attachmentsJson, $metaJson, $createdAt)`
      )
      .run({
        $id: id,
        $chatId: input.chatId,
        $role: input.role,
        $content: input.content,
        $partsJson: JSON.stringify(input.parts),
        $attachmentsJson: input.attachments?.length ? JSON.stringify(input.attachments) : null,
        $metaJson: input.meta ? JSON.stringify(input.meta) : null,
        $createdAt: createdAt,
      })

    const previewSource = input.content.trim()
    this.updateChat(input.chatId, {
      lastMessagePreview: previewSource ? previewSource.replace(/\s+/g, ' ').slice(0, 160) : undefined,
      touchUpdatedAt: true,
    })

    const message: ChatMessage = {
      id,
      chatId: input.chatId,
      role: input.role,
      content: input.content,
      parts: input.parts,
      attachments: input.attachments,
      meta: input.meta,
      createdAt,
    }
    for (const observer of this.observers) observer.onMessageAppended?.(input.chatId, message)
    return message
  }

  /**
   * Deletes `messageId` and every later message of the chat (the /rewind cut).
   * Returns the deleted ids, oldest first; none when the message is unknown.
   */
  deleteMessagesFrom(chatId: string, messageId: string): string[] {
    const anchor = this.db
      .prepare('SELECT created_at, rowid FROM acp_messages WHERE id = $id AND chat_id = $chatId')
      .get({ $id: messageId, $chatId: chatId }) as { created_at: string; rowid: number } | undefined
    if (!anchor) return []
    const where = `chat_id = $chatId
       AND (created_at > $createdAt OR (created_at = $createdAt AND rowid >= $rowid))`
    const params = { $chatId: chatId, $createdAt: anchor.created_at, $rowid: anchor.rowid }
    const ids = (
      this.db
        .prepare(`SELECT id FROM acp_messages WHERE ${where} ORDER BY created_at ASC, rowid ASC`)
        .all(params) as Array<{ id: string }>
    ).map((row) => row.id)
    this.db.prepare(`DELETE FROM acp_messages WHERE ${where}`).run(params)

    const last = this.db
      .prepare(
        'SELECT content FROM acp_messages WHERE chat_id = $chatId ORDER BY created_at DESC, rowid DESC LIMIT 1'
      )
      .get({ $chatId: chatId }) as { content: string } | undefined
    const preview = last?.content.trim().replace(/\s+/g, ' ').slice(0, 160) ?? ''
    this.db
      .prepare('UPDATE acp_chats SET last_message_preview = $preview WHERE id = $id')
      .run({ $preview: preview || null, $id: chatId })
    for (const observer of this.observers) observer.onChatInvalidated?.(chatId)
    return ids
  }

  copyMessages(fromChatId: string, toChatId: string): void {
    const messages = this.listMessages(fromChatId)
    for (const msg of messages) {
      this.appendMessage({
        chatId: toChatId,
        role: msg.role,
        content: msg.content,
        parts: msg.parts,
        attachments: msg.attachments,
        meta: msg.meta,
      })
    }
  }
}
