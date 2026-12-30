/**
 * projections.ts - Server-side incremental session projections for ACP chats.
 * Inspired by dsh-session-projection's per-session projection registry, built natively
 * over Agentboard's SQLite AcpChatStore so the frontend never has to load or scan whole
 * chat histories to render turn outlines, session deliverables, or uncompacted turn diffs.
 */
import type {
  ChatMessage,
  ChatPart,
  ChatSessionProjection,
  ChatTurnDiffFile,
  ChatTurnDiffPayload,
  ChatTurnDiffSummary,
  ChatTurnOutlineEntry,
  ChatTurnStatus,
} from '../../shared/acp'
import type { AcpChatStore } from './store'
import type { ActiveTurn } from './turns'

const MAX_PROMPT_PREVIEW = 140
const MAX_LCS_CELLS = 200_000

function splitLines(text: string): string[] {
  if (!text) return []
  return text.replace(/\r\n/g, '\n').split('\n')
}

/**
 * Computes added/removed line counts between `oldText` and `newText`.
 * Trims common prefix/suffix first and uses exact LCS for reasonable hunk sizes,
 * falling back to multiset line frequency delta for huge files so CPU stays bounded.
 */
export function computeDiffLineStats(oldText: string, newText: string): { added: number; removed: number } {
  if (oldText === newText) return { added: 0, removed: 0 }
  const oldLines = splitLines(oldText)
  const newLines = splitLines(newText)
  if (oldLines.length === 0) return { added: newLines.length, removed: 0 }
  if (newLines.length === 0) return { added: 0, removed: oldLines.length }

  let start = 0
  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start] === newLines[start]
  ) {
    start += 1
  }

  let oldEnd = oldLines.length
  let newEnd = newLines.length
  while (
    oldEnd > start &&
    newEnd > start &&
    oldLines[oldEnd - 1] === newLines[newEnd - 1]
  ) {
    oldEnd -= 1
    newEnd -= 1
  }

  const a = oldLines.slice(start, oldEnd)
  const b = newLines.slice(start, newEnd)
  if (a.length === 0) return { added: b.length, removed: 0 }
  if (b.length === 0) return { added: 0, removed: a.length }

  if (a.length * b.length <= MAX_LCS_CELLS) {
    let prev = new Uint32Array(b.length + 1)
    let curr = new Uint32Array(b.length + 1)
    for (let i = 1; i <= a.length; i += 1) {
      const lineA = a[i - 1]
      for (let j = 1; j <= b.length; j += 1) {
        if (lineA === b[j - 1]) {
          curr[j] = (prev[j - 1] ?? 0) + 1
        } else {
          const up = prev[j] ?? 0
          const left = curr[j - 1] ?? 0
          curr[j] = up >= left ? up : left
        }
      }
      const swap = prev
      prev = curr
      curr = swap
      curr.fill(0)
    }
    const common = prev[b.length] ?? 0
    return {
      added: b.length - common,
      removed: a.length - common,
    }
  }

  // Large hunk fallback: bag-of-lines intersection.
  const counts = new Map<string, number>()
  for (const line of a) {
    counts.set(line, (counts.get(line) ?? 0) + 1)
  }
  let shared = 0
  for (const line of b) {
    const remaining = counts.get(line) ?? 0
    if (remaining > 0) {
      shared += 1
      counts.set(line, remaining - 1)
    }
  }
  return {
    added: b.length - shared,
    removed: a.length - shared,
  }
}

export function formatPromptPreview(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (!normalized) return '空消息'
  if (normalized.length <= MAX_PROMPT_PREVIEW) return normalized
  return `${normalized.slice(0, MAX_PROMPT_PREVIEW - 1)}…`
}

/**
 * Extracts and merges all per-file diffs and output paths from a turn's `ChatPart[]`.
 * When the same file is edited multiple times within one turn, keeps the earliest
 * `oldText` and the latest `newText` so Diff Review shows the net turn diff cleanly.
 */
export function aggregateTurnDiffs(parts: readonly ChatPart[]): {
  files: ChatTurnDiffFile[]
  outputPaths: string[]
  toolCount: number
  hasError: boolean
} {
  const byPath = new Map<
    string,
    { path: string; oldText: string; newText: string; edits: number }
  >()
  const outputSet = new Set<string>()
  let toolCount = 0
  let hasError = false

  for (const part of parts) {
    if (part.type === 'tool') {
      toolCount += 1
      if (part.diffs?.length) {
        for (const diff of part.diffs) {
          const filePath = diff.path?.trim()
          if (!filePath) continue
          outputSet.add(filePath)
          const existing = byPath.get(filePath)
          if (!existing) {
            byPath.set(filePath, {
              path: filePath,
              oldText: diff.oldText ?? '',
              newText: diff.newText ?? '',
              edits: 1,
            })
          } else {
            existing.newText = diff.newText ?? ''
            existing.edits += 1
          }
        }
      }
    } else if (part.type === 'outputs') {
      for (const filePath of part.paths) {
        const trimmed = filePath?.trim()
        if (trimmed) outputSet.add(trimmed)
      }
    } else if (part.type === 'error') {
      hasError = true
    }
  }

  const files: ChatTurnDiffFile[] = []
  for (const entry of byPath.values()) {
    const { added, removed } = computeDiffLineStats(entry.oldText, entry.newText)
    files.push({
      path: entry.path,
      oldText: entry.oldText,
      newText: entry.newText,
      added,
      removed,
      status: entry.oldText.length === 0 ? 'added' : 'modified',
      edits: entry.edits,
    })
  }

  return {
    files,
    outputPaths: Array.from(outputSet),
    toolCount,
    hasError,
  }
}

