/**
 * ChatPartsView.tsx - Renders structured ACP reply parts: Markdown text (with
 * Mermaid diagrams), collapsible thoughts, plans, tool calls with inline diffs,
 * interactive permission and question cards, and modified-file output chips.
 */
import { memo, useState } from 'react'
import {
  AlertCircleIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  File02Icon,
  ShieldTickIcon,
  TerminalIcon,
} from '@untitledui-icons/react/line'
import type { ChatDiffBlock, ChatPart } from '@shared/acp'
import MarkdownContent from '../MarkdownContent'
import ChatQuestionCard, { type ChatQuestionCardProps } from './ChatQuestionCard'

export interface ChatPartsViewProps {
  parts: ChatPart[]
  streaming?: boolean
  collapseToolsByDefault?: boolean
  /**
   * Claude Code asks for `thinking.display: "updates"`: reasoning comes back empty
   * and thinking text is a progress note for the user, which the CLI prints like a
   * reply. Show it as text instead of folding it away.
   */
  thoughtsAsText?: boolean
  onAnswerPermission?: (requestId: string, optionId: string | null) => void
  onAnswerQuestion?: ChatQuestionCardProps['onAnswer']
  onOpenFile?: (path: string, line?: number) => void
  resolveImageUrl?: (source: string) => string | null
  onImageOpen?: (source: string, alt: string) => void
}

