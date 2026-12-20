/**
 * BottomTerminalPanel.tsx - VS Code-style integrated bottom terminal drawer.
 * Sits directly beneath the active ACP chat composer / workspace, supports
 * vertical drag resizing, multiple tmux terminal tabs, quick "+" shell
 * creation, popping out to a standalone Dockview tab, maximize, and collapse.
 */
import { useCallback, useEffect, useMemo, useRef, type MouseEvent as ReactMouseEvent, type TouchEvent as ReactTouchEvent } from 'react'
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  PlusIcon,
  TerminalIcon,
  Trash01Icon,
  XCloseIcon,
} from '@untitledui-icons/react/line'
import type { Session, SessionKillSource } from '@shared/types'
import {
  DEFAULT_BOTTOM_TERMINAL_HEIGHT,
  clampBottomTerminalHeight,
  useWorkspaceStore,
} from '../stores/workspaceStore'
import { useSessionStore } from '../stores/sessionStore'
import { getBoardColumn } from '../lib/sessionBoard'
import { getPathLeaf, getSessionDisplayName } from '../utils/sessionLabel'
import StatusGlyph from './StatusGlyph'
import TerminalPane from './TerminalPane'

export interface BottomTerminalPanelProps {
  sessions: Session[]
  systemUser: string
  canMoveToTab?: boolean
  onNewTerminal: () => void
  onMoveToTab?: (sessionId: string) => void
  onKillSession: (sessionId: string, source?: SessionKillSource) => void
}