function summarizeDiffFile(file: ChatTurnDiffFile): ChatTurnDiffSummary {
  return {
    path: file.path,
    added: file.added,
    removed: file.removed,
    status: file.status,
    edits: file.edits,
  }
}

function deriveAssistantStatus(message: ChatMessage, hasError: boolean): ChatTurnStatus {
  if (message.meta?.cancelled || message.meta?.stopReason === 'cancelled') return 'interrupted'
  if (hasError) return 'error'
  return 'completed'
}

function mergeDeliverables(turns: readonly ChatTurnOutlineEntry[]): ChatTurnDiffSummary[] {
  const byPath = new Map<string, ChatTurnDiffSummary>()
  for (const turn of turns) {
    const summaryByPath = new Map(turn.modifiedFiles.map((file) => [file.path, file]))
    for (const file of turn.modifiedFiles) {
      const existing = byPath.get(file.path)
      if (!existing) {
        byPath.set(file.path, { ...file })
      } else {
        existing.added += file.added
        existing.removed += file.removed
        existing.edits += file.edits
      }
    }
    for (const outputPath of turn.outputPaths) {
      if (summaryByPath.has(outputPath) || byPath.has(outputPath)) continue
      byPath.set(outputPath, {
        path: outputPath,
        added: 0,
        removed: 0,
        status: 'modified',
        edits: 1,
      })
    }
  }
  return Array.from(byPath.values())
}

function applyMessageToTurns(turns: ChatTurnOutlineEntry[], message: ChatMessage): void {
  if (message.role === 'user') {
    turns.push({
      turnIndex: turns.length + 1,
      userMessageId: message.id,
      promptPreview: formatPromptPreview(message.content),
      createdAt: message.createdAt,
      status: 'pending',
      toolCount: 0,
      modifiedFiles: [],
      outputPaths: [],
    })
    return
  }

  if (message.role !== 'assistant') return

  const aggregated = aggregateTurnDiffs(message.parts)
  const modifiedFiles = aggregated.files.map(summarizeDiffFile)
  const status = deriveAssistantStatus(message, aggregated.hasError)
  const last = turns[turns.length - 1]

  if (last && !last.assistantMessageId) {
    last.assistantMessageId = message.id
    last.completedAt = message.createdAt
    last.seconds = message.meta?.seconds
    last.status = status
    last.toolCount = aggregated.toolCount
    last.modifiedFiles = modifiedFiles
    last.outputPaths = aggregated.outputPaths
    return
  }

  // Standalone assistant message (e.g., steered split or system-initiated reply):
  // pair with a synthetic outline entry anchored to the assistant message id.
  turns.push({
    turnIndex: turns.length + 1,
    userMessageId: last?.userMessageId ?? message.id,
    assistantMessageId: message.id,
    promptPreview: last ? `${last.promptPreview}（续）` : formatPromptPreview(message.content),
    createdAt: message.createdAt,
    completedAt: message.createdAt,
    seconds: message.meta?.seconds,
    status,
    toolCount: aggregated.toolCount,
    modifiedFiles,
    outputPaths: aggregated.outputPaths,
  })
}

export function buildTurnOutlineFromMessages(
  chatId: string,
  messages: readonly ChatMessage[],
  version = 1
): ChatSessionProjection {
  const turns: ChatTurnOutlineEntry[] = []
  for (const message of messages) {
    applyMessageToTurns(turns, message)
  }
  return {
    chatId,
    version,
    totalMessages: messages.length,
    turnCount: turns.length,
    turns,
    deliverables: mergeDeliverables(turns),
  }
}

interface CachedProjection {
  projection: ChatSessionProjection
  lastMessageId: string | null
  rebuilds: number
}

/**
 * Per-chat incremental projection cache backed by SQLite `AcpChatStore`.
 * New messages update the tail in O(1); rewinds/deletes invalidate the entry.
 */
export class ChatProjectionRegistry {
  private readonly cache = new Map<string, CachedProjection>()

  constructor(private readonly store: AcpChatStore) {}

  invalidate(chatId: string): void {
    this.cache.delete(chatId)
  }

  /** Exposed for diagnostics & tests to confirm incremental appends avoid full rebuilds. */
  getRebuildCount(chatId: string): number {
    return this.cache.get(chatId)?.rebuilds ?? 0
  }

