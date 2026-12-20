/**
 * AgentSidebar.tsx - AgentWebUI-inspired unified desktop sidebar merging ACP
 * Chats and tmux terminal sessions into one pinned + day-grouped list with
 * search, scope filtering, mode switching, and collapsible hibernating/history.
 */
import { useMemo, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react'
import {
  ArchiveIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Copy01Icon,
  DotsHorizontalIcon,
  Edit02Icon,
  ChevronDownDoubleIcon,
  ClockIcon,
  FolderIcon,
  LayoutBottomIcon,
  LayoutGrid01Icon,
  GitBranch01Icon,
  MessageSquare01Icon,
  Pin01Icon,
  PlusIcon,
  SearchSmIcon,
  SwitchHorizontal01Icon,
  TerminalIcon,
  Trash01Icon,
  XCloseIcon,
} from '@untitledui-icons/react/line'
import type { AcpChatSummary } from '@shared/acp'
import type { AgentSession, AgentType, Session, SessionKillSource } from '@shared/types'
import { chatPanelId } from '../../lib/filePanels'
import {
  getBoardColumn,
  getChatStatusMeta,
  statusDotClassForColumn,
} from '../../lib/sessionBoard'
import { SESSION_DRAG_TYPE, setSessionDragImage, startSessionDrag } from '../../lib/sessionDrag'
import { useChatStore } from '../../stores/chatStore'
import { useSessionStore } from '../../stores/sessionStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { getSessionDisplayName } from '../../utils/sessionLabel'
import AgentIcon from '../AgentIcon'

export type SidebarScope = 'all' | 'chat' | 'terminal'

type MergedSidebarEntry =
  | { kind: 'chat'; id: string; pinned: boolean; projectPath: string; updatedAt: string; updatedMs: number; chat: AcpChatSummary }
  | { kind: 'tmux'; id: string; pinned: boolean; projectPath: string; updatedAt: string; updatedMs: number; session: Session }

function normalizeProjectKey(filePath: string): string {
  const trimmed = filePath.trim().replace(/\/+$/, '')
  return trimmed || '/'
}

export interface AgentSidebarProps {
  systemUser: string
  slot?: string
  selectedChatId: string | null
  onSelectChat: (chatId: string) => void
  onNewChat: () => void
  hideNewChat?: boolean
  onSwitchChatToTmux?: (chatId: string) => void
  onSwitchSessionToAcp?: (sessionId: string) => void
  onSwitchAllToTmux?: () => void
  onSwitchAllToAcp?: () => void
  // Existing tmux SessionList pass-through props
  sessions: Session[]
  activeAgentSessions: AgentSession[]
  hibernatingSessions: AgentSession[]
  historySessions: AgentSession[]
  selectedSessionId: string | null
  selectedHibernatingSessionId: string | null
  onSelectSession: (sessionId: string) => void
  onOpenSessionInBottom?: (sessionId: string) => void
  onOpenSessionInTab?: (sessionId: string) => void
  onSelectHibernating: (sessionId: string) => void
  onRenameSession: (sessionId: string, newName: string) => void
  onResumeSession: (sessionId: string) => void
  onHibernateSession: (sessionId: string) => void
  onKillSession: (sessionId: string, source?: SessionKillSource) => void
  onDuplicateSession: (sessionId: string) => void
  onMoveToSlot?: (sessionId: string) => void
  onMoveToHistory: (sessionId: string) => void
  onNewSession: () => void
  loading: boolean
  error: string | null
}

function dayGroupLabel(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '更早'
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfTarget = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const diffDays = Math.floor((startOfToday - startOfTarget) / 86_400_000)
  if (diffDays <= 0) return '今天'
  if (diffDays === 1) return '昨天'
  if (diffDays <= 7) return '近 7 天'
  return '更早'
}

function toMs(iso: string | undefined): number {
  if (!iso) return 0
  const parsed = Date.parse(iso)
  return Number.isNaN(parsed) ? 0 : parsed
}

function basename(filePath: string): string {
  const normalized = filePath.replace(/\/+$/, '')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

function formatCompactAge(iso: string | undefined): string {
  const ms = toMs(iso)
  if (!ms) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h`
  const diffDay = Math.floor(diffHr / 24)
  if (diffDay < 30) return `${diffDay}d`
  const diffMo = Math.floor(diffDay / 30)
  if (diffMo < 12) return `${diffMo}mo`
  return `${Math.floor(diffMo / 12)}y`
}

// Row menus open below the ⋯ button, or at the cursor on right-click.
type RowMenuAnchor = { x: number; y: number } | null
const ROW_MENU_WIDTH = 160
const ROW_MENU_MAX_HEIGHT = 260

function rowMenuPlacement(anchor: RowMenuAnchor): { className: string; style?: CSSProperties } {
  if (!anchor) return { className: 'absolute right-1 top-full mt-1' }
  return {
    className: 'fixed',
    style: {
      left: Math.max(8, Math.min(anchor.x, window.innerWidth - ROW_MENU_WIDTH - 8)),
      top: Math.max(8, Math.min(anchor.y, window.innerHeight - ROW_MENU_MAX_HEIGHT - 8)),
    },
  }
}

const DEFAULT_GROUP_VISIBLE = 5

function ChatSidebarRow({
  chat,
  active,
  systemUser,
  hidePath,
  onSelect,
  onForked,
  onSwitchToTmux,
}: {
  chat: AcpChatSummary
  active: boolean
  systemUser: string
  hidePath?: boolean
  onSelect: () => void
  onForked: (newChatId: string) => void
  onSwitchToTmux?: (chatId: string) => void
}) {
  const updateChat = useChatStore((state) => state.updateChat)
  const stopTurn = useChatStore((state) => state.stopTurn)
  const forkChat = useChatStore((state) => state.forkChat)
  const liveTurn = useChatStore((state) => state.liveTurns[chat.id])
  const isUnread = useChatStore((state) => state.unreadChatIds.includes(chat.id))

  const [menuOpen, setMenuOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [menuAnchor, setMenuAnchor] = useState<RowMenuAnchor>(null)
  const openMenuAtCursor = (event: ReactMouseEvent) => {
    if (renaming) return
    event.preventDefault()
    setMenuAnchor({ x: event.clientX, y: event.clientY })
    setMenuOpen(true)
  }
  const placement = rowMenuPlacement(menuAnchor)
  const [draft, setDraft] = useState(chat.title)

  const handleRename = async () => {
    const next = draft.trim()
    setRenaming(false)
    if (!next || next === chat.title) return
    await updateChat(chat.id, { systemUser, title: next })
  }

  const { column: chatColumn, label: statusLabel } = getChatStatusMeta(chat, liveTurn, isUnread)
  const statusDot = statusDotClassForColumn(chatColumn)

  const ageLabel = formatCompactAge(chat.updatedAt)

  const handleQuickArchive = () => {
    void (async () => {
      if (chat.liveStatus !== 'idle') {
        await stopTurn(chat.id, systemUser).catch(() => {})
      }
      await updateChat(chat.id, { systemUser, archived: true })
    })()
  }

  return (
    <div
      className={`session-row group relative flex min-h-[42px] items-center gap-2 rounded-lg px-2.5 py-2 text-sm transition-colors md:min-h-0 md:py-2 md:text-[15px] ${
        active
          ? 'bg-surface text-primary'
          : isUnread
            ? 'unread text-primary'
            : 'text-secondary hover:bg-hover hover:text-primary'
      }`}
      draggable={!renaming}
      onContextMenu={openMenuAtCursor}
      onDragStart={(event) => {
        event.dataTransfer.setData(SESSION_DRAG_TYPE, chatPanelId(chat.id))
        event.dataTransfer.effectAllowed = 'move'
        setSessionDragImage(event.dataTransfer, chat.title)
      }}
      data-testid={`sidebar-chat-row-${chat.id}`}
    >
      <button
        type="button"
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
      >
        <span className="relative flex h-5 w-5 shrink-0 items-center justify-center">
          <AgentIcon agentType={chat.agentId as AgentType} className="h-4 w-4 text-muted" />
          <span
            className={`absolute -bottom-0.5 -right-0.5 rounded-full ring-1 ring-base ${
              chatColumn !== 'idle' ? 'h-2 w-2' : 'h-1.5 w-1.5'
            } ${statusDot}`}
            title={statusLabel}
            aria-label={statusLabel}
            data-testid={`sidebar-chat-status-${chat.id}`}
            data-status={chatColumn}
          />
        </span>

        {renaming ? (
          <input
            type="text"
            autoFocus
            value={draft}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => void handleRename()}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') void handleRename()
              if (e.key === 'Escape') setRenaming(false)
            }}
            className="h-6 min-w-0 flex-1 rounded border border-border bg-base px-1.5 text-[14px] text-primary focus:border-secondary focus:outline-none"
          />
        ) : (
          <div className="min-w-0 flex-1">
            <div
              className={`truncate leading-6 ${
                active ? 'font-medium text-primary' : 'font-normal text-secondary group-hover:text-primary'
              }`}
            >
              {chat.title}
            </div>
            {!hidePath && (
              <div className="truncate font-mono text-[12px] leading-4 text-muted">
                {basename(chat.cwd)}
              </div>
            )}
          </div>
        )}
      </button>

      {chat.pinned && !menuOpen && (
        <Pin01Icon className="h-3 w-3 shrink-0 text-muted group-hover:hidden" />
      )}

      {!menuOpen && ageLabel && (
        <span className="shrink-0 text-[13px] tabular-nums text-muted md:group-hover:hidden">
          {ageLabel}
        </span>
      )}

      <div
        className={`flex shrink-0 items-center gap-0.5 ${
          menuOpen ? 'flex' : 'flex md:hidden md:group-hover:flex'
        }`}
      >
        <button
          type="button"
          aria-label={`归档 ${chat.title}`}
          title="归档会话"
          onClick={(e) => {
            e.stopPropagation()
            handleQuickArchive()
          }}
          className="hidden size-6 items-center justify-center rounded text-muted hover:bg-base hover:text-primary md:flex"
        >
          <ArchiveIcon className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-label={`操作 ${chat.title}`}
          onClick={(e) => {
            e.stopPropagation()
            setMenuAnchor(null)
            setMenuOpen((v) => !v)
          }}
          className="flex size-[36px] items-center justify-center rounded-md text-muted hover:bg-base hover:text-primary md:size-6 md:rounded"
        >
          <DotsHorizontalIcon className="h-4 w-4 md:h-3.5 md:w-3.5" />
        </button>
      </div>

      {menuOpen && (
        <>
          <div
            className="fixed inset-0 z-30"
            onClick={(e) => {
              e.stopPropagation()
              setMenuOpen(false)
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              setMenuOpen(false)
            }}
          />
          <div
            className={`${placement.className} z-40 w-40 rounded-lg border border-border bg-elevated py-1 text-[13px] shadow-lg`}
            style={placement.style}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false)
                setDraft(chat.title)
                setRenaming(true)
              }}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-primary hover:bg-hover"
            >
              <Edit02Icon className="h-3.5 w-3.5 text-muted" />
              <span>重命名</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false)
                void updateChat(chat.id, { systemUser, pinned: !chat.pinned })
              }}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-primary hover:bg-hover"
            >
              <Pin01Icon className="h-3.5 w-3.5 text-muted" />
              <span>{chat.pinned ? '取消置顶' : '置顶'}</span>
            </button>
            {onSwitchToTmux && (
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false)
                  onSwitchToTmux(chat.id)
                }}
                data-testid={`sidebar-chat-to-tmux-${chat.id}`}
                className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-primary hover:bg-hover"
              >
                <TerminalIcon className="h-3.5 w-3.5 text-muted" />
                <span>切为 tmux</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false)
                void forkChat(chat.id, systemUser).then((forked) => onForked(forked.id))
              }}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-primary hover:bg-hover"
            >
              <GitBranch01Icon className="h-3.5 w-3.5 text-muted" />
              <span>创建分支</span>
            </button>
            <div className="my-1 border-t border-border-subtle" />
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false)
                void (async () => {
                  if (chat.liveStatus !== 'idle') {
                    await stopTurn(chat.id, systemUser).catch(() => {})
                  }
                  await updateChat(chat.id, { systemUser, archived: true })
                })()
              }}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-danger hover:bg-danger/10"
            >
              <ArchiveIcon className="h-3.5 w-3.5" />
              <span>结束会话</span>
            </button>
          </div>
        </>
      )}
    </div>
  )
}

function TerminalSidebarRow({
  session,
  active,
  hidePath,
  onSelect,
  onOpenInBottom,
  onOpenInTab,
  onRename,
  onDuplicate,
  onHibernate,
  onKill,
  onSwitchToAcp,
  onMoveToSlot,
}: {
  session: Session
  active: boolean
  hidePath?: boolean
  onSelect: () => void
  onOpenInBottom?: (sessionId: string) => void
  onOpenInTab?: (sessionId: string) => void
  onRename: (sessionId: string, newName: string) => void
  onDuplicate: (sessionId: string) => void
  onHibernate: (agentSessionId: string) => void
  onKill: (sessionId: string, source?: SessionKillSource) => void
  onSwitchToAcp?: (sessionId: string) => void
  onMoveToSlot?: (sessionId: string) => void
}) {
  const displayName = getSessionDisplayName(session)
  const isUnread = useSessionStore((state) => state.unreadSessionIds.includes(session.id))
  const [menuOpen, setMenuOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [menuAnchor, setMenuAnchor] = useState<RowMenuAnchor>(null)
  const openMenuAtCursor = (event: ReactMouseEvent) => {
    if (renaming) return
    event.preventDefault()
    setMenuAnchor({ x: event.clientX, y: event.clientY })
    setMenuOpen(true)
  }
  const placement = rowMenuPlacement(menuAnchor)
  const [draft, setDraft] = useState(displayName)

  const canHibernate = Boolean(
    session.source === 'managed' && !session.remote && session.agentSessionId?.trim()
  )

  const handleRenameSubmit = () => {
    const next = draft.trim()
    setRenaming(false)
    if (!next || next === displayName) return
    onRename(session.id, next)
  }

  const sessionColumn = getBoardColumn(session.status, isUnread, session.backgroundOnly)
  const statusDot = statusDotClassForColumn(sessionColumn)

  const statusLabel =
    sessionColumn === 'attention'
      ? '等待审批'
      : sessionColumn === 'running'
        ? session.backgroundOnly
          ? '后台运行中'
          : '运行中'
        : sessionColumn === 'review'
          ? '已完成，待查看'
          : '空闲'

  const ageLabel = formatCompactAge(session.lastActivity)

  return (
    <div
      className={`session-row group relative flex min-h-[42px] items-center gap-2 rounded-lg px-2.5 py-2 text-sm transition-colors md:min-h-0 md:py-2 md:text-[15px] ${
        active
          ? 'bg-surface text-primary'
          : isUnread
            ? 'unread text-primary'
            : 'text-secondary hover:bg-hover hover:text-primary'
      }`}
      draggable={!renaming}
      onContextMenu={openMenuAtCursor}
      onDragStart={(event) => startSessionDrag(event, session.id, displayName)}
      data-testid={`sidebar-tmux-row-${session.id}`}
    >
      <button
        type="button"
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
      >
        <span className="relative flex h-5 w-5 shrink-0 items-center justify-center">
          {session.agentType ? (
            <AgentIcon agentType={session.agentType} command={session.command} className="h-4 w-4 text-muted" />
          ) : (
            <TerminalIcon className="h-4 w-4 text-muted" />
          )}
          <span
            className={`absolute -bottom-0.5 -right-0.5 h-1.5 w-1.5 rounded-full ring-1 ring-base ${statusDot}`}
            title={statusLabel}
            aria-label={statusLabel}
          />
        </span>

        {renaming ? (
          <input
            type="text"
            autoFocus
            value={draft}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={handleRenameSubmit}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') handleRenameSubmit()
              if (e.key === 'Escape') setRenaming(false)
            }}
            className="h-6 min-w-0 flex-1 rounded border border-border bg-base px-1.5 text-[14px] text-primary focus:border-secondary focus:outline-none"
          />
        ) : (
          <div className="min-w-0 flex-1">
            <div
              className={`truncate leading-6 ${
                active ? 'font-medium text-primary' : 'font-normal text-secondary group-hover:text-primary'
              }`}
            >
              {displayName}
            </div>
            {!hidePath && (
              <div className="truncate font-mono text-[12px] leading-4 text-muted">
                {basename(session.projectPath)}
              </div>
            )}
          </div>
        )}
      </button>

      {!menuOpen && (
        <span className="flex shrink-0 items-center gap-1.5 md:group-hover:hidden">
          <span className="font-mono text-[11px] text-muted">tmux</span>
          {ageLabel && <span className="text-[13px] tabular-nums text-muted">{ageLabel}</span>}
        </span>
      )}

      <button
        type="button"
        aria-label={`操作 ${displayName}`}
        onClick={(e) => {
          e.stopPropagation()
          setMenuAnchor(null)
          setMenuOpen((v) => !v)
        }}
        className={`flex size-[36px] shrink-0 items-center justify-center rounded-md text-muted hover:bg-base hover:text-primary md:size-6 md:rounded ${
          menuOpen ? 'flex' : 'flex md:hidden md:group-hover:flex'
        }`}
      >
        <DotsHorizontalIcon className="h-4 w-4 md:h-3.5 md:w-3.5" />
      </button>

      {menuOpen && (
        <>
          <div
            className="fixed inset-0 z-30"
            onClick={(e) => {
              e.stopPropagation()
              setMenuOpen(false)
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              setMenuOpen(false)
            }}
          />
          <div
            className={`${placement.className} z-40 w-44 rounded-lg border border-border bg-elevated py-1 text-[13px] shadow-lg`}
            style={placement.style}
            onClick={(e) => e.stopPropagation()}
          >
            {onOpenInBottom && (
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false)
                  onOpenInBottom(session.id)
                }}
                data-testid={`sidebar-tmux-open-bottom-${session.id}`}
                className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-primary hover:bg-hover"
              >
                <LayoutBottomIcon className="h-3.5 w-3.5 text-muted" />
                <span>在底部终端栏打开</span>
              </button>
            )}
            {onOpenInTab && (
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false)
                  onOpenInTab(session.id)
                }}
                data-testid={`sidebar-tmux-open-tab-${session.id}`}
                className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-primary hover:bg-hover"
              >
                <ArrowUpRightIcon className="h-3.5 w-3.5 text-muted" />
                <span>在独立标签页打开</span>
              </button>
            )}
            {onSwitchToAcp && (
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false)
                  onSwitchToAcp(session.id)
                }}
                data-testid={`sidebar-tmux-to-acp-${session.id}`}
                className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-primary hover:bg-hover"
              >
                <MessageSquare01Icon className="h-3.5 w-3.5 text-muted" />
                <span>切为 ACP</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false)
                setDraft(displayName)
                setRenaming(true)
              }}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-primary hover:bg-hover"
            >
              <Edit02Icon className="h-3.5 w-3.5 text-muted" />
              <span>重命名</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false)
                onDuplicate(session.id)
              }}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-primary hover:bg-hover"
            >
              <Copy01Icon className="h-3.5 w-3.5 text-muted" />
              <span>复制终端</span>
            </button>
            {canHibernate && (
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false)
                  onHibernate(session.agentSessionId!.trim())
                }}
                className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-primary hover:bg-hover"
              >
                <ArchiveIcon className="h-3.5 w-3.5 text-muted" />
                <span>休眠</span>
              </button>
            )}
            {onMoveToSlot && (
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false)
                  onMoveToSlot(session.id)
                }}
                className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-primary hover:bg-hover"
              >
                <SwitchHorizontal01Icon className="h-3.5 w-3.5 text-muted" />
                <span>移至席位</span>
              </button>
            )}
            <div className="my-1 border-t border-border-subtle" />
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false)
                onKill(session.id, 'session_list_context_menu')
              }}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-danger hover:bg-danger/10"
            >
              <Trash01Icon className="h-3.5 w-3.5" />
              <span>结束终端</span>
            </button>
          </div>
        </>
      )}
    </div>
  )
}

export default function AgentSidebar({
  systemUser,
  selectedChatId,
  onSelectChat,
  onNewChat,
  hideNewChat = false,
  onSwitchChatToTmux,
  onSwitchSessionToAcp,
  sessions,
  hibernatingSessions,
  historySessions,
  selectedSessionId,
  selectedHibernatingSessionId,
  onSelectSession,
  onOpenSessionInBottom,
  onOpenSessionInTab,
  onSelectHibernating,
  onRenameSession,
  onResumeSession,
  onHibernateSession,
  onKillSession,
  onDuplicateSession,
  onMoveToSlot,
  loading,
  error,
}: AgentSidebarProps) {
  const chats = useChatStore((state) => state.chats)
  const chatsLoaded = useChatStore((state) => state.chatsLoaded)
  const updateChat = useChatStore((state) => state.updateChat)
  const bottomTerminalOpen = useWorkspaceStore((state) => state.bottomTerminalOpen)
  const activeBottomTerminalId = useWorkspaceStore((state) => state.activeBottomTerminalId)

  const [scope, setScope] = useState<SidebarScope>('all')
  const [groupBy, setGroupBy] = useState<'project' | 'time'>('project')
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({})
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({})
  const [query, setQuery] = useState('')
  const [showHibernating, setShowHibernating] = useState(false)
  const [showHistory, setShowHistory] = useState(false)

  const archivedChats = useMemo(
    () =>
      chats
        .filter((c) => c.archived)
        .sort((a, b) => toMs(b.updatedAt) - toMs(a.updatedAt)),
    [chats]
  )

  const normalizedQuery = query.trim().toLowerCase()

  const mergedEntries = useMemo<MergedSidebarEntry[]>(() => {
    const list: MergedSidebarEntry[] = []
    if (scope !== 'terminal') {
      for (const chat of chats) {
        if (chat.archived) continue
        if (
          normalizedQuery &&
          !`${chat.title} ${chat.cwd} ${chat.agentId}`.toLowerCase().includes(normalizedQuery)
        ) {
          continue
        }
        list.push({
          kind: 'chat',
          id: `chat:${chat.id}`,
          pinned: chat.pinned,
          projectPath: normalizeProjectKey(chat.cwd),
          updatedAt: chat.updatedAt,
          updatedMs: toMs(chat.updatedAt),
          chat,
        })
      }
    }
    if (scope !== 'chat') {
      for (const session of sessions) {
        const text = `${session.name} ${session.agentSessionName ?? ''} ${session.projectPath}`.toLowerCase()
        if (normalizedQuery && !text.includes(normalizedQuery)) continue
        list.push({
          kind: 'tmux',
          id: `tmux:${session.id}`,
          pinned: false,
          projectPath: normalizeProjectKey(session.projectPath),
          updatedAt: session.lastActivity,
          updatedMs: toMs(session.lastActivity),
          session,
        })
      }
    }
    list.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      return b.updatedMs - a.updatedMs
    })
    return list
  }, [chats, sessions, scope, normalizedQuery])

  const pinnedEntries = useMemo(
    () => mergedEntries.filter((entry) => entry.pinned),
    [mergedEntries]
  )

  const groupedEntries = useMemo(() => {
    const loose = mergedEntries.filter((entry) => !entry.pinned)
    if (groupBy === 'project') {
      const buckets = new Map<string, { key: string; label: string; fullPath: string; items: MergedSidebarEntry[] }>()
      for (const entry of loose) {
        const key = entry.projectPath
        let bucket = buckets.get(key)
        if (!bucket) {
          bucket = {
            key,
            label: basename(key) || key,
            fullPath: key,
            items: [],
          }
          buckets.set(key, bucket)
        }
        bucket.items.push(entry)
      }
      return Array.from(buckets.values())
    }
    const groups: Array<{ key: string; label: string; fullPath?: string; items: MergedSidebarEntry[] }> = []
    for (const entry of loose) {
      const label = dayGroupLabel(entry.updatedAt)
      let bucket = groups.find((g) => g.label === label)
      if (!bucket) {
        bucket = { key: label, label, items: [] }
        groups.push(bucket)
      }
      bucket.items.push(entry)
    }
    return groups
  }, [mergedEntries, groupBy])

  const handleRestoreArchivedChat = (chat: AcpChatSummary) => {
    void updateChat(chat.id, { systemUser: systemUser || chat.systemUser, archived: false }).then(() => {
      onSelectChat(chat.id)
    })
  }

  const renderEntry = (entry: MergedSidebarEntry, hidePath = false) => {
    if (entry.kind === 'chat') {
      return (
        <ChatSidebarRow
          key={entry.id}
          chat={entry.chat}
          active={entry.chat.id === selectedChatId}
          systemUser={systemUser}
          hidePath={hidePath}
          onSelect={() => onSelectChat(entry.chat.id)}
          onForked={onSelectChat}
          onSwitchToTmux={onSwitchChatToTmux}
        />
      )
    }
    return (
      <TerminalSidebarRow
        key={entry.id}
        session={entry.session}
        active={
          (!selectedChatId && entry.session.id === selectedSessionId) ||
          (bottomTerminalOpen && activeBottomTerminalId === entry.session.id)
        }
        hidePath={hidePath}
        onSelect={() => onSelectSession(entry.session.id)}
        onOpenInBottom={onOpenSessionInBottom}
        onOpenInTab={onOpenSessionInTab}
        onRename={onRenameSession}
        onDuplicate={onDuplicateSession}
        onHibernate={onHibernateSession}
        onKill={onKillSession}
        onSwitchToAcp={onSwitchSessionToAcp}
        onMoveToSlot={onMoveToSlot}
      />
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="agent-sidebar">
      {/* Top quick action (matches mobile: single New Chat button opening NewChatModal) + quiet search + inline scope strip */}
      <div className="shrink-0 space-y-2 px-3 pt-1.5 pb-2">
        {!hideNewChat && (
          <button
            type="button"
            onClick={onNewChat}
            data-testid="sidebar-new-chat"
            className="flex h-11 w-full items-center justify-start gap-2.5 rounded-lg border border-border bg-surface px-3 text-sm font-normal text-primary transition-colors hover:bg-hover md:h-9 md:text-[15px]"
          >
            <PlusIcon className="h-4 w-4 shrink-0 text-secondary" />
            <span>新建聊天</span>
          </button>
        )}

        <div className="flex items-center gap-1">
          <div className="relative min-w-0 flex-1">
            <SearchSmIcon className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted md:h-3.5 md:w-3.5" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索"
              aria-label="搜索聊天或终端"
              data-testid="sidebar-search"
              className="h-10 w-full rounded-lg border border-transparent bg-transparent pl-9 pr-7 text-sm text-primary placeholder:text-muted transition-colors hover:bg-hover focus:border-border focus:bg-surface focus:outline-none md:h-8 md:pl-8 md:text-[14px]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="清空搜索"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1.5 text-muted hover:text-primary md:p-0.5"
              >
                <XCloseIcon className="h-3.5 w-3.5 md:h-3 md:w-3" />
              </button>
            )}
          </div>
          {(
            [
              ['all', '全部', LayoutGrid01Icon],
              ['chat', '聊天', MessageSquare01Icon],
              ['terminal', '终端', TerminalIcon],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setScope(id)}
              data-testid={`sidebar-scope-${id}`}
              title={label}
              aria-label={label}
              aria-pressed={scope === id}
              className={`flex size-[36px] shrink-0 items-center justify-center rounded-md transition-colors md:size-8 ${
                scope === id ? 'bg-surface text-primary' : 'text-secondary hover:bg-hover hover:text-primary'
              }`}
            >
              <Icon className="h-[18px] w-[18px]" />
            </button>
          ))}
          <button
            type="button"
            onClick={() => setGroupBy((g) => (g === 'project' ? 'time' : 'project'))}
            data-testid="sidebar-group-toggle"
            title={groupBy === 'project' ? '按路径分组' : '按时间分组'}
            aria-label={groupBy === 'project' ? '按路径分组' : '按时间分组'}
            className="flex size-[36px] shrink-0 items-center justify-center rounded-md text-secondary transition-colors hover:bg-hover hover:text-primary md:size-8"
          >
            {groupBy === 'project' ? <FolderIcon className="h-[18px] w-[18px]" /> : <ClockIcon className="h-[18px] w-[18px]" />}
          </button>
        </div>
      </div>

      {/* Unified scrollable body */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-2.5 py-1.5" data-testid="sidebar-merged-list">
        {error && (
          <div className="mb-2 rounded-md border border-danger/30 bg-danger/10 px-2.5 py-1.5 text-[13px] text-danger">
            {error}
          </div>
        )}

        {(loading || !chatsLoaded) && mergedEntries.length === 0 ? (
          <div className="space-y-1.5 px-1.5 py-2 animate-pulse">
            <div className="h-9 rounded-lg bg-surface" />
            <div className="h-9 rounded-lg bg-surface" />
            <div className="h-9 rounded-lg bg-surface" />
          </div>
        ) : mergedEntries.length === 0 ? (
          <div className="px-2.5 py-4 text-[14px] text-muted">
            {normalizedQuery ? '无匹配会话' : '点击上方按钮新建聊天或终端'}
          </div>
        ) : (
          <div className="space-y-4" data-testid={scope !== 'terminal' ? 'sidebar-chat-section' : undefined}>
            {pinnedEntries.length > 0 && (
              <div>
                <div className="mb-1 px-2.5 text-[13px] font-medium text-muted">置顶</div>
                <div className="space-y-0.5">{pinnedEntries.map((entry) => renderEntry(entry, false))}</div>
              </div>
            )}

            {groupedEntries.map((group) => {
              const isProjectGroup = groupBy === 'project'
              const isCollapsed = isProjectGroup && Boolean(collapsedProjects[group.key])
              const selectedIndex = group.items.findIndex((entry) =>
                entry.kind === 'chat'
                  ? entry.chat.id === selectedChatId
                  : !selectedChatId && entry.session.id === selectedSessionId
              )
              const showAll =
                Boolean(normalizedQuery) ||
                Boolean(expandedGroups[group.key]) ||
                selectedIndex >= DEFAULT_GROUP_VISIBLE ||
                group.items.length <= DEFAULT_GROUP_VISIBLE
              const visibleItems = showAll ? group.items : group.items.slice(0, DEFAULT_GROUP_VISIBLE)
              const hiddenCount = group.items.length - visibleItems.length

              return (
                <div
                  key={group.key}
                  data-testid={isProjectGroup ? `sidebar-project-group-${group.label}` : undefined}
                >
                  {isProjectGroup ? (
                    <button
                      type="button"
                      title={group.fullPath}
                      onClick={() =>
                        setCollapsedProjects((prev) => ({ ...prev, [group.key]: !prev[group.key] }))
                      }
                      className="mb-1 flex w-full items-center gap-1.5 rounded-md px-2.5 py-1 text-left text-[13px] font-medium text-muted transition-colors hover:bg-hover hover:text-primary"
                    >
                      {isCollapsed ? (
                        <ChevronRightIcon className="h-3 w-3 shrink-0" />
                      ) : (
                        <ChevronDownIcon className="h-3 w-3 shrink-0" />
                      )}
                      <FolderIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
                      <span className="min-w-0 flex-1 truncate">{group.label}</span>
                      <span className="font-mono text-[12px] tabular-nums text-muted">{group.items.length}</span>
                    </button>
                  ) : (
                    <div className="mb-1 px-2.5 text-[13px] font-medium text-muted">
                      {group.label}
                    </div>
                  )}
                  {!isCollapsed && (
                    <div className="space-y-0.5">
                      {visibleItems.map((entry) => renderEntry(entry, isProjectGroup))}
                      {hiddenCount > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedGroups((prev) => ({ ...prev, [group.key]: true }))
                          }
                          data-testid={`sidebar-group-more-${group.key}`}
                          aria-label={`展开其余 ${hiddenCount} 条`}
                          title={`展开其余 ${hiddenCount} 条`}
                          className="flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] tabular-nums text-muted transition-colors hover:bg-hover hover:text-primary"
                        >
                          <ChevronDownDoubleIcon className="h-4 w-4" />
                          <span>{hiddenCount}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {/* Collapsible Hibernating Sessions */}
        {hibernatingSessions.length > 0 && scope !== 'chat' && (
          <div className="mt-4 border-t border-border-subtle pt-2.5">
            <button
              type="button"
              onClick={() => setShowHibernating((v) => !v)}
              className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-[13px] font-medium text-muted transition-colors hover:bg-hover hover:text-primary"
            >
              <span className="flex items-center gap-1.5">
                {showHibernating ? (
                  <ChevronDownIcon className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRightIcon className="h-3.5 w-3.5" />
                )}
                <span>休眠会话</span>
              </span>
              <span className="font-mono text-[12px] tabular-nums">{hibernatingSessions.length}</span>
            </button>
            {showHibernating && (
              <div className="mt-0.5 space-y-0.5">
                {hibernatingSessions.map((session) => {
                  const active = !selectedChatId && selectedHibernatingSessionId === session.sessionId
                  return (
                    <button
                      key={session.sessionId}
                      type="button"
                      onClick={() => onSelectHibernating(session.sessionId)}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[14px] transition-colors ${
                        active ? 'bg-surface font-medium text-primary' : 'text-secondary hover:bg-hover hover:text-primary'
                      }`}
                    >
                      <AgentIcon agentType={session.agentType} className="h-3.5 w-3.5 shrink-0 text-muted" />
                      <span className="min-w-0 flex-1 truncate">
                        {session.displayName || basename(session.projectPath)}
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {/* Collapsible Unified History (archived ACP chats + ended tmux sessions) */}
        {((scope !== 'terminal' && archivedChats.length > 0) ||
          (scope !== 'chat' && historySessions.length > 0)) && (
          <div className="mt-2.5 border-t border-border-subtle pt-2.5" data-testid="sidebar-history-section">
            <button
              type="button"
              onClick={() => setShowHistory((v) => !v)}
              className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-[13px] font-medium text-muted transition-colors hover:bg-hover hover:text-primary"
            >
              <span className="flex items-center gap-1.5">
                {showHistory ? (
                  <ChevronDownIcon className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRightIcon className="h-3.5 w-3.5" />
                )}
                <span>历史记录</span>
              </span>
              <span className="font-mono text-[12px] tabular-nums">
                {(scope !== 'terminal' ? archivedChats.length : 0) +
                  (scope !== 'chat' ? historySessions.length : 0)}
              </span>
            </button>
            {showHistory && (
              <div className="mt-0.5 space-y-0.5">
                {scope !== 'terminal' &&
                  archivedChats.slice(0, 20).map((chat) => (
                    <button
                      key={`hist-chat-${chat.id}`}
                      type="button"
                      onClick={() => handleRestoreArchivedChat(chat)}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[14px] text-secondary transition-colors hover:bg-hover hover:text-primary"
                    >
                      <AgentIcon agentType={chat.agentId as AgentType} className="h-3.5 w-3.5 shrink-0 text-muted" />
                      <span className="min-w-0 flex-1 truncate">{chat.title}</span>
                    </button>
                  ))}
                {scope !== 'chat' &&
                  historySessions.slice(0, 20).map((session) => (
                    <button
                      key={session.sessionId}
                      type="button"
                      onClick={() => onResumeSession(session.sessionId)}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[14px] text-secondary transition-colors hover:bg-hover hover:text-primary"
                    >
                      <AgentIcon agentType={session.agentType} className="h-3.5 w-3.5 shrink-0 text-muted" />
                      <span className="min-w-0 flex-1 truncate">
                        {session.displayName || basename(session.projectPath)}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-muted">tmux</span>
                    </button>
                  ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
