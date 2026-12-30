/**
 * sessionSnapshot.ts - Builds bounded, read-only Markdown snapshots of an ACP
 * chat session so any other chat (across Claude, Codex, Antigravity, dsh) can
 * inject its context safely without mutating the referenced session.
 */
import type {
  ChatSessionSnapshot,
  ChatSessionSnapshotExcerpt,
} from '../../shared/acp'
import { aggregateTurnDiffs, type ChatProjectionRegistry } from './projections'
import type { AcpChatStore, StoredAcpChat } from './store'

export interface SessionSnapshotOptions {
  maxMessages?: number
  maxCharsPerMessage?: number
  maxTotalChars?: number
}

const DEFAULT_MAX_MESSAGES = 12
const DEFAULT_MAX_CHARS_PER_MESSAGE = 1800
const DEFAULT_MAX_TOTAL_CHARS = 12_000

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function truncateText(text: string, limit: number): { text: string; truncated: boolean } {
  const trimmed = text.trim()
  if (trimmed.length <= limit) return { text: trimmed, truncated: false }
  return { text: `${trimmed.slice(0, Math.max(0, limit - 1))}…`, truncated: true }
}

export function buildSessionSnapshot(
  store: AcpChatStore,
  projections: ChatProjectionRegistry,
  targetChat: StoredAcpChat,
  options: SessionSnapshotOptions = {}
): ChatSessionSnapshot {
  const maxMessages = Math.max(1, options.maxMessages ?? DEFAULT_MAX_MESSAGES)
  const maxCharsPerMessage = Math.max(100, options.maxCharsPerMessage ?? DEFAULT_MAX_CHARS_PER_MESSAGE)
  const maxTotalChars = Math.max(500, options.maxTotalChars ?? DEFAULT_MAX_TOTAL_CHARS)

  const projection = projections.getProjection(targetChat.id)
  const allMessages = store
    .listMessages(targetChat.id)
    .filter((msg) => msg.role === 'user' || msg.role === 'assistant')

  let truncated = allMessages.length > maxMessages
  const recent = allMessages.slice(-maxMessages)

  const excerpts: ChatSessionSnapshotExcerpt[] = []
  let usedChars = 0

  for (const msg of recent) {
    const rawContent = msg.content.trim()
    const agg = msg.role === 'assistant' ? aggregateTurnDiffs(msg.parts) : null
    const modifiedPaths = agg && agg.outputPaths.length > 0 ? agg.outputPaths : undefined

    if (!rawContent && !modifiedPaths?.length) continue

    const remaining = maxTotalChars - usedChars
    if (remaining <= 80) {
      truncated = true
      break
    }

    const allowance = Math.min(maxCharsPerMessage, remaining)
    const clipped = truncateText(rawContent || '（无文本正文，仅含文件改动）', allowance)
    if (clipped.truncated) truncated = true
    usedChars += clipped.text.length

    excerpts.push({
      role: msg.role as 'user' | 'assistant',
      content: clipped.text,
      createdAt: msg.createdAt,
      ...(modifiedPaths ? { modifiedPaths } : {}),
    })
  }

  const lines: string[] = [
    `<referenced_session read_only="true" title="${escapeXmlAttr(targetChat.title)}" agent="${escapeXmlAttr(targetChat.agentId)}" cwd="${escapeXmlAttr(targetChat.cwd)}">`,
    `说明：以下为跨会话只读快照（共 ${projection.turnCount} 轮对话），仅供上下文参考，请勿修改原会话状态。`,
  ]

  if (projection.deliverables.length > 0) {
    lines.push('')
    lines.push('### 涉及改动文件')
    for (const file of projection.deliverables.slice(0, 30)) {
      const stats =
        file.added > 0 || file.removed > 0 ? ` (+${file.added} -${file.removed})` : ''
      lines.push(`- ${file.path}${stats}`)
    }
  }

  if (excerpts.length > 0) {
    lines.push('')
    lines.push('### 近期对话摘录')
    for (const ex of excerpts) {
      const speaker = ex.role === 'user' ? '用户' : '助手'
      lines.push(`**${speaker}**：${ex.content}`)
      if (ex.modifiedPaths?.length) {
        lines.push(`改动文件：${ex.modifiedPaths.join('、')}`)
      }
      lines.push('')
    }
  } else {
    lines.push('')
    lines.push('（该会话暂无可摘录的对话消息）')
  }

  if (truncated) {
    lines.push('（更早消息或超长正文已按只读快照上限截断）')
  }
  lines.push('</referenced_session>')

  return {
    chatId: targetChat.id,
    title: targetChat.title,
    agentId: targetChat.agentId,
    cwd: targetChat.cwd,
    turnCount: projection.turnCount,
    deliverables: projection.deliverables,
    excerpts,
    markdown: lines.join('\n'),
    truncated,
  }
}