  onMessageAppended(chatId: string, message: ChatMessage): void {
    const entry = this.cache.get(chatId)
    if (!entry) return
    if (entry.lastMessageId === message.id) return
    applyMessageToTurns(entry.projection.turns, message)
    entry.projection.totalMessages += 1
    entry.projection.turnCount = entry.projection.turns.length
    entry.projection.version += 1
    entry.projection.deliverables = mergeDeliverables(entry.projection.turns)
    entry.lastMessageId = message.id
  }

  getProjection(chatId: string, activeTurn?: ActiveTurn | null): ChatSessionProjection {
    let entry = this.cache.get(chatId)
    const dbCount = this.store.countMessages(chatId)

    // Rebuild on cache miss or if messages were mutated outside onMessageAppended
    // (e.g. another generation process wrote to the shared SQLite file).
    if (!entry || entry.projection.totalMessages !== dbCount) {
      const messages = this.store.listMessages(chatId)
      const prevVersion = entry?.projection.version ?? 0
      const prevRebuilds = entry?.rebuilds ?? 0
      const projection = buildTurnOutlineFromMessages(chatId, messages, prevVersion + 1)
      entry = {
        projection,
        lastMessageId: messages[messages.length - 1]?.id ?? null,
        rebuilds: prevRebuilds + 1,
      }
      this.cache.set(chatId, entry)
    }

    const base = entry.projection
    if (!activeTurn || activeTurn.done) {
      return {
        ...base,
        turns: base.turns.map((turn) => ({
          ...turn,
          modifiedFiles: turn.modifiedFiles.map((file) => ({ ...file })),
          outputPaths: [...turn.outputPaths],
        })),
        deliverables: base.deliverables.map((file) => ({ ...file })),
      }
    }

    // Overlay live in-progress turn metrics without mutating the committed cache.
    const turns = base.turns.map((turn) => ({
      ...turn,
      modifiedFiles: turn.modifiedFiles.map((file) => ({ ...file })),
      outputPaths: [...turn.outputPaths],
    }))
    const liveAgg = aggregateTurnDiffs(activeTurn.parts)
    const liveModified = liveAgg.files.map(summarizeDiffFile)
    const last = turns[turns.length - 1]
    if (last && !last.assistantMessageId) {
      last.status = 'running'
      last.toolCount = liveAgg.toolCount
      last.modifiedFiles = liveModified
      last.outputPaths = liveAgg.outputPaths
    } else if (activeTurn.parts.length > 0) {
      turns.push({
        turnIndex: turns.length + 1,
        userMessageId: last?.userMessageId ?? 'live',
        promptPreview: last ? `${last.promptPreview}（进行中）` : '正在回复',
        createdAt: new Date(activeTurn.startedAt).toISOString(),
        status: 'running',
        toolCount: liveAgg.toolCount,
        modifiedFiles: liveModified,
        outputPaths: liveAgg.outputPaths,
      })
    }

    return {
      chatId: base.chatId,
      version: base.version,
      totalMessages: base.totalMessages,
      turnCount: turns.length,
      turns,
      deliverables: mergeDeliverables(turns),
    }
  }

  /**
   * Returns full, uncompacted per-file diffs for a single turn directly from SQLite.
   * Accepts either the assistant messageId or its paired user messageId.
   */
  getTurnDiffs(
    chatId: string,
    messageId: string,
    activeTurn?: ActiveTurn | null
  ): ChatTurnDiffPayload | null {
    const messages = this.store.listMessages(chatId)
    const projection = buildTurnOutlineFromMessages(chatId, messages)
    const turn = projection.turns.find(
      (entry) => entry.assistantMessageId === messageId || entry.userMessageId === messageId
    )

    if (!turn) {
      // Allow inspecting a live turn if messageId === 'live'
      if (messageId === 'live' && activeTurn && !activeTurn.done) {
        const liveAgg = aggregateTurnDiffs(activeTurn.parts)
        return {
          chatId,
          messageId: 'live',
          turnIndex: projection.turns.length + 1,
          promptPreview: '当前进行中的轮次',
          files: liveAgg.files,
          outputPaths: liveAgg.outputPaths,
        }
      }
      return null
    }

    if (turn.assistantMessageId) {
      const assistant = messages.find((msg) => msg.id === turn.assistantMessageId)
      if (!assistant) return null
      const agg = aggregateTurnDiffs(assistant.parts)
      return {
        chatId,
        messageId: assistant.id,
        turnIndex: turn.turnIndex,
        promptPreview: turn.promptPreview,
        files: agg.files,
        outputPaths: agg.outputPaths,
      }
    }

    // Pending turn currently streaming: use activeTurn parts if available.
    if (activeTurn && !activeTurn.done && turn.turnIndex === projection.turns.length) {
      const liveAgg = aggregateTurnDiffs(activeTurn.parts)
      return {
        chatId,
        messageId: turn.userMessageId,
        turnIndex: turn.turnIndex,
        promptPreview: turn.promptPreview,
        files: liveAgg.files,
        outputPaths: liveAgg.outputPaths,
      }
    }

    return {
      chatId,
      messageId: turn.userMessageId,
      turnIndex: turn.turnIndex,
      promptPreview: turn.promptPreview,
      files: [],
      outputPaths: [],
    }
  }
}
