/**
 * DiffReviewPanel.tsx - Single-turn Diff Review workspace panel.
 * Loads full uncompacted per-file diffs from GET /api/chats/:id/turns/:messageId/diffs
 * (falling back to inline diffs for streaming/offline turns) and renders a file list
 * beside Monaco's native createDiffEditor via MonacoFilePreview.
 */
import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import type { IDockviewPanelProps } from 'dockview-react'
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  Edit02Icon,
  File02Icon,
} from '@untitledui-icons/react/line'
import type { ChatTurnDiffFile } from '@shared/acp'
import { fetchTurnDiffs } from '../lib/chatProjectionApi'
import { toRelativeWorkspacePath } from '../lib/chatPromptInsert'
import { chatPanelId } from '../lib/filePanels'
import { useWorkspaceStore } from '../stores/workspaceStore'
import type { DiffReviewTabParams } from './workspaceContext'

const MonacoFilePreview = lazy(() => import('./MonacoFilePreview'))

function fileBaseName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

export interface DiffReviewContentProps {
  chatId: string
  systemUser: string
  cwd: string
  messageId?: string
  turnIndex?: number
  title?: string
  initialFile?: string
  inlineDiffs?: ChatTurnDiffFile[]
  inlineOutputPaths?: string[]
  onOpenFile?: (filePath: string) => void
}

