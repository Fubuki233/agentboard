/**
 * TurnDeliverablesCard.tsx - Compact end-of-turn summary card for files modified
 * or produced during an assistant turn. Supports opening any file directly in
 * the editor or launching a dedicated single-turn Diff Review tab.
 */
import type { MouseEvent } from 'react'
import { File02Icon, FileCode01Icon } from '@untitledui-icons/react/line'
import { dispatchOpenDiffReview } from '../../lib/chatNavigation'
import type { TurnDeliverables } from '../../lib/turnDeliverables'
import { useChatStore } from '../../stores/chatStore'

export interface TurnDeliverablesCardProps {
  deliverables: TurnDeliverables
  onOpenFile?: (path: string) => void
}

function splitDisplayPath(filePath: string): { name: string; dir: string } {
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '')
  const idx = normalized.lastIndexOf('/')
  if (idx < 0) return { name: normalized, dir: '' }
  return {
    name: normalized.slice(idx + 1),
    dir: normalized.slice(0, idx),
  }
}

function resolveTurnContext(event: MouseEvent<HTMLElement>): {
  chatId: string
  systemUser: string
  cwd: string
  messageId?: string
  turnIndex?: number
} {
  const messageEl =
    typeof event.currentTarget?.closest === 'function'
      ? event.currentTarget.closest<HTMLElement>('[data-chat-message-id]')
      : null
  const messageId = messageEl?.getAttribute('data-chat-message-id') ?? undefined

  const chatState = useChatStore.getState()
  if (messageId) {
    for (const detail of Object.values(chatState.detailsById)) {
      if (!detail) continue
      const match = detail.messages.find((msg) => msg.id === messageId)
      if (match) {
        const userTurnsBefore = detail.messages
          .slice(0, detail.messages.indexOf(match) + 1)
          .filter((msg) => msg.role === 'user').length
        return {
          chatId: detail.id,
          systemUser: detail.systemUser,
          cwd: detail.cwd,
          messageId,
          turnIndex: userTurnsBefore > 0 ? userTurnsBefore : undefined,
        }
      }
    }
  }

  const activeChatId = chatState.selectedChatId
  const chat =
    (activeChatId ? chatState.detailsById[activeChatId] ?? chatState.chats.find((c) => c.id === activeChatId) : null) ??
    chatState.chats[0]
  return {
    chatId: chat?.id ?? 'current',
    systemUser: chat?.systemUser ?? '',
    cwd: chat?.cwd ?? '',
    messageId,
  }
}

export default function TurnDeliverablesCard({
  deliverables,
  onOpenFile,
}: TurnDeliverablesCardProps) {
  const totalCount = deliverables.allPaths.length
  if (totalCount === 0) return null

  const openDiffReview = (event: MouseEvent<HTMLElement>, initialFile?: string) => {
    const ctx = resolveTurnContext(event)
    dispatchOpenDiffReview({
      chatId: ctx.chatId,
      systemUser: ctx.systemUser,
      cwd: ctx.cwd,
      messageId: ctx.messageId,
      turnIndex: ctx.turnIndex,
      title: ctx.turnIndex ? `第 ${ctx.turnIndex} 轮变更` : '单轮变更审查',
      initialFile,
      diffs: deliverables.files,
      outputPaths: deliverables.allPaths,
    })
  }

  return (
    <div
      data-testid="turn-deliverables-card"
      className="mt-2.5 overflow-hidden rounded-lg border border-border bg-elevated text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface/50 px-3 py-1.5">
        <div className="flex items-center gap-2">
          <span className="font-medium text-primary">本轮改动</span>
          <span className="font-mono text-[11px] tabular-nums text-muted">
            {totalCount} 个文件
          </span>
          {(deliverables.totalAdded > 0 || deliverables.totalRemoved > 0) && (
            <span className="flex items-center gap-1 font-mono text-[11px] tabular-nums">
              {deliverables.totalAdded > 0 && (
                <span className="text-waiting">+{deliverables.totalAdded}</span>
              )}
              {deliverables.totalRemoved > 0 && (
                <span className="text-danger">-{deliverables.totalRemoved}</span>
              )}
            </span>
          )}
        </div>
        <button
          type="button"
          data-testid="turn-diff-review-btn"
          onClick={(event) => openDiffReview(event)}
          className="inline-flex items-center gap-1 rounded border border-border bg-base px-2 py-0.5 text-[11px] font-medium text-primary transition-colors hover:border-accent/60 hover:bg-hover hover:text-accent"
        >
          <FileCode01Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Diff Review</span>
        </button>
      </div>

      <ul className="divide-y divide-border-subtle/70">
        {deliverables.files.map((file) => {
          const { name, dir } = splitDisplayPath(file.path)
          return (
            <li
              key={file.path}
              className="flex items-center gap-2 px-3 py-1.5 transition-colors hover:bg-hover/50"
            >
              <button
                type="button"
                onClick={() => onOpenFile?.(file.path)}
                title={file.path}
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
              >
                <File02Icon className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                <span className="truncate font-mono text-[12px] text-primary hover:text-accent">
                  {name}
                </span>
                {dir && (
                  <span className="min-w-0 truncate font-mono text-[11px] text-muted">
                    {dir}
                  </span>
                )}
              </button>
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                  file.status === 'added'
                    ? 'bg-waiting/15 text-waiting'
                    : 'bg-surface text-muted'
                }`}
              >
                {file.status === 'added' ? '新增' : '修改'}
              </span>
              <span className="flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums">
                {file.added > 0 && <span className="text-waiting">+{file.added}</span>}
                {file.removed > 0 && <span className="text-danger">-{file.removed}</span>}
              </span>
              <button
                type="button"
                aria-label={`查看 ${name} 差异`}
                title="查看差异"
                onClick={(event) => openDiffReview(event, file.path)}
                className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-muted transition-colors hover:bg-surface hover:text-accent"
              >
                差异
              </button>
            </li>
          )
        })}

        {deliverables.extraPaths.map((filePath) => {
          const { name, dir } = splitDisplayPath(filePath)
          return (
            <li
              key={filePath}
              className="flex items-center gap-2 px-3 py-1.5 transition-colors hover:bg-hover/50"
            >
              <button
                type="button"
                onClick={() => onOpenFile?.(filePath)}
                title={filePath}
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
              >
                <File02Icon className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                <span className="truncate font-mono text-[12px] text-primary hover:text-accent">
                  {name}
                </span>
                {dir && (
                  <span className="min-w-0 truncate font-mono text-[11px] text-muted">
                    {dir}
                  </span>
                )}
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