function basename(filePath: string): string {
  const normalized = filePath.replace(/\/+$/, '')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

function ThoughtBlock({
  part,
  streaming,
}: {
  part: Extract<ChatPart, { type: 'thought' }>
  streaming?: boolean
}) {
  const [open, setOpen] = useState(false)
  const label =
    part.seconds !== undefined
      ? `思考过程 ${part.seconds}s`
      : streaming
        ? '正在思考...'
        : '思考过程'

  return (
    <div className="my-2 rounded-lg border border-border-subtle bg-elevated/80 text-sm md:text-[13px]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-[40px] w-full items-center gap-1.5 px-3 py-2 text-left text-secondary hover:text-primary md:min-h-0 md:px-3 md:py-2"
      >
        {open ? (
          <ChevronDownIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
        ) : (
          <ChevronRightIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
        )}
        <span className="font-medium">{label}</span>
      </button>
      {open && (
        <div className="border-t border-border-subtle px-3 py-2.5 font-mono text-xs leading-6 text-secondary whitespace-pre-wrap break-words">
          {part.text}
        </div>
      )}
    </div>
  )
}

function PlanBlock({ part }: { part: Extract<ChatPart, { type: 'plan' }> }) {
  if (part.entries.length === 0) return null
  return (
    <div className="my-2 rounded-lg border border-border bg-elevated px-3.5 py-2.5 text-sm md:text-[13px]">
      <div className="mb-1.5 font-medium text-secondary">执行计划</div>
      <ul className="space-y-1">
        {part.entries.map((entry, idx) => {
          const done = entry.status === 'completed'
          const active = entry.status === 'in_progress'
          return (
            <li key={`${part.id}-${idx}`} className="flex items-start gap-2 leading-5">
              <span
                className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                  done ? 'bg-waiting' : active ? 'bg-working' : 'bg-muted/60'
                }`}
              />
              <span className={done ? 'text-muted line-through' : 'text-primary'}>
                {entry.content}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function DiffPreview({
  diff,
  onOpenFile,
}: {
  diff: ChatDiffBlock
  onOpenFile?: (path: string) => void
}) {
  const oldLines = (diff.oldText ?? '').split('\n').filter((_, i, a) => !(a.length === 1 && a[0] === ''))
  const newLines = diff.newText.split('\n').filter((_, i, a) => !(a.length === 1 && a[0] === ''))

  return (
    <div className="mt-1.5 overflow-hidden rounded border border-border bg-base">
      <div className="flex items-center justify-between border-b border-border/70 bg-surface/60 px-2.5 py-1 text-[11px]">
        <button
          type="button"
          onClick={() => onOpenFile?.(diff.path)}
          className="truncate font-mono text-accent hover:underline"
          title={diff.path}
        >
          {diff.path}
        </button>
        <span className="shrink-0 font-mono text-[10px] text-muted">
          +{newLines.length} -{oldLines.length}
        </span>
      </div>
      <pre className="max-h-60 overflow-auto p-2 font-mono text-[11px] leading-4">
        {oldLines.slice(0, 40).map((line, idx) => (
          <div key={`o-${idx}`} className="bg-danger/10 px-1 text-danger">
            - {line}
          </div>
        ))}
        {newLines.slice(0, 60).map((line, idx) => (
          <div key={`n-${idx}`} className="bg-waiting/10 px-1 text-waiting">
            + {line}
          </div>
        ))}
      </pre>
    </div>
  )
}

const ToolCallBlock = memo(function ToolCallBlock({
  part,
  collapseByDefault,
  onOpenFile,
}: {
  part: Extract<ChatPart, { type: 'tool' }>
  collapseByDefault?: boolean
  onOpenFile?: (path: string, line?: number) => void
}) {
  const [open, setOpen] = useState(!collapseByDefault && Boolean(part.diffs?.length))
  const hasDetails = Boolean(
    part.input || part.output || (part.diffs && part.diffs.length > 0) || (part.locations && part.locations.length > 0)
  )

  const statusDotClass =
    part.status === 'completed'
      ? 'bg-waiting'
      : part.status === 'failed'
        ? 'bg-danger'
        : 'bg-working animate-pulse'

  return (
    <div className="my-2 rounded-lg border border-border bg-elevated text-sm md:text-[13px]">
      <button
        type="button"
        onClick={() => hasDetails && setOpen((v) => !v)}
        className={`flex min-h-[40px] w-full items-center gap-2 px-3 py-2 text-left md:min-h-0 md:px-3 md:py-2 ${
          hasDetails ? 'cursor-pointer hover:bg-hover/60' : 'cursor-default'
        }`}
      >
        <span className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass}`} />
        <TerminalIcon className="h-4 w-4 shrink-0 text-muted" />
        <span className="min-w-0 flex-1 truncate font-medium text-primary">{part.title}</span>
        {part.seconds !== undefined && (
          <span className="shrink-0 font-mono text-xs tabular-nums text-muted">
            {part.seconds}s
          </span>
        )}
        {hasDetails &&
          (open ? (
            <ChevronDownIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
          ) : (
            <ChevronRightIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
          ))}
      </button>

      {open && hasDetails && (
        <div className="space-y-2 border-t border-border/70 px-2.5 py-2">
          {part.locations && part.locations.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {part.locations.map((loc, idx) => (
                <button
                  key={`${part.id}-loc-${idx}`}
                  type="button"
                  onClick={() => onOpenFile?.(loc.path, loc.line)}
                  className="inline-flex items-center gap-1 rounded border border-border bg-base px-2 py-0.5 font-mono text-[11px] text-accent hover:bg-hover"
                  title={loc.path}
                >
                  <File02Icon className="h-3 w-3 shrink-0" />
                  <span>
                    {basename(loc.path)}
                    {loc.line ? `:${loc.line}` : ''}
                  </span>
                </button>
              ))}
            </div>
          )}

          {part.input && (
            <div>
              <div className="mb-1 text-[11px] uppercase tracking-wider text-muted">输入</div>
              <pre className="max-h-44 overflow-auto rounded border border-border bg-base p-2.5 font-mono text-xs leading-5 text-secondary whitespace-pre-wrap break-all">
                {part.input}
              </pre>
            </div>
          )}

          {part.diffs?.map((diff, idx) => (
            <DiffPreview key={`${part.id}-diff-${idx}`} diff={diff} onOpenFile={onOpenFile} />
          ))}

          {part.output && (
            <div>
              <div className="mb-1 text-[11px] uppercase tracking-wider text-muted">输出</div>
              <pre className="max-h-60 overflow-auto rounded border border-border bg-base p-2.5 font-mono text-xs leading-5 text-secondary whitespace-pre-wrap break-all">
                {part.output}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
})

function PermissionBlock({
  part,
  onAnswer,
}: {
  part: Extract<ChatPart, { type: 'permission' }>
  onAnswer?: (requestId: string, optionId: string | null) => void
}) {
  const [submitting, setSubmitting] = useState(false)

  const choose = (optionId: string | null) => {
    if (!onAnswer || submitting || part.status !== 'pending') return
    setSubmitting(true)
    onAnswer(part.requestId, optionId)
  }

  return (
    <div
      className="my-2 rounded-xl border border-approval/45 bg-approval/10 p-3.5 text-sm"
      data-testid="chat-permission-card"
    >
      <div className="flex items-start gap-2">
        <ShieldTickIcon className="mt-0.5 h-4 w-4 shrink-0 text-approval" />
        <div className="min-w-0 flex-1">
          <div className="font-medium text-primary">{part.title}</div>
          {part.description && (
            <pre className="mt-1.5 max-h-36 overflow-auto rounded border border-border bg-base/80 p-2 font-mono text-[11px] text-secondary whitespace-pre-wrap break-all">
              {part.description}
            </pre>
          )}
        </div>
      </div>

      {part.status === 'pending' ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {part.options.map((option) => {
            const isReject = option.kind?.includes('reject') || /deny|reject|cancel/i.test(option.name)
            return (
              <button
                key={option.optionId}
                type="button"
                disabled={submitting}
                onClick={() => choose(option.optionId)}
                className={`min-h-[42px] rounded-md px-3.5 py-2 text-sm font-medium transition-colors disabled:opacity-50 md:min-h-0 md:px-2.5 md:py-1 md:text-xs ${
                  isReject
                    ? 'border border-border bg-surface text-secondary hover:bg-hover hover:text-primary'
                    : 'bg-accent text-accent-foreground hover:bg-accent/90'
                }`}
              >
                {option.name}
              </button>
            )
          })}
          <button
            type="button"
            disabled={submitting}
            onClick={() => choose(null)}
            className="min-h-[42px] rounded-md border border-border px-3.5 py-2 text-sm text-muted hover:bg-hover hover:text-primary disabled:opacity-50 md:min-h-0 md:px-2.5 md:py-1 md:text-xs"
          >
            取消
          </button>
        </div>
      ) : (
        <div className="mt-2 flex items-center gap-1.5 text-[11px] text-secondary">
          <CheckCircleIcon className="h-3.5 w-3.5 text-waiting" />
          <span>{part.status === 'expired' ? '已过期' : `已选择：${part.chosenLabel ?? '完成'}`}</span>
        </div>
      )}
    </div>
  )
}

function ChatPartsView({
  parts,
  streaming,
  collapseToolsByDefault,
  thoughtsAsText,
  onAnswerPermission,
  onAnswerQuestion,
  onOpenFile,
  resolveImageUrl,
  onImageOpen,
}: ChatPartsViewProps) {
  // The card shows the question; the tool call that asked it would only repeat its raw input.
  const askedByTool = new Set(parts.map((part) => (part.type === 'question' ? part.toolCallId : undefined)))
  return (
    <div className="space-y-1.5">
      {parts.map((part) => {
        switch (part.type) {
          case 'thought':
            if (!thoughtsAsText) {
              return <ThoughtBlock key={part.id} part={part} streaming={streaming} />
            }
          // falls through
          case 'text':
            return (
              <MarkdownContent
                key={part.id}
                content={part.text}
                variant="compact"
                className="max-w-[44em]"
                onFileOpen={onOpenFile}
                resolveImageUrl={resolveImageUrl}
                onImageOpen={onImageOpen}
              />
            )
          case 'plan':
            return <PlanBlock key={part.id} part={part} />
          case 'question':
            return <ChatQuestionCard key={part.id} part={part} onAnswer={onAnswerQuestion} />
          case 'tool':
            if (askedByTool.has(part.id)) return null
            return (
              <ToolCallBlock
                key={part.id}
                part={part}
                collapseByDefault={collapseToolsByDefault}
                onOpenFile={onOpenFile}
              />
            )
          case 'permission':
            return (
              <PermissionBlock
                key={part.id}
                part={part}
                onAnswer={onAnswerPermission}
              />
            )
          case 'outputs':
            return (
              <div
                key={part.id}
                className="mt-2 flex flex-wrap items-center gap-1.5 rounded-md border border-border-subtle bg-surface/40 px-2.5 py-1.5 text-xs"
              >
                <span className="text-[11px] text-muted">已修改文件</span>
                {part.paths.map((filePath) => (
                  <button
                    key={filePath}
                    type="button"
                    onClick={() => onOpenFile?.(filePath)}
                    className="inline-flex items-center gap-1 rounded border border-border bg-base px-2 py-0.5 font-mono text-[11px] text-accent hover:bg-hover"
                    title={filePath}
                  >
                    <File02Icon className="h-3 w-3 shrink-0" />
                    <span>{basename(filePath)}</span>
                  </button>
                ))}
              </div>
            )
          case 'error':
            return (
              <div
                key={part.id}
                className="my-2 flex items-start gap-2 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger"
              >
                <AlertCircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                <span className="break-words">{part.message}</span>
              </div>
            )
          default:
            return null
        }
      })}
    </div>
  )
}

export default memo(ChatPartsView)