export default function BottomTerminalPanel({
  sessions,
  systemUser,
  canMoveToTab = true,
  onNewTerminal,
  onMoveToTab,
  onKillSession,
}: BottomTerminalPanelProps) {
  const bottomTerminalOpen = useWorkspaceStore((state) => state.bottomTerminalOpen)
  const bottomTerminalHeight = useWorkspaceStore((state) => state.bottomTerminalHeight)
  const bottomTerminalMaximized = useWorkspaceStore((state) => state.bottomTerminalMaximized)
  const bottomTerminalIds = useWorkspaceStore((state) => state.bottomTerminalIds)
  const activeBottomTerminalId = useWorkspaceStore((state) => state.activeBottomTerminalId)
  const setBottomTerminalOpen = useWorkspaceStore((state) => state.setBottomTerminalOpen)
  const setBottomTerminalHeight = useWorkspaceStore((state) => state.setBottomTerminalHeight)
  const toggleBottomTerminalMaximized = useWorkspaceStore((state) => state.toggleBottomTerminalMaximized)
  const setActiveBottomTerminal = useWorkspaceStore((state) => state.setActiveBottomTerminal)
  const closeBottomTerminal = useWorkspaceStore((state) => state.closeBottomTerminal)
  const unreadIds = useSessionStore((state) => state.unreadSessionIds)

  const dragCleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.()
      dragCleanupRef.current = null
    }
  }, [])

  const dockedSessions = useMemo(() => {
    const byId = new Map(sessions.map((session) => [session.id, session]))
    const resolved: Session[] = []
    for (const id of bottomTerminalIds) {
      const session = byId.get(id)
      if (session) resolved.push(session)
    }
    return resolved
  }, [sessions, bottomTerminalIds])

  const activeSession = useMemo(() => {
    if (dockedSessions.length === 0) return null
    return (
      dockedSessions.find((session) => session.id === activeBottomTerminalId) ??
      dockedSessions[dockedSessions.length - 1] ??
      null
    )
  }, [dockedSessions, activeBottomTerminalId])

  const startResize = useCallback(
    (startY: number) => {
      if (typeof window === 'undefined' || typeof document === 'undefined') return
      dragCleanupRef.current?.()
      const startHeight = bottomTerminalHeight
      const maxAllowed = Math.max(220, Math.floor(window.innerHeight * 0.8))

      const updateHeight = (clientY: number) => {
        const delta = startY - clientY
        const next = Math.min(maxAllowed, clampBottomTerminalHeight(startHeight + delta))
        if (useWorkspaceStore.getState().bottomTerminalMaximized) {
          useWorkspaceStore.getState().toggleBottomTerminalMaximized()
        }
        setBottomTerminalHeight(next)
      }

      const onMouseMove = (event: MouseEvent) => updateHeight(event.clientY)
      const onTouchMove = (event: TouchEvent) => {
        const touch = event.touches[0]
        if (touch) updateHeight(touch.clientY)
      }
      const finish = () => {
        document.removeEventListener('mousemove', onMouseMove)
        document.removeEventListener('mouseup', finish)
        document.removeEventListener('touchmove', onTouchMove)
        document.removeEventListener('touchend', finish)
        document.removeEventListener('touchcancel', finish)
        if (document.body) {
          document.body.style.cursor = ''
          document.body.style.userSelect = ''
        }
        dragCleanupRef.current = null
      }

      if (document.body) {
        document.body.style.cursor = 'row-resize'
        document.body.style.userSelect = 'none'
      }
      document.addEventListener('mousemove', onMouseMove)
      document.addEventListener('mouseup', finish)
      document.addEventListener('touchmove', onTouchMove, { passive: true })
      document.addEventListener('touchend', finish)
      document.addEventListener('touchcancel', finish)
      dragCleanupRef.current = finish
    },
    [bottomTerminalHeight, setBottomTerminalHeight]
  )

  const handleMouseResizeStart = (event: ReactMouseEvent) => {
    event.preventDefault()
    startResize(event.clientY)
  }

  const handleTouchResizeStart = (event: ReactTouchEvent) => {
    const touch = event.touches[0]
    if (!touch) return
    startResize(touch.clientY)
  }

  if (!bottomTerminalOpen) return null

  return (
    <section
      data-testid="bottom-terminal-panel"
      aria-label="底部终端栏"
      className="flex shrink-0 flex-col border-t border-border bg-base"
      style={{
        height: bottomTerminalMaximized ? '70%' : bottomTerminalHeight,
        maxHeight: '85%',
      }}
    >
      {/* Top drag-to-resize handle */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="调整终端栏高度"
        data-testid="bottom-terminal-resize-handle"
        onMouseDown={handleMouseResizeStart}
        onTouchStart={handleTouchResizeStart}
        onDoubleClick={() => {
          if (bottomTerminalMaximized) toggleBottomTerminalMaximized()
          setBottomTerminalHeight(DEFAULT_BOTTOM_TERMINAL_HEIGHT)
        }}
        className="h-1.5 w-full shrink-0 cursor-row-resize bg-transparent transition-colors hover:bg-accent/40 active:bg-accent/60"
      />

      {/* VS Code-style panel header bar */}
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-border bg-surface px-2">
        <div className="flex shrink-0 items-center gap-1.5 pr-1 text-xs font-medium text-secondary">
          <TerminalIcon className="h-3.5 w-3.5 text-muted" />
          <span>终端</span>
        </div>

        {/* Docked terminal tabs */}
        <div
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
          role="tablist"
          aria-label="底部终端标签"
        >
          {dockedSessions.map((session) => {
            const isActive = activeSession?.id === session.id
            const isUnread = unreadIds.includes(session.id)
            const displayName = getSessionDisplayName(session)
            const leaf = getPathLeaf(session.projectPath)
            return (
              <div
                key={session.id}
                role="tab"
                aria-selected={isActive}
                data-testid={`bottom-terminal-tab-${session.id}`}
                onAuxClick={(event) => {
                  if (event.button === 1) closeBottomTerminal(session.id)
                }}
                className={`group flex h-7 max-w-[200px] shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors ${
                  isActive
                    ? 'border-border bg-elevated text-primary'
                    : 'border-transparent bg-transparent text-secondary hover:bg-hover hover:text-primary'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setActiveBottomTerminal(session.id)}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  title={`${displayName}${leaf ? ` (${leaf})` : ''}`}
                >
                  <StatusGlyph column={getBoardColumn(session.status, isUnread, session.backgroundOnly)} />
                  <span className="truncate font-medium">{displayName}</span>
                </button>
                <button
                  type="button"
                  data-testid={`bottom-terminal-tab-close-${session.id}`}
                  aria-label={`从底部终端栏移除 ${displayName}`}
                  title="从底部终端栏移除"
                  onClick={(event) => {
                    event.stopPropagation()
                    closeBottomTerminal(session.id)
                  }}
                  className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted opacity-70 transition-colors hover:bg-hover hover:text-primary hover:opacity-100"
                >
                  <XCloseIcon className="h-3 w-3" />
                </button>
              </div>
            )
          })}
        </div>

        {/* Panel right-side actions */}
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            data-testid="bottom-terminal-new"
            onClick={onNewTerminal}
            aria-label="新建终端"
            title="新建终端"
            className="flex h-7 w-7 items-center justify-center rounded-md text-secondary transition-colors hover:bg-hover hover:text-primary"
          >
            <PlusIcon className="h-3.5 w-3.5" />
          </button>

          {canMoveToTab && activeSession && onMoveToTab && (
            <button
              type="button"
              data-testid="bottom-terminal-move-to-tab"
              onClick={() => onMoveToTab(activeSession.id)}
              aria-label="移到独立标签页"
              title="移到独立标签页"
              className="flex h-7 w-7 items-center justify-center rounded-md text-secondary transition-colors hover:bg-hover hover:text-primary"
            >
              <ArrowUpRightIcon className="h-3.5 w-3.5" />
            </button>
          )}

          {activeSession && (
            <button
              type="button"
              data-testid="bottom-terminal-kill"
              onClick={() => onKillSession(activeSession.id, 'terminal_confirm_modal')}
              aria-label="结束当前终端"
              title="结束当前终端"
              className="flex h-7 w-7 items-center justify-center rounded-md text-secondary transition-colors hover:bg-danger/10 hover:text-danger"
            >
              <Trash01Icon className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            data-testid="bottom-terminal-maximize"
            onClick={toggleBottomTerminalMaximized}
            aria-label={bottomTerminalMaximized ? '还原终端栏高度' : '最大化终端栏'}
            title={bottomTerminalMaximized ? '还原终端栏高度' : '最大化终端栏'}
            className="flex h-7 w-7 items-center justify-center rounded-md text-secondary transition-colors hover:bg-hover hover:text-primary"
          >
            {bottomTerminalMaximized ? (
              <ChevronDownIcon className="h-3.5 w-3.5" />
            ) : (
              <ChevronUpIcon className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            data-testid="bottom-terminal-close"
            onClick={() => setBottomTerminalOpen(false)}
            aria-label="隐藏终端栏"
            title="隐藏终端栏 (Ctrl+`)"
            className="flex h-7 w-7 items-center justify-center rounded-md text-secondary transition-colors hover:bg-hover hover:text-primary"
          >
            <XCloseIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Terminal viewport */}
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
        {activeSession ? (
          <TerminalPane
            key={activeSession.id}
            session={activeSession}
            isSelected={true}
            systemUser={systemUser}
          />
        ) : (
          <div
            data-testid="bottom-terminal-empty"
            className="flex h-full flex-col items-center justify-center gap-2 text-xs text-muted"
          >
            <span>暂无停靠的终端</span>
            <button
              type="button"
              onClick={onNewTerminal}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-elevated px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-hover"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              <span>新建终端</span>
            </button>
          </div>
        )}
      </div>
    </section>
  )
}
