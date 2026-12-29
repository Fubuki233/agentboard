/**
 * AgentSidebar.tsx - AgentWebUI-inspired session list for the sidebar and the phone drawer, merging ACP
 * Chats and tmux terminal sessions into one pinned + day-grouped list with
 * search, scope filtering, mode switching, and collapsible hibernating/history.
 */
import { useCallback, useMemo, useState, type MouseEvent as ReactMouseEvent } from 'react'
import {
  ArchiveIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  DotsHorizontalIcon,
  ChevronDownDoubleIcon,
  ClockIcon,
  FolderIcon,
  LayoutGrid01Icon,
  MessageSquare01Icon,
  Pin01Icon,
  PlusIcon,
  SearchSmIcon,
  TerminalIcon,
  XCloseIcon,
} from '@untitledui-icons/react/line'
import type { AcpChatSummary } from '@shared/acp'
import type { AgentSession, AgentType, Session, SessionKillSource } from '@shared/types'
import { endChat } from '../../lib/endChat'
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
import { chatMenuActions, terminalMenuActions } from '../../lib/sessionMenu'
import AgentIcon from '../AgentIcon'
import SessionMenu, { type MenuAnchor } from '../SessionMenu'
import { useRemoteControl } from '../workspaceHooks'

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

const DEFAULT_GROUP_VISIBLE = 5

/** The hit area is larger than the visible button on phones. */
const scopeButtonClass = (pressed: boolean) =>
  `group flex size-[44px] shrink-0 items-center max-[374px]:w-[38px] justify-center transition-colors md:size-[28px] ${
    pressed ? 'text-primary' : 'text-secondary hover:text-primary'
  }`
const scopeIconClass = (pressed: boolean) =>
  `flex size-[34px] items-center justify-center rounded-[8px] md:size-full md:rounded-[6px] ${pressed ? 'bg-sidebar-selected' : 'group-hover:bg-hover'}`
