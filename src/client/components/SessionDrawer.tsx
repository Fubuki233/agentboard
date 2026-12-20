/**
 * SessionDrawer - Mobile slide-out drawer inspired by Gemini mobile sidebar:
 * clean brand header with search & close, airy navigation rows, a single merged
 * ACP + tmux full-pill session list, collapsible hibernating/history groups,
 * and floating bottom Settings & New Chat controls over a smooth fade scrim.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { useReducedMotion } from 'motion/react'
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  Globe01Icon,
  SearchSmIcon,
  Settings01Icon,
  SwitchHorizontal01Icon,
  TerminalIcon,
  XCloseIcon,
} from '@untitledui-icons/react/line'
import type { AcpChatSummary } from '@shared/acp'
import type { AgentSession, AgentType, Session } from '@shared/types'
import { ResourceLine } from './ResourceMeters'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { useChatStore } from '../stores/chatStore'
import { useSessionStore } from '../stores/sessionStore'
import {
  getBoardColumn,
  getChatStatusMeta,
  statusDotClassForColumn,
} from '../lib/sessionBoard'
import { usePortForwardStore } from '../stores/portForwardStore'
import { getSessionDisplayName } from '../utils/sessionLabel'
import AgentIcon from './AgentIcon'

type DrawerScope = 'all' | 'chat' | 'terminal'

type MergedDrawerItem =
  | { kind: 'chat'; id: string; title: string; projectPath: string; updatedAt: number; pinned: boolean; chat: AcpChatSummary }
  | { kind: 'tmux'; id: string; title: string; projectPath: string; updatedAt: number; pinned: boolean; session: Session }

function normalizePath(filePath: string): string {
  const trimmed = filePath.trim().replace(/\/+$/, '')
  return trimmed || '/'
}

function pathLeaf(filePath: string): string {
  const norm = normalizePath(filePath)
  const idx = norm.lastIndexOf('/')
  return idx >= 0 ? norm.slice(idx + 1) || norm : norm
}

interface SessionDrawerProps {
  isOpen: boolean
  onClose: () => void
  sessions: Session[]
  activeAgentSessions?: AgentSession[]
  hibernatingSessions?: AgentSession[]
  historySessions?: AgentSession[]
  selectedSessionId: string | null
  selectedHibernatingSessionId?: string | null
  onSelect: (sessionId: string) => void
  onSelectHibernating?: (sessionId: string) => void
  onSelectChat?: (chatId: string) => void
  onNewChat?: () => void
  onRename: (sessionId: string, newName: string) => void
  onResume?: (sessionId: string) => void
  onHibernate?: (sessionId: string) => void
  onMoveToHistory?: (sessionId: string) => void
  onNewSession: () => boolean | void
  onOpenSettings?: () => void
  onOpenPorts?: () => void
  slotName?: string
  onSwitchSlot?: () => void
  onMoveToSlot?: (sessionId: string) => void
  loading: boolean
  error: string | null
}

const SCOPE_LABELS: Record<DrawerScope, string> = {
  all: '全部',
  chat: '聊天',
  terminal: '终端',
}

function toTimestamp(iso: string | undefined): number {
  if (!iso) return 0
  const parsed = Date.parse(iso)
  return Number.isNaN(parsed) ? 0 : parsed
}

export default function SessionDrawer({
  isOpen,
  onClose,
  sessions,
  hibernatingSessions = [],
  historySessions = [],
  selectedSessionId,
  selectedHibernatingSessionId = null,
  onSelect,
  onSelectHibernating,
  onSelectChat,
  onNewChat,
  onResume,
  onNewSession: _onNewSession,
  onOpenSettings,
  onOpenPorts,
  slotName,
  onSwitchSlot,
  loading,
  error,
}: SessionDrawerProps) {
  const { t } = useAppTranslation()
  const chats = useChatStore((state) => state.chats)
  const selectedChatId = useChatStore((state) => state.selectedChatId)
  const setSelectedChatId = useChatStore((state) => state.setSelectedChatId)
  const updateChat = useChatStore((state) => state.updateChat)
  const liveTurns = useChatStore((state) => state.liveTurns)
  const unreadChatIds = useChatStore((state) => state.unreadChatIds)
  const unreadSessionIds = useSessionStore((state) => state.unreadSessionIds)
  const archivedChats = useMemo(
    () =>
      chats
        .filter((c) => c.archived)
        .sort((a, b) => toTimestamp(b.updatedAt) - toTimestamp(a.updatedAt)),
    [chats]
  )
  const activePortCount = usePortForwardStore(
    (state) => state.ports.filter((entry) => entry.forwarded || entry.listening).length
  )
  const prefersReducedMotion = useReducedMotion()
  const drawerRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<DrawerScope>('all')
  const [groupBy, setGroupBy] = useState<'project' | 'time'>('project')
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({})
  const [showHibernating, setShowHibernating] = useState(false)
  const [showHistory, setShowHistory] = useState(false)

  // Handle Escape key to close
  useEffect(() => {
    if (!isOpen) return

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }

    document.addEventListener('keydown', handleEscape)
    return () => document.removeEventListener('keydown', handleEscape)
  }, [isOpen, onClose])

  // Focus management - focus drawer when open, return focus when closed
  useEffect(() => {
    if (isOpen) {
      previousFocusRef.current = document.activeElement as HTMLElement
      drawerRef.current?.focus()
    } else if (previousFocusRef.current) {
      previousFocusRef.current.focus()
      previousFocusRef.current = null
    }
  }, [isOpen])

  // Swipe left to close drawer
  useEffect(() => {
    if (!isOpen) return

    const drawer = drawerRef.current
    if (!drawer) return

    const SWIPE_DISTANCE = 50
    const SWIPE_RATIO = 1.5

    let touchStartX = 0
    let touchStartY = 0

    const handleTouchStart = (e: TouchEvent) => {
      const touch = e.touches[0]
      touchStartX = touch.clientX
      touchStartY = touch.clientY
    }

    const handleTouchEnd = (e: TouchEvent) => {
      const touch = e.changedTouches[0]
      const deltaX = touchStartX - touch.clientX
      const deltaY = Math.abs(touch.clientY - touchStartY)

      if (deltaX >= SWIPE_DISTANCE && deltaX > deltaY * SWIPE_RATIO) {
        if ('vibrate' in navigator) navigator.vibrate(10)
        onClose()
      }
    }

    drawer.addEventListener('touchstart', handleTouchStart, { passive: true })
    drawer.addEventListener('touchend', handleTouchEnd, { passive: true })

    return () => {
      drawer.removeEventListener('touchstart', handleTouchStart)
      drawer.removeEventListener('touchend', handleTouchEnd)
    }
  }, [isOpen, onClose])

  const normalizedQuery = query.trim().toLowerCase()

  const mergedItems = useMemo<MergedDrawerItem[]>(() => {
    const items: MergedDrawerItem[] = []
    if (scope !== 'terminal') {
      for (const chat of chats) {
        if (chat.archived) continue
        if (
          normalizedQuery &&
          !`${chat.title} ${chat.cwd} ${chat.agentId}`.toLowerCase().includes(normalizedQuery)
        ) {
          continue
        }
        items.push({
          kind: 'chat',
          id: `chat:${chat.id}`,
          title: chat.title,
          projectPath: normalizePath(chat.cwd),
          updatedAt: toTimestamp(chat.updatedAt),
          pinned: chat.pinned,
          chat,
        })
      }
    }
    if (scope !== 'chat') {
      for (const session of sessions) {
        const title = getSessionDisplayName(session)
        if (
          normalizedQuery &&
          !`${title} ${session.name} ${session.projectPath}`.toLowerCase().includes(normalizedQuery)
        ) {
          continue
        }
        items.push({
          kind: 'tmux',
          id: `tmux:${session.id}`,
          title,
          projectPath: normalizePath(session.projectPath),
          updatedAt: toTimestamp(session.lastActivity),
          pinned: false,
          session,
        })
      }
    }
    items.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      return b.updatedAt - a.updatedAt
    })
    return items
  }, [chats, sessions, scope, normalizedQuery])

  const projectGroups = useMemo(() => {
    const buckets = new Map<string, { key: string; label: string; fullPath: string; items: MergedDrawerItem[] }>()
    for (const item of mergedItems) {
      let bucket = buckets.get(item.projectPath)
      if (!bucket) {
        bucket = {
          key: item.projectPath,
          label: pathLeaf(item.projectPath),
          fullPath: item.projectPath,
          items: [],
        }
        buckets.set(item.projectPath, bucket)
      }
      bucket.items.push(item)
    }
    return Array.from(buckets.values())
  }, [mergedItems])

  const handleSelectSession = (sessionId: string) => {
    setSelectedChatId(null)
    onSelect(sessionId)
    onClose()
  }

  const handleSelectHibernating = (sessionId: string) => {
    setSelectedChatId(null)
    onSelectHibernating?.(sessionId)
    onClose()
  }

  const handlePickChat = (chatId: string) => {
    if (onSelectChat) {
      onSelectChat(chatId)
    } else {
      setSelectedChatId(chatId)
    }
    onClose()
  }

  const handleStartNewChat = () => {
    if (onNewChat) {
      onNewChat()
      onClose()
      return
    }
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new Event('agentboard:open-new-chat'))
    }
    onClose()
  }

  const cycleScope = () => {
    setScope((cur) => (cur === 'all' ? 'chat' : cur === 'chat' ? 'terminal' : 'all'))
  }

  const transitionStyle = prefersReducedMotion
    ? { transition: 'none' }
    : undefined

  return (
    <>
      {/* Backdrop */}
      <div
        className={`session-drawer-backdrop ${isOpen ? 'open' : ''}`}
        style={transitionStyle}
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Drawer panel */}
      <div
        ref={drawerRef}
        className={`session-drawer ${isOpen ? 'open' : ''} !bg-base`}
        style={transitionStyle}
        role="dialog"
        aria-modal="true"
        aria-label={t('accessibility.sessionList')}
        tabIndex={-1}
      >
        {/* Top brand bar (Gemini mobile style: Brand + Search + Close) */}
        <div className="flex shrink-0 items-center justify-between px-4 pt-3 pb-2">
          <span className="text-[20px] font-medium tracking-tight text-primary">
            Agentboard
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setSearchOpen((v) => {
                  if (v) setQuery('')
                  return !v
                })
              }}
              aria-label="搜索会话"
              className={`flex size-[44px] items-center justify-center rounded-full transition-colors ${
                searchOpen ? 'bg-surface text-primary' : 'text-secondary hover:bg-hover hover:text-primary'
              }`}
            >
              <SearchSmIcon className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('common.close')}
              className="flex size-[44px] items-center justify-center rounded-full text-secondary transition-colors hover:bg-hover hover:text-primary"
            >
              <XCloseIcon className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Optional inline pill search */}
        {searchOpen && (
          <div className="shrink-0 px-4 pb-2">
            <div className="relative">
              <SearchSmIcon className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
              <input
                type="text"
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索聊天或终端..."
                aria-label="搜索聊天或终端"
                className="h-11 w-full rounded-full border border-border bg-surface pl-10 pr-9 text-sm text-primary placeholder:text-muted focus:border-accent/60 focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="清空搜索"
                  className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-muted hover:text-primary"
                >
                  <XCloseIcon className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Single vertical scroll container with extra bottom clearance for floating FABs */}
        <div className="mobile-scroll-y min-h-0 flex-1 overflow-y-auto px-3 pb-28">
          {/* Primary airy navigation list */}
          {(onOpenPorts || onSwitchSlot) && (
            <nav className="space-y-0.5 py-1" aria-label="快捷导航">
              {onOpenPorts && (
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    onOpenPorts()
                  }}
                  className="flex min-h-[48px] w-full items-center gap-3.5 rounded-full px-3.5 py-2.5 text-left text-[15px] font-medium text-primary transition-colors active:bg-surface"
                >
                  <Globe01Icon className="h-5 w-5 shrink-0 text-secondary" />
                  <span className="min-w-0 flex-1 truncate">{t('ports.title')}</span>
                  {activePortCount > 0 && (
                    <span className="font-mono text-xs tabular-nums text-muted">{activePortCount}</span>
                  )}
                </button>
              )}

              {onSwitchSlot && (
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    onSwitchSlot()
                  }}
                  className="flex min-h-[48px] w-full items-center gap-3.5 rounded-full px-3.5 py-2.5 text-left text-[15px] font-medium text-primary transition-colors active:bg-surface"
                >
                  <SwitchHorizontal01Icon className="h-5 w-5 shrink-0 text-secondary" />
                  <span className="min-w-0 flex-1 truncate">{t('settings.switchSlot')}</span>
                  {slotName && <span className="max-w-[40%] truncate text-xs text-muted">{slotName}</span>}
                </button>
              )}
            </nav>
          )}

          {/* Merged Session List Header ("全部" + group toggle + filter toggle) */}
          <div className="mt-4 mb-1.5 flex items-center justify-between px-3.5">
            <span className="text-sm font-medium text-secondary">{SCOPE_LABELS[scope]}</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setGroupBy((g) => (g === 'project' ? 'time' : 'project'))}
                data-testid="drawer-group-toggle"
                className="flex min-h-[36px] items-center rounded-full px-2.5 text-xs text-secondary transition-colors hover:bg-surface hover:text-primary"
              >
                {groupBy === 'project' ? '按路径' : '按时间'}
              </button>
              <button
                type="button"
                onClick={cycleScope}
                aria-label={`筛选范围：${SCOPE_LABELS[scope]}`}
                title="切换筛选（全部 / 聊天 / 终端）"
                className="flex size-[40px] items-center justify-center rounded-full text-secondary transition-colors hover:bg-surface hover:text-primary"
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="h-[19px] w-[19px]"
                  aria-hidden="true"
                >
                  <path d="M4 5h16l-6.2 7.2v5.3l-3.6 1.8v-7.1L4 5z" />
                </svg>
              </button>
            </div>
          </div>

          {error && (
            <div className="mx-2 mb-2 rounded-xl border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-xs text-danger">
              {error}
            </div>
          )}

          {loading && mergedItems.length === 0 ? (
            <div className="space-y-1.5 px-2 py-1 animate-pulse">
              <div className="h-12 rounded-full bg-surface" />
              <div className="h-12 rounded-full bg-surface" />
              <div className="h-12 rounded-full bg-surface" />
            </div>
          ) : mergedItems.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-muted">
              {normalizedQuery ? '无匹配会话' : '暂无活跃会话，点击右下角「对话」开始'}
            </div>
          ) : groupBy === 'project' ? (
            <div className="space-y-3" data-testid="drawer-merged-list">
              {projectGroups.map((group) => {
                const collapsed = Boolean(collapsedProjects[group.key])
                return (
                  <div key={group.key} data-testid={`drawer-project-group-${group.label}`}>
                    <button
                      type="button"
                      title={group.fullPath}
                      onClick={() =>
                        setCollapsedProjects((prev) => ({ ...prev, [group.key]: !prev[group.key] }))
                      }
                      className="mb-1 flex min-h-[36px] w-full items-center gap-2 rounded-full px-3.5 py-1 text-left text-xs font-medium text-muted transition-colors active:bg-surface"
                    >
                      {collapsed ? (
                        <ChevronRightIcon className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <ChevronDownIcon className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <FolderIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
                      <span className="min-w-0 flex-1 truncate">{group.label}</span>
                      <span className="font-mono text-[11px] tabular-nums">{group.items.length}</span>
                    </button>
                    {!collapsed && (
                      <div className="space-y-1">
                        {group.items.map((item) => {
                          if (item.kind === 'chat') {
                            const { chat } = item
                            const active = selectedChatId === chat.id
                            const liveTurn = liveTurns[chat.id]
                            const { column: chatColumn, label: chatStatusLabel } = getChatStatusMeta(
                              chat,
                              liveTurn,
                              unreadChatIds.includes(chat.id)
                            )
                            const chatDotClass = statusDotClassForColumn(chatColumn)
                            return (
                              <button
                                key={item.id}
                                type="button"
                                onClick={() => handlePickChat(chat.id)}
                                className={`flex min-h-[48px] w-full items-center gap-3 rounded-full px-4 py-2.5 text-left text-[15px] transition-colors ${
                                  active
                                    ? 'bg-surface font-medium text-primary'
                                    : 'text-primary/85 active:bg-surface/70'
                                }`}
                              >
                                <AgentIcon agentType={chat.agentId as AgentType} className="h-4 w-4 shrink-0 text-secondary" />
                                <span className="min-w-0 flex-1 truncate">{item.title}</span>
                                <span
                                  className={`h-2 w-2 shrink-0 rounded-full ${chatDotClass}`}
                                  title={chatStatusLabel}
                                  aria-label={chatStatusLabel}
                                  data-testid={`drawer-chat-status-${chat.id}`}
                                  data-status={chatColumn}
                                />
                              </button>
                            )
                          }

                          const { session } = item
                          const active = !selectedChatId && selectedSessionId === session.id
                          const sessionColumn = getBoardColumn(
                            session.status,
                            unreadSessionIds.includes(session.id),
                            session.backgroundOnly
                          )
                          const dotClass = statusDotClassForColumn(sessionColumn)
                          return (
                            <button
                              key={item.id}
                              type="button"
                              data-testid="session-card"
                              onClick={() => handleSelectSession(session.id)}
                              className={`flex min-h-[48px] w-full items-center gap-3 rounded-full px-4 py-2.5 text-left text-[15px] transition-colors ${
                                active
                                  ? 'bg-surface font-medium text-primary'
                                  : 'text-primary/85 active:bg-surface/70'
                              }`}
                            >
                              {session.agentType ? (
                                <AgentIcon agentType={session.agentType} command={session.command} className="h-4 w-4 shrink-0 text-secondary" />
                              ) : (
                                <TerminalIcon className="h-4 w-4 shrink-0 text-secondary" />
                              )}
                              <span className="min-w-0 flex-1 truncate">{item.title}</span>
                              <span className="shrink-0 font-mono text-[11px] text-muted">tmux</span>
                              <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} />
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="space-y-1" data-testid="drawer-merged-list">
              {mergedItems.map((item) => {
                if (item.kind === 'chat') {
                  const { chat } = item
                  const active = selectedChatId === chat.id
                  const liveTurn = liveTurns[chat.id]
                  const { column: chatColumn, label: chatStatusLabel } = getChatStatusMeta(
                    chat,
                    liveTurn,
                    unreadChatIds.includes(chat.id)
                  )
                  const chatDotClass = statusDotClassForColumn(chatColumn)
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handlePickChat(chat.id)}
                      className={`flex min-h-[48px] w-full items-center gap-3 rounded-full px-4 py-2.5 text-left text-[15px] transition-colors ${
                        active
                          ? 'bg-surface font-medium text-primary'
                          : 'text-primary/85 active:bg-surface/70'
                      }`}
                    >
                      <AgentIcon agentType={chat.agentId as AgentType} className="h-4 w-4 shrink-0 text-secondary" />
                      <span className="min-w-0 flex-1 truncate">{item.title}</span>
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${chatDotClass}`}
                        title={chatStatusLabel}
                        aria-label={chatStatusLabel}
                        data-testid={`drawer-chat-status-${chat.id}`}
                        data-status={chatColumn}
                      />
                    </button>
                  )
                }

                const { session } = item
                const active = !selectedChatId && selectedSessionId === session.id
                const sessionColumn = getBoardColumn(
                  session.status,
                  unreadSessionIds.includes(session.id),
                  session.backgroundOnly
                )
                const dotClass = statusDotClassForColumn(sessionColumn)
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-testid="session-card"
                    onClick={() => handleSelectSession(session.id)}
                    className={`flex min-h-[48px] w-full items-center gap-3 rounded-full px-4 py-2.5 text-left text-[15px] transition-colors ${
                      active
                        ? 'bg-surface font-medium text-primary'
                        : 'text-primary/85 active:bg-surface/70'
                    }`}
                  >
                    {session.agentType ? (
                      <AgentIcon agentType={session.agentType} command={session.command} className="h-4 w-4 shrink-0 text-secondary" />
                    ) : (
                      <TerminalIcon className="h-4 w-4 shrink-0 text-secondary" />
                    )}
                    <span className="min-w-0 flex-1 truncate">{item.title}</span>
                    <span className="shrink-0 font-mono text-[11px] text-muted">tmux</span>
                    <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} />
                  </button>
                )
              })}
            </div>
          )}

          {/* Collapsible hibernating sessions when present */}
          {hibernatingSessions.length > 0 && scope !== 'chat' && (
            <div className="mt-4 border-t border-border-subtle pt-2">
              <button
                type="button"
                onClick={() => setShowHibernating((v) => !v)}
                className="flex min-h-[44px] w-full items-center justify-between rounded-full px-3.5 py-2 text-xs font-medium text-muted active:bg-surface"
              >
                <span className="flex items-center gap-2">
                  {showHibernating ? (
                    <ChevronDownIcon className="h-4 w-4" />
                  ) : (
                    <ChevronRightIcon className="h-4 w-4" />
                  )}
                  <span>{t('session.hibernating')}</span>
                </span>
                <span className="font-mono tabular-nums">{hibernatingSessions.length}</span>
              </button>
              {showHibernating && (
                <div className="space-y-1 pt-1">
                  {hibernatingSessions.map((session) => {
                    const active = !selectedChatId && selectedHibernatingSessionId === session.sessionId
                    return (
                      <button
                        key={session.sessionId}
                        type="button"
                        onClick={() => handleSelectHibernating(session.sessionId)}
                        className={`flex min-h-[44px] w-full items-center gap-3 rounded-full px-4 py-2 text-left text-sm ${
                          active ? 'bg-surface text-primary font-medium' : 'text-secondary active:bg-surface/70'
                        }`}
                      >
                        <AgentIcon agentType={session.agentType} className="h-4 w-4 shrink-0 text-muted" />
                        <span className="min-w-0 flex-1 truncate">
                          {session.displayName || session.projectPath.split('/').pop() || session.sessionId}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {/* Collapsible unified history (archived ACP chats + ended tmux sessions) */}
          {((scope !== 'terminal' && archivedChats.length > 0) ||
            (scope !== 'chat' && historySessions.length > 0)) && (
            <div className="mt-2 border-t border-border-subtle pt-2">
              <button
                type="button"
                onClick={() => setShowHistory((v) => !v)}
                className="flex min-h-[44px] w-full items-center justify-between rounded-full px-3.5 py-2 text-xs font-medium text-muted active:bg-surface"
              >
                <span className="flex items-center gap-2">
                  {showHistory ? (
                    <ChevronDownIcon className="h-4 w-4" />
                  ) : (
                    <ChevronRightIcon className="h-4 w-4" />
                  )}
                  <span>{t('session.history')}</span>
                </span>
                <span className="font-mono tabular-nums">
                  {(scope !== 'terminal' ? archivedChats.length : 0) +
                    (scope !== 'chat' ? historySessions.length : 0)}
                </span>
              </button>
              {showHistory && (
                <div className="space-y-1 pt-1">
                  {scope !== 'terminal' &&
                    archivedChats.slice(0, 20).map((chat) => (
                      <button
                        key={`drawer-hist-chat-${chat.id}`}
                        type="button"
                        onClick={() => {
                          void updateChat(chat.id, { systemUser: chat.systemUser, archived: false }).then(() => {
                            handlePickChat(chat.id)
                          })
                        }}
                        className="flex min-h-[44px] w-full items-center gap-3 rounded-full px-4 py-2 text-left text-sm text-secondary active:bg-surface/70"
                      >
                        <AgentIcon agentType={chat.agentId as AgentType} className="h-4 w-4 shrink-0 text-muted" />
                        <span className="min-w-0 flex-1 truncate">{chat.title}</span>
                      </button>
                    ))}
                  {scope !== 'chat' &&
                    historySessions.slice(0, 20).map((session) => (
                      <button
                        key={session.sessionId}
                        type="button"
                        onClick={() => {
                          onResume?.(session.sessionId)
                          onClose()
                        }}
                        className="flex min-h-[44px] w-full items-center gap-3 rounded-full px-4 py-2 text-left text-sm text-secondary active:bg-surface/70"
                      >
                        <AgentIcon agentType={session.agentType} className="h-4 w-4 shrink-0 text-muted" />
                        <span className="min-w-0 flex-1 truncate">
                          {session.displayName || session.projectPath.split('/').pop() || session.sessionId}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] text-muted">tmux</span>
                      </button>
                    ))}
                </div>
              )}
            </div>
          )}

          <div className="mt-4 px-2">
            <ResourceLine />
          </div>
        </div>

        {/* Floating bottom bar (Gemini style: smooth fade scrim + circular Settings left + pill New Chat CTA right) */}
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-end justify-between px-4 pt-16"
          style={{
            background:
              'linear-gradient(to top, var(--bg-base) 0%, var(--bg-base) 44%, color-mix(in srgb, var(--bg-base) 85%, transparent) 72%, transparent 100%)',
            paddingBottom: 'max(1.1rem, env(safe-area-inset-bottom, 1.1rem))',
          }}
        >
          {onOpenSettings ? (
            <button
              type="button"
              onClick={() => {
                onClose()
                onOpenSettings()
              }}
              aria-label={t('terminal.settings')}
              title={t('terminal.settings')}
              className="pointer-events-auto flex size-[48px] items-center justify-center rounded-full border border-border-subtle bg-surface text-primary shadow-lg transition-transform active:scale-95"
            >
              <Settings01Icon className="h-5 w-5" strokeWidth={1.6} />
            </button>
          ) : (
            <span />
          )}

          <button
            type="button"
            onClick={handleStartNewChat}
            data-testid="drawer-new-chat-fab"
            className="pointer-events-auto inline-flex h-[48px] items-center gap-2 rounded-full bg-accent px-5 text-[15px] font-medium text-accent-foreground shadow-lg shadow-accent/25 transition-transform hover:bg-accent/90 active:scale-95"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="h-[19px] w-[19px] shrink-0"
              aria-hidden="true"
            >
              <path d="M12 5H8a4 4 0 0 0-4 4v7a4 4 0 0 0 4 4h7a4 4 0 0 0 4-4v-4" />
              <path d="M18.5 3.5a2.12 2.12 0 0 1 3 3L12.5 15.5l-4 1 1-4 9-9z" />
            </svg>
            <span>对话</span>
          </button>
        </div>
      </div>
    </>
  )
}
