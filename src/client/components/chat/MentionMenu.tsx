/**
 * MentionMenu.tsx - Unified `@file` / `@session` mention popup rendered above
 * ChatComposer. Supports pure-Chinese category tabs (全部 / 文件 / 会话),
 * live directory drill-down & parent navigation via fileManagerApi, and
 * cross-Agent read-only session referencing.
 */
import type { MouseEvent as ReactMouseEvent } from 'react'
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  File02Icon,
  FolderIcon,
} from '@untitledui-icons/react/line'
import type { AcpChatSummary } from '@shared/acp'
import type { AgentType, ManagedFileEntry } from '@shared/types'
import AgentIcon from '../AgentIcon'

export type MentionTab = 'all' | 'files' | 'sessions'

export type MentionMenuItem =
  | { kind: 'parent'; key: string; dirPrefix: string }
  | { kind: 'folder'; key: string; entry: ManagedFileEntry; relPath: string }
  | { kind: 'file'; key: string; entry: ManagedFileEntry; relPath: string }
  | { kind: 'session'; key: string; chat: AcpChatSummary }

export interface MentionMenuProps {
  tab: MentionTab
  onSelectTab: (tab: MentionTab) => void
  dirPrefix: string
  items: MentionMenuItem[]
  activeIndex: number
  loadingFiles: boolean
  fileError: string | null
  hasFileContext: boolean
  onSelectItem: (item: MentionMenuItem) => void
  onKeepFocus: (event: ReactMouseEvent) => void
}

const TABS: Array<{ id: MentionTab; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'files', label: '文件' },
  { id: 'sessions', label: '会话' },
]

function folderLeaf(pathValue: string): string {
  const clean = pathValue.replace(/\\/g, '/').replace(/\/+$/, '')
  return clean.split('/').pop() || clean
}

function agentDisplayLabel(agentId: string): string {
  switch (agentId) {
    case 'agy':
      return 'Antigravity'
    case 'claude':
      return 'Claude'
    case 'codex':
      return 'Codex'
    case 'dsh':
      return 'DeepSeek'
    default:
      return agentId
  }
}

export default function MentionMenu({
  tab,
  onSelectTab,
  dirPrefix,
  items,
  activeIndex,
  loadingFiles,
  fileError,
  hasFileContext,
  onSelectItem,
  onKeepFocus,
}: MentionMenuProps) {
  return (
    <div
      className="mobile-scroll-y absolute bottom-full left-0 right-0 z-20 mb-2 overflow-hidden rounded-2xl border border-border bg-elevated shadow-xl md:rounded-xl"
      data-testid="mention-menu"
      role="listbox"
      aria-label="引用文件与会话"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border-subtle px-2.5 py-1.5">
        <div className="flex items-center gap-1" role="tablist" aria-label="引用分类">
          {TABS.map((entry) => {
            const active = tab === entry.id
            return (
              <button
                key={entry.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`mention-tab-${entry.id}`}
                onMouseDown={onKeepFocus}
                onClick={() => onSelectTab(entry.id)}
                className={`rounded px-2 py-0.5 text-[12px] transition-colors ${
                  active
                    ? 'bg-hover font-medium text-primary'
                    : 'text-muted hover:bg-hover/60 hover:text-primary'
                }`}
              >
                {entry.label}
              </button>
            )
          })}
        </div>
        {dirPrefix && tab !== 'sessions' && (
          <span
            data-testid="mention-breadcrumb"
            className="min-w-0 truncate font-mono text-[11px] text-muted"
            title={dirPrefix}
          >
            {dirPrefix}/
          </span>
        )}
      </div>

      <div className="max-h-64 overflow-y-auto overscroll-contain py-1">
        {loadingFiles && items.length === 0 ? (
          <div className="px-3 py-3 text-center text-xs text-muted">正在加载目录</div>
        ) : fileError && items.length === 0 && tab === 'files' ? (
          <div className="px-3 py-3 text-center text-xs text-danger">{fileError}</div>
        ) : items.length === 0 ? (
          <div className="px-3 py-3 text-center text-xs text-muted">
            {tab === 'files' && !hasFileContext ? '当前暂无可浏览的工作区目录' : '无匹配的文件或会话'}
          </div>
        ) : (
          items.map((item, idx) => {
            const selected = idx === activeIndex
            const baseCls = `flex min-h-[40px] w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs transition-colors md:min-h-0 ${
              selected ? 'bg-hover text-primary' : 'text-secondary hover:bg-hover/60'
            }`

            if (item.kind === 'parent') {
              return (
                <button
                  key={item.key}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-testid="mention-item-parent"
                  onMouseDown={onKeepFocus}
                  onClick={() => onSelectItem(item)}
                  className={baseCls}
                >
                  <ArrowLeftIcon className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                  <span className="font-medium text-secondary">返回上级目录</span>
                </button>
              )
            }

            if (item.kind === 'folder') {
              return (
                <button
                  key={item.key}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-testid="mention-item-folder"
                  data-path={item.relPath}
                  onMouseDown={onKeepFocus}
                  onClick={() => onSelectItem(item)}
                  className={baseCls}
                >
                  <FolderIcon className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate font-mono text-primary">
                    {item.entry.name}/
                  </span>
                  <ChevronRightIcon className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                </button>
              )
            }

            if (item.kind === 'file') {
              return (
                <button
                  key={item.key}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-testid="mention-item-file"
                  data-path={item.relPath}
                  onMouseDown={onKeepFocus}
                  onClick={() => onSelectItem(item)}
                  className={baseCls}
                >
                  <File02Icon className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                  <span className="truncate font-mono text-primary">{item.entry.name}</span>
                  {item.relPath !== item.entry.name && (
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted">
                      {item.relPath}
                    </span>
                  )}
                </button>
              )
            }

            return (
              <button
                key={item.key}
                type="button"
                role="option"
                aria-selected={selected}
                data-testid="mention-item-session"
                data-chat-id={item.chat.id}
                onMouseDown={onKeepFocus}
                onClick={() => onSelectItem(item)}
                className={baseCls}
              >
                <AgentIcon agentType={item.chat.agentId as AgentType} className="h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate text-primary">{item.chat.title}</span>
                <span className="shrink-0 rounded bg-surface px-1.5 py-0.5 text-[10px] text-muted">
                  {agentDisplayLabel(item.chat.agentId)}
                </span>
                {item.chat.cwd && (
                  <span className="hidden shrink-0 font-mono text-[10px] text-muted sm:inline">
                    {folderLeaf(item.chat.cwd)}
                  </span>
                )}
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}
