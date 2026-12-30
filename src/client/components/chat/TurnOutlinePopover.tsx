/**
 * TurnOutlinePopover.tsx - Whole-session turn outline popover backed by
 * GET /api/chats/:id/projection. Lists every turn across paginated history,
 * supports cross-page jump, and opens single-turn Diff Review directly.
 */
import { useEffect, useMemo, useState } from 'react'
import {
  FileCode01Icon,
  SearchSmIcon,
  XCloseIcon,
} from '@untitledui-icons/react/line'
import type { ChatSessionProjection, ChatTurnOutlineEntry } from '@shared/acp'
import { fetchChatProjection } from '../../lib/chatProjectionApi'

export interface TurnOutlinePopoverProps {
  chatId: string
  systemUser?: string
  activeMessageId?: string | null
  /** Triggers a refresh when the chat receives or deletes messages. */
  refreshKey?: number
  onJumpToTurn: (turn: ChatTurnOutlineEntry) => void
  onOpenDiffReview?: (turn: ChatTurnOutlineEntry) => void
  onClose: () => void
}

function statusLabel(status: ChatTurnOutlineEntry['status']): string | null {
  switch (status) {
    case 'running':
      return '进行中'
    case 'interrupted':
      return '已中断'
    case 'error':
      return '出错'
    case 'pending':
      return '等待回复'
    default:
      return null
  }
}

export default function TurnOutlinePopover({
  chatId,
  systemUser,
  activeMessageId,
  refreshKey = 0,
  onJumpToTurn,
  onOpenDiffReview,
  onClose,
}: TurnOutlinePopoverProps) {
  const [projection, setProjection] = useState<ChatSessionProjection | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    void fetchChatProjection(chatId, systemUser)
      .then((next) => {
        if (cancelled) return
        setProjection(next)
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : '加载大纲失败')
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [chatId, systemUser, refreshKey])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const turns = projection?.turns ?? []
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return turns
    return turns.filter(
      (turn) =>
        turn.promptPreview.toLowerCase().includes(q) ||
        String(turn.turnIndex) === q ||
        turn.outputPaths.some((p) => p.toLowerCase().includes(q))
    )
  }, [query, turns])

  return (
    <div
      data-testid="turn-outline-popover"
      role="dialog"
      aria-label="会话轮次大纲"
      className="mt-1.5 w-full max-w-[420px] overflow-hidden rounded-lg border border-border bg-elevated shadow-lg"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border-subtle px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="text-[13px] font-medium text-primary">轮次大纲</span>
          {projection && (
            <span className="rounded bg-surface px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-muted">
              {projection.turnCount}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭大纲"
          className="flex size-6 items-center justify-center rounded text-muted transition-colors hover:bg-hover hover:text-primary"
        >
          <XCloseIcon className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {turns.length >= 8 && (
        <div className="border-b border-border-subtle px-2.5 py-2">
          <div className="flex items-center gap-1.5 rounded border border-border bg-base px-2 py-1 focus-within:border-secondary">
            <SearchSmIcon className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="筛选轮次或文件名"
              data-testid="turn-outline-filter"
              className="w-full bg-transparent text-[12px] text-primary outline-none placeholder:text-muted"
            />
          </div>
        </div>
      )}

      <div className="max-h-[340px] overflow-y-auto overscroll-contain p-1.5">
        {loading && !projection ? (
          <div className="px-2.5 py-4 text-center text-[12px] text-muted">加载中</div>
        ) : error ? (
          <div className="px-2.5 py-3 text-center text-[12px] text-danger">{error}</div>
        ) : filtered.length === 0 ? (
          <div className="px-2.5 py-4 text-center text-[12px] text-muted">
            {query.trim() ? '无匹配轮次' : '暂无轮次记录'}
          </div>
        ) : (
          <ul className="space-y-0.5" data-testid="turn-outline-list">
            {filtered.map((turn) => {
              const isCurrent =
                activeMessageId != null &&
                (turn.userMessageId === activeMessageId ||
                  turn.assistantMessageId === activeMessageId)
              const fileCount = turn.outputPaths.length
              const label = statusLabel(turn.status)
              const added = turn.modifiedFiles.reduce((sum, f) => sum + f.added, 0)
              const removed = turn.modifiedFiles.reduce((sum, f) => sum + f.removed, 0)
              return (
                <li
                  key={`${turn.turnIndex}-${turn.userMessageId}`}
                  className={`group flex items-center gap-1.5 rounded px-2 py-1.5 transition-colors ${
                    isCurrent ? 'bg-hover text-primary' : 'hover:bg-hover/70 text-secondary'
                  }`}
                >
                  <button
                    type="button"
                    data-testid="turn-outline-item"
                    data-turn-index={turn.turnIndex}
                    onClick={() => onJumpToTurn(turn)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <span className="w-7 shrink-0 font-mono text-[11px] tabular-nums text-muted">
                      #{turn.turnIndex}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[12px] text-primary">
                      {turn.promptPreview}
                    </span>
                    {label && (
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                          turn.status === 'error'
                            ? 'bg-danger/15 text-danger'
                            : turn.status === 'running'
                              ? 'bg-working/15 text-working'
                              : 'bg-surface text-muted'
                        }`}
                      >
                        {label}
                      </span>
                    )}
                    {fileCount > 0 && (
                      <span className="flex shrink-0 items-center gap-1 font-mono text-[10px] tabular-nums text-muted">
                        <span>{fileCount} 文件</span>
                        {(added > 0 || removed > 0) && (
                          <>
                            {added > 0 && <span className="text-waiting">+{added}</span>}
                            {removed > 0 && <span className="text-danger">-{removed}</span>}
                          </>
                        )}
                      </span>
                    )}
                  </button>
                  {fileCount > 0 && onOpenDiffReview && (
                    <button
                      type="button"
                      data-testid="turn-outline-diff-btn"
                      aria-label={`审查第 ${turn.turnIndex} 轮变更`}
                      title="单轮 Diff Review"
                      onClick={(event) => {
                        event.stopPropagation()
                        onOpenDiffReview(turn)
                      }}
                      className="flex size-6 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-surface hover:text-accent"
                    >
                      <FileCode01Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}