export function DiffReviewContent({
  chatId,
  systemUser,
  cwd,
  messageId,
  turnIndex,
  title,
  initialFile,
  inlineDiffs,
  inlineOutputPaths,
  onOpenFile,
}: DiffReviewContentProps) {
  const [files, setFiles] = useState<ChatTurnDiffFile[]>(inlineDiffs ?? [])
  const [outputPaths, setOutputPaths] = useState<string[]>(inlineOutputPaths ?? [])
  const [promptPreview, setPromptPreview] = useState<string>('')
  const [resolvedTurnIndex, setResolvedTurnIndex] = useState<number | undefined>(turnIndex)
  const [loading, setLoading] = useState<boolean>(Boolean(messageId))
  const [error, setError] = useState<string | null>(null)
  const [selectedPath, setSelectedPath] = useState<string | null>(
    initialFile ?? inlineDiffs?.[0]?.path ?? inlineOutputPaths?.[0] ?? null
  )

  useEffect(() => {
    setFiles(inlineDiffs ?? [])
    setOutputPaths(inlineOutputPaths ?? [])
    setSelectedPath((prev) => initialFile ?? prev ?? inlineDiffs?.[0]?.path ?? inlineOutputPaths?.[0] ?? null)
  }, [initialFile, inlineDiffs, inlineOutputPaths])

  useEffect(() => {
    if (!messageId) {
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    void fetchTurnDiffs(chatId, messageId, systemUser || undefined)
      .then((payload) => {
        if (cancelled) return
        if (payload.files.length > 0 || !inlineDiffs?.length) {
          setFiles(payload.files)
        }
        if (payload.outputPaths.length > 0 || !inlineOutputPaths?.length) {
          setOutputPaths(payload.outputPaths)
        }
        setPromptPreview(payload.promptPreview)
        setResolvedTurnIndex(payload.turnIndex)
        setSelectedPath((current) => {
          if (initialFile && (payload.files.some((f) => f.path === initialFile) || payload.outputPaths.includes(initialFile))) {
            return initialFile
          }
          if (current && (payload.files.some((f) => f.path === current) || payload.outputPaths.includes(current))) {
            return current
          }
          return payload.files[0]?.path ?? payload.outputPaths[0] ?? null
        })
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        // Fall back gracefully to inline diffs when available.
        if (!inlineDiffs?.length && !inlineOutputPaths?.length) {
          setError(err instanceof Error ? err.message : '加载单轮变更失败')
        }
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [chatId, messageId, systemUser, initialFile, inlineDiffs, inlineOutputPaths])

  const allEntries = useMemo(() => {
    const byPath = new Map(files.map((file) => [file.path, file]))
    const ordered: Array<{ path: string; diff: ChatTurnDiffFile | null }> = []
    const seen = new Set<string>()
    for (const file of files) {
      seen.add(file.path)
      ordered.push({ path: file.path, diff: file })
    }
    for (const p of outputPaths) {
      if (seen.has(p)) continue
      seen.add(p)
      ordered.push({ path: p, diff: byPath.get(p) ?? null })
    }
    return ordered
  }, [files, outputPaths])

  const activeIndex = useMemo(() => {
    if (allEntries.length === 0) return -1
    const idx = selectedPath ? allEntries.findIndex((entry) => entry.path === selectedPath) : -1
    return idx >= 0 ? idx : 0
  }, [allEntries, selectedPath])

  const activeEntry = activeIndex >= 0 ? allEntries[activeIndex] ?? null : null
  const totalAdded = files.reduce((sum, file) => sum + file.added, 0)
  const totalRemoved = files.reduce((sum, file) => sum + file.removed, 0)

  const handleOpenInEditor = (filePath: string) => {
    if (onOpenFile) {
      onOpenFile(filePath)
      return
    }
    useWorkspaceStore.getState().openFile({
      sessionId: chatPanelId(chatId),
      systemUser,
      path: filePath,
    })
  }

  const goRelative = (delta: -1 | 1) => {
    if (allEntries.length <= 1 || activeIndex < 0) return
    const nextIdx = (activeIndex + delta + allEntries.length) % allEntries.length
    setSelectedPath(allEntries[nextIdx]!.path)
  }

  return (
    <div
      className="flex h-full min-h-0 w-full flex-col bg-base text-primary"
      data-testid="diff-review-panel"
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3 py-2 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 font-medium text-primary">
            {resolvedTurnIndex ? `第 ${resolvedTurnIndex} 轮变更` : title || '单轮变更审查'}
          </span>
          {promptPreview && (
            <span className="min-w-0 truncate text-muted">{promptPreview}</span>
          )}
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted">
            {allEntries.length} 文件
          </span>
          {(totalAdded > 0 || totalRemoved > 0) && (
            <span className="flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums">
              {totalAdded > 0 && <span className="text-waiting">+{totalAdded}</span>}
              {totalRemoved > 0 && <span className="text-danger">-{totalRemoved}</span>}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {allEntries.length > 1 && (
            <>
              <button
                type="button"
                aria-label="上一个文件"
                onClick={() => goRelative(-1)}
                className="flex size-7 items-center justify-center rounded border border-border bg-base text-secondary transition-colors hover:bg-hover hover:text-primary"
              >
                <ChevronLeftIcon className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <span className="font-mono text-[11px] tabular-nums text-muted">
                {activeIndex + 1}/{allEntries.length}
              </span>
              <button
                type="button"
                aria-label="下一个文件"
                onClick={() => goRelative(1)}
                className="flex size-7 items-center justify-center rounded border border-border bg-base text-secondary transition-colors hover:bg-hover hover:text-primary"
              >
                <ChevronRightIcon className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </>
          )}
          {activeEntry && (
            <button
              type="button"
              data-testid="diff-review-open-file"
              onClick={() => handleOpenInEditor(activeEntry.path)}
              className="inline-flex h-7 items-center gap-1 rounded border border-border bg-base px-2.5 text-[12px] text-secondary transition-colors hover:border-accent/60 hover:bg-hover hover:text-primary"
            >
              <Edit02Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>打开编辑</span>
            </button>
          )}
        </div>
      </div>

      {loading && allEntries.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-sm text-muted">
          正在加载单轮变更
        </div>
      ) : error && allEntries.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-sm text-danger">
          {error}
        </div>
      ) : allEntries.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-sm text-muted">
          本轮暂无可审查的文件变更
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <aside
            data-testid="diff-review-file-list"
            className="w-[240px] shrink-0 overflow-y-auto overscroll-contain border-r border-border bg-sidebar p-1.5"
          >
            <ul className="space-y-0.5">
              {allEntries.map((entry) => {
                const isSelected = activeEntry?.path === entry.path
                const rel = toRelativeWorkspacePath(entry.path, cwd)
                const name = fileBaseName(entry.path)
                return (
                  <li key={entry.path}>
                    <button
                      type="button"
                      data-testid="diff-review-file-item"
                      data-path={entry.path}
                      onClick={() => setSelectedPath(entry.path)}
                      title={entry.path}
                      className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs transition-colors ${
                        isSelected
                          ? 'bg-hover text-primary'
                          : 'text-secondary hover:bg-hover/60 hover:text-primary'
                      }`}
                    >
                      <File02Icon className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-mono text-[12px]">{name}</div>
                        {rel !== name && (
                          <div className="truncate font-mono text-[10px] text-muted">{rel}</div>
                        )}
                      </div>
                      {entry.diff && (
                        <span className="flex shrink-0 items-center gap-1 font-mono text-[10px] tabular-nums">
                          {entry.diff.added > 0 && (
                            <span className="text-waiting">+{entry.diff.added}</span>
                          )}
                          {entry.diff.removed > 0 && (
                            <span className="text-danger">-{entry.diff.removed}</span>
                          )}
                        </span>
                      )}
                    </button>
                  </li>
                )
              })}
            </ul>
          </aside>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {activeEntry && (
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-elevated/60 px-3 py-1 font-mono text-[11px] text-secondary">
                <span className="truncate" title={activeEntry.path}>
                  {toRelativeWorkspacePath(activeEntry.path, cwd)}
                </span>
                {activeEntry.diff && (
                  <span className="shrink-0 text-muted">
                    {activeEntry.diff.status === 'added' ? '新增文件' : `${activeEntry.diff.edits} 次编辑`}
                  </span>
                )}
              </div>
            )}

            {activeEntry?.diff ? (
              <div className="min-h-0 flex-1 overflow-hidden">
                <Suspense
                  fallback={
                    <div className="flex h-full items-center justify-center text-xs text-muted">
                      正在加载差异视图
                    </div>
                  }
                >
                  <MonacoFilePreview
                    value={activeEntry.diff.newText}
                    diffOriginalValue={activeEntry.diff.oldText}
                    filePath={activeEntry.path}
                    ariaLabel={`变更差异 ${activeEntry.path}`}
                    readOnly
                  />
                </Suspense>
              </div>
            ) : activeEntry ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
                <p className="text-sm text-secondary">该文件在本轮未记录行内差异快照</p>
                <button
                  type="button"
                  onClick={() => handleOpenInEditor(activeEntry.path)}
                  className="rounded border border-border bg-elevated px-3 py-1.5 text-xs text-primary transition-colors hover:bg-hover"
                >
                  在编辑器中打开查看
                </button>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  )
}

export default function DiffReviewPanel({ params }: IDockviewPanelProps<DiffReviewTabParams>) {
  return (
    <DiffReviewContent
      chatId={params.chatId}
      systemUser={params.systemUser}
      cwd={params.cwd}
      messageId={params.messageId}
      turnIndex={params.turnIndex}
      title={params.title}
      initialFile={params.initialFile}
      inlineDiffs={params.diffs}
      inlineOutputPaths={params.outputPaths}
    />
  )
}