/** Rows that only name something: folded groups, ended and hibernating sessions. */
const quietRowClass = 'flex min-h-[44px] w-full items-center rounded-[8px] text-left md:min-h-0'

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
  const forkChat = useChatStore((state) => state.forkChat)
  const liveTurn = useChatStore((state) => state.liveTurns[chat.id])
  const isUnread = useChatStore((state) => state.unreadChatIds.includes(chat.id))

  const [menuOpen, setMenuOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [menuAnchor, setMenuAnchor] = useState<MenuAnchor>(null)
  const openMenuAtCursor = (event: ReactMouseEvent) => {
    if (renaming) return
    event.preventDefault()
    setMenuAnchor({ x: event.clientX, y: event.clientY })
    setMenuOpen(true)
  }
  const closeMenu = useCallback(() => setMenuOpen(false), [])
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

  const handleQuickArchive = () => void endChat(chat, systemUser)

  return (
    <div
      className={`session-row group relative flex min-h-[44px] items-center gap-2 rounded-[8px] px-[10px] text-[15px] transition-colors md:min-h-[32px] md:gap-[8px] md:py-[4px] md:text-[13px] ${
        active
          ? 'bg-sidebar-selected text-primary'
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
        className="flex min-w-0 flex-1 items-center gap-[10px] self-stretch text-left md:gap-[8px] md:self-auto"
      >
        <span className="relative flex size-[18px] shrink-0 items-center justify-center md:size-[16px]">
          <AgentIcon agentType={chat.agentId as AgentType} className="size-[16px] text-muted md:size-[14px]" />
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
            className="h-6 min-w-0 flex-1 rounded border border-border bg-base px-1.5 text-[14px] text-primary focus:border-secondary focus:outline-none md:h-[22px] md:text-[13px]"
          />
        ) : (
          <div className="min-w-0 flex-1">
            <div
              className={`truncate leading-6 md:leading-[20px] ${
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
        <span className="shrink-0 text-[12px] tabular-nums text-muted md:group-hover:hidden">
          {ageLabel}
        </span>
      )}

      <div
        className={`flex shrink-0 items-center gap-0.5 ${
          menuOpen ? 'flex' : 'hidden md:group-hover:flex'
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
          className="flex size-6 items-center justify-center rounded text-muted hover:bg-base hover:text-primary"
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
          className="flex size-6 items-center justify-center rounded text-muted hover:bg-base hover:text-primary"
        >
          <DotsHorizontalIcon className="h-3.5 w-3.5" />
        </button>
      </div>

      {menuOpen && (
        <SessionMenu
          anchor={menuAnchor}
          isPinned={chat.pinned}
          actions={chatMenuActions(chat, {
            onRename: () => {
              setDraft(chat.title)
              setRenaming(true)
            },
            onTogglePin: () => void updateChat(chat.id, { systemUser, pinned: !chat.pinned }),
            onFork: () => void forkChat(chat.id, systemUser).then((forked) => onForked(forked.id)),
            onEnd: handleQuickArchive,
            onSwitchToTmux,
          })}
          onClose={closeMenu}
        />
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
  const [menuAnchor, setMenuAnchor] = useState<MenuAnchor>(null)
  const openMenuAtCursor = (event: ReactMouseEvent) => {
    if (renaming) return
    event.preventDefault()
    setMenuAnchor({ x: event.clientX, y: event.clientY })
    setMenuOpen(true)
  }
  const closeMenu = useCallback(() => setMenuOpen(false), [])
  const [draft, setDraft] = useState(displayName)

  const canControl = useRemoteControl(session)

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
      className={`session-row group relative flex min-h-[44px] items-center gap-2 rounded-[8px] px-[10px] text-[15px] transition-colors md:min-h-[32px] md:gap-[8px] md:py-[4px] md:text-[13px] ${
        active
          ? 'bg-sidebar-selected text-primary'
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
        className="flex min-w-0 flex-1 items-center gap-[10px] self-stretch text-left md:gap-[8px] md:self-auto"
      >
        <span className="relative flex size-[18px] shrink-0 items-center justify-center md:size-[16px]">
          {session.agentType ? (
            <AgentIcon agentType={session.agentType} command={session.command} className="size-[16px] text-muted md:size-[14px]" />
          ) : (
            <TerminalIcon className="size-[16px] text-muted md:size-[14px]" />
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
            className="h-6 min-w-0 flex-1 rounded border border-border bg-base px-1.5 text-[14px] text-primary focus:border-secondary focus:outline-none md:h-[22px] md:text-[13px]"
          />
        ) : (
          <div className="min-w-0 flex-1">
            <div
              className={`truncate leading-6 md:leading-[20px] ${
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
        <span className="flex shrink-0 items-center gap-1.5 md:gap-[8px] md:group-hover:hidden">
          <span className="font-mono text-[11px] text-muted">tmux</span>
          {ageLabel && <span className="text-[12px] tabular-nums text-muted">{ageLabel}</span>}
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
        className={`size-6 shrink-0 items-center justify-center rounded text-muted hover:bg-base hover:text-primary ${
          menuOpen ? 'flex' : 'hidden md:group-hover:flex'
        }`}
      >
        <DotsHorizontalIcon className="h-3.5 w-3.5" />
      </button>

      {menuOpen && (
        <SessionMenu
          anchor={menuAnchor}
          actions={{
            openInTab: onOpenInTab && (() => onOpenInTab(session.id)),
            moveToBottom: onOpenInBottom && (() => onOpenInBottom(session.id)),
            ...terminalMenuActions(session, {
              canControl,
              onRename: () => {
                setDraft(displayName)
                setRenaming(true)
              },
              onEnd: () => onKill(session.id, 'session_list_context_menu'),
              onSwitchToAcp,
              onDuplicate,
              onHibernate,
              onMoveToSlot,
            }),
          }}
          onClose={closeMenu}
        />
      )}
    </div>
  )
}

export default function AgentSidebar({
  systemUser,
  selectedChatId,
  onSelectChat,
  onNewChat,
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
      {/* New chat (phones have it below the list), quiet search and scope strip */}
      <div className="shrink-0 pl-[16px] pr-[6px] md:space-y-[8px] md:px-[12px] md:pb-[6px] md:pt-[10px]">
        <button
          type="button"
          onClick={onNewChat}
          data-testid="sidebar-new-chat"
          className="hidden h-[34px] w-full items-center justify-start gap-[10px] rounded-[8px] border border-border bg-surface px-[12px] text-[13px] font-normal text-primary transition-colors hover:bg-hover md:flex"
        >
          <PlusIcon className="size-[16px] shrink-0 text-secondary" />
          <span>新建聊天</span>
        </button>

        <div className="flex items-center md:gap-[2px]">
          <div className="relative min-w-0 flex-1">
            <SearchSmIcon className="pointer-events-none absolute left-0 top-1/2 h-[17px] w-[17px] -translate-y-1/2 text-muted md:left-[8px] md:h-[14px] md:w-[14px]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索"
              aria-label="搜索聊天或终端"
              data-testid="sidebar-search"
              className={`h-[44px] w-full rounded-lg border border-transparent bg-transparent pl-[25px] text-[15px] text-primary placeholder:text-muted transition-colors focus:outline-none md:h-[30px] md:pl-[30px] md:text-[13px] md:hover:bg-hover md:focus:border-border md:focus:bg-surface ${query ? 'pr-7' : ''}`}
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
              className={scopeButtonClass(scope === id)}
            >
              <span className={scopeIconClass(scope === id)}>
                <Icon className="size-[18px] md:size-[16px]" />
              </span>
            </button>
          ))}
          <button
            type="button"
            onClick={() => setGroupBy((g) => (g === 'project' ? 'time' : 'project'))}
            data-testid="sidebar-group-toggle"
            title={groupBy === 'project' ? '按路径分组' : '按时间分组'}
            aria-label={groupBy === 'project' ? '按路径分组' : '按时间分组'}
            className={scopeButtonClass(false)}
          >
            <span className={scopeIconClass(false)}>
              {groupBy === 'project' ? <FolderIcon className="size-[18px] md:size-[16px]" /> : <ClockIcon className="size-[18px] md:size-[16px]" />}
            </span>
          </button>
        </div>
      </div>

      {/* Unified scrollable body */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-[8px] md:px-[10px] md:pb-[10px] md:pt-[6px]" data-testid="sidebar-merged-list">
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
            {normalizedQuery ? '无匹配会话' : '暂无会话'}
          </div>
        ) : (
          <div className="md:space-y-[14px]" data-testid={scope !== 'terminal' ? 'sidebar-chat-section' : undefined}>
            {pinnedEntries.length > 0 && (
              <div>
                <div className="px-[10px] text-[13px] font-medium leading-[44px] text-muted md:mb-[2px] md:text-[12px] md:leading-[28px]">置顶</div>
                <div className="md:space-y-[2px]">{pinnedEntries.map((entry) => renderEntry(entry, false))}</div>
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
                      className={`${quietRowClass} gap-[8px] pl-[8px] pr-[10px] text-[13px] font-medium text-muted transition-colors hover:bg-hover hover:text-primary md:mb-[2px] md:h-[28px] md:gap-[6px] md:text-[12px]`}
                    >
                      {isCollapsed ? (
                        <ChevronRightIcon className="size-[14px] shrink-0 md:size-[12px]" />
                      ) : (
                        <ChevronDownIcon className="size-[14px] shrink-0 md:size-[12px]" />
                      )}
                      <FolderIcon className="size-[16px] shrink-0 text-muted md:size-[14px]" />
                      <span className="min-w-0 flex-1 truncate">{group.label}</span>
                      <span className="font-mono text-[12px] tabular-nums text-muted">{group.items.length}</span>
                    </button>
                  ) : (
                    <div className="px-[10px] text-[13px] font-medium leading-[44px] text-muted md:mb-[2px] md:text-[12px] md:leading-[28px]">
                      {group.label}
                    </div>
                  )}
                  {!isCollapsed && (
                    <div className="md:space-y-[2px]">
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
                          className={`${quietRowClass} gap-[10px] pl-[12px] pr-[10px] text-[13px] tabular-nums text-muted transition-colors hover:bg-hover hover:text-primary md:h-[28px] md:gap-[6px] md:pl-[10px] md:text-[12px]`}
                        >
                          <ChevronDownDoubleIcon className="size-[15px]" />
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
          <div className="border-t border-border md:mt-[14px] md:pt-[8px]">
            <button
              type="button"
              onClick={() => setShowHibernating((v) => !v)}
              className={`${quietRowClass} justify-between pl-[8px] pr-[10px] text-[13px] font-medium text-muted transition-colors hover:bg-hover hover:text-primary md:h-[28px] md:text-[12px]`}
            >
              <span className="flex items-center gap-[6px]">
                {showHibernating ? (
                  <ChevronDownIcon className="size-[13px]" />
                ) : (
                  <ChevronRightIcon className="size-[13px]" />
                )}
                <span>休眠会话</span>
              </span>
              <span className="font-mono text-[12px] tabular-nums">{hibernatingSessions.length}</span>
            </button>
            {showHibernating && (
              <div className="md:mt-[2px] md:space-y-[2px]">
                {hibernatingSessions.map((session) => {
                  const active = !selectedChatId && selectedHibernatingSessionId === session.sessionId
                  return (
                    <button
                      key={session.sessionId}
                      type="button"
                      onClick={() => onSelectHibernating(session.sessionId)}
                      className={`${quietRowClass} gap-[8px] px-[10px] text-[14px] transition-colors md:h-[32px] md:text-[13px] ${
                        active ? 'bg-sidebar-selected font-medium text-primary' : 'text-secondary hover:bg-hover hover:text-primary'
                      }`}
                    >
                      <AgentIcon agentType={session.agentType} className="size-[14px] shrink-0 text-muted" />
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
          <div className="border-t border-border md:mt-[14px] md:pt-[8px]" data-testid="sidebar-history-section">
            <button
              type="button"
              onClick={() => setShowHistory((v) => !v)}
              className={`${quietRowClass} justify-between pl-[8px] pr-[10px] text-[13px] font-medium text-muted transition-colors hover:bg-hover hover:text-primary md:h-[28px] md:text-[12px]`}
            >
              <span className="flex items-center gap-[6px]">
                {showHistory ? (
                  <ChevronDownIcon className="size-[13px]" />
                ) : (
                  <ChevronRightIcon className="size-[13px]" />
                )}
                <span>历史记录</span>
              </span>
              <span className="font-mono text-[12px] tabular-nums">
                {(scope !== 'terminal' ? archivedChats.length : 0) +
                  (scope !== 'chat' ? historySessions.length : 0)}
              </span>
            </button>
            {showHistory && (
              <div className="md:mt-[2px] md:space-y-[2px]">
                {scope !== 'terminal' &&
                  archivedChats.slice(0, 20).map((chat) => (
                    <button
                      key={`hist-chat-${chat.id}`}
                      type="button"
                      onClick={() => handleRestoreArchivedChat(chat)}
                      className={`${quietRowClass} gap-[8px] px-[10px] text-[14px] text-secondary transition-colors hover:bg-hover hover:text-primary md:h-[32px] md:text-[13px]`}
                    >
                      <AgentIcon agentType={chat.agentId as AgentType} className="size-[14px] shrink-0 text-muted" />
                      <span className="min-w-0 flex-1 truncate">{chat.title}</span>
                    </button>
                  ))}
                {scope !== 'chat' &&
                  historySessions.slice(0, 20).map((session) => (
                    <button
                      key={session.sessionId}
                      type="button"
                      onClick={() => onResumeSession(session.sessionId)}
                      className={`${quietRowClass} gap-[8px] px-[10px] text-[14px] text-secondary transition-colors hover:bg-hover hover:text-primary md:h-[32px] md:text-[13px]`}
                    >
                      <AgentIcon agentType={session.agentType} className="size-[14px] shrink-0 text-muted" />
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
