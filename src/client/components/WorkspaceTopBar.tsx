/**
 * WorkspaceTopBar.tsx - Status counts, the jump to the next waiting session and the host monitor.
 */
import type { Session } from '@shared/types'
import {
  BOARD_COLUMNS,
  getChatBoardColumn,
  groupSessionsByColumn,
  type BoardColumn,
} from '../lib/sessionBoard'
import { useChatStore } from '../stores/chatStore'
import { useSessionStore } from '../stores/sessionStore'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { getSessionDisplayName } from '../utils/sessionLabel'
import { useAppTranslation } from '../i18n/useAppTranslation'
import StatusGlyph from './StatusGlyph'
import HostMeters from './monitor/HostMeters'
import { useMonitorPrefsStore } from '../stores/monitorPrefsStore'
import { Globe01Icon, TerminalIcon } from '@untitledui-icons/react/line'
import { usePortForwardStore } from '../stores/portForwardStore'
import { FolderIcon } from './LocalIcons'

interface WorkspaceTopBarProps {
  sessions: Session[]
  selectedSessionId: string | null
  onOpen: (sessionId: string) => void
  onOpenChat?: (chatId: string) => void
  onToggleBottomTerminal?: () => void
}

export default function WorkspaceTopBar({
  sessions,
  selectedSessionId,
  onOpen,
  onOpenChat,
  onToggleBottomTerminal,
}: WorkspaceTopBarProps) {
  const { t } = useAppTranslation()
  const unreadIds = useSessionStore((state) => state.unreadSessionIds)
  const chats = useChatStore((state) => state.chats)
  const liveTurns = useChatStore((state) => state.liveTurns)
  const unreadChatIds = useChatStore((state) => state.unreadChatIds)
  const selectedChatId = useChatStore((state) => state.selectedChatId)
  const view = useWorkspaceStore((state) => state.view)
  const filePanelOpen = useWorkspaceStore((state) => state.filePanelOpen)
  const toggleFilePanel = useWorkspaceStore((state) => state.toggleFilePanel)
  const portsPanelOpen = useWorkspaceStore((state) => state.portsPanelOpen)
  const focusPortsPanel = useWorkspaceStore((state) => state.focusPortsPanel)
  const bottomTerminalOpen = useWorkspaceStore((state) => state.bottomTerminalOpen)
  const bottomTerminalCount = useWorkspaceStore((state) => state.bottomTerminalIds.length)
  const toggleBottomTerminal = useWorkspaceStore((state) => state.toggleBottomTerminal)
  const activePortCount = usePortForwardStore(
    (state) => state.ports.filter((entry) => entry.forwarded || entry.listening).length
  )
  const groups = groupSessionsByColumn(sessions, unreadIds)
  const counts: Record<BoardColumn, number> = {
    attention: groups.attention.length,
    running: groups.running.length,
    review: groups.review.length,
    idle: groups.idle.length,
  }
  const unreadChats = new Set(unreadChatIds)
  let nextAttentionChat: { id: string; title: string } | null = null
  for (const chat of chats) {
    if (chat.archived) continue
    const col = getChatBoardColumn(chat, liveTurns[chat.id], unreadChats.has(chat.id))
    counts[col] += 1
    if (col === 'attention' && !nextAttentionChat && chat.id !== selectedChatId) {
      nextAttentionChat = { id: chat.id, title: chat.title }
    }
  }
  const nextSession = groups.attention.find((session) => session.id !== selectedSessionId)
  const nextTarget = nextSession
    ? { name: getSessionDisplayName(nextSession), open: () => onOpen(nextSession.id) }
    : nextAttentionChat && onOpenChat
      ? { name: nextAttentionChat.title, open: () => onOpenChat(nextAttentionChat.id) }
      : null
  const placement = useMonitorPrefsStore((state) => state.placement)

  return (
    <>
    <div className="hidden h-11 shrink-0 items-center gap-3.5 border-b border-border bg-base px-4 md:flex" data-testid="workspace-topbar">
      {BOARD_COLUMNS.map((column) => (
        <span key={column} className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs tabular-nums ${column === 'attention' ? 'font-medium text-approval' : 'text-secondary'}`}>
          <StatusGlyph column={column} />
          {t(`workspace.column.${column}`)} {counts[column]}
        </span>
      ))}
      <div className="min-w-0 flex-1 truncate text-xs text-muted">
        {view === 'terminal' && nextTarget && (
          <button type="button" className="truncate text-secondary transition-colors hover:text-primary" onClick={nextTarget.open}>
            {t('workspace.nextAttention', { name: nextTarget.name })}
          </button>
        )}
      </div>
      {placement === 'topbar' && <HostMeters sessions={sessions} selectedSessionId={selectedSessionId} />}
      {view === 'terminal' && (
        <button
          type="button"
          onClick={() => (onToggleBottomTerminal ? onToggleBottomTerminal() : toggleBottomTerminal())}
          aria-pressed={bottomTerminalOpen}
          data-testid="toggle-bottom-terminal"
          title="切换底部终端栏 (Ctrl+`)"
          className={`flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
            bottomTerminalOpen
              ? 'border-accent/40 bg-accent/15 text-primary'
              : 'border-border bg-elevated text-secondary hover:bg-hover hover:text-primary'
          }`}
        >
          <TerminalIcon className="h-[13px] w-[13px]" />
          <span>终端</span>
          {bottomTerminalCount > 0 && (
            <span className="font-mono text-[11px] tabular-nums text-muted">{bottomTerminalCount}</span>
          )}
        </button>
      )}
      <button
        type="button"
        onClick={focusPortsPanel}
        aria-pressed={view === 'terminal' && (portsPanelOpen || filePanelOpen)}
        data-testid="toggle-ports-panel"
        className={`flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
          view === 'terminal' && (portsPanelOpen || filePanelOpen)
            ? 'border-accent/40 bg-accent/15 text-primary'
            : 'border-border bg-elevated text-secondary hover:bg-hover hover:text-primary'
        }`}
      >
        <Globe01Icon className="h-[13px] w-[13px]" />
        <span>{t('ports.title')}</span>
        {activePortCount > 0 && (
          <span className="font-mono text-[11px] tabular-nums text-muted">{activePortCount}</span>
        )}
      </button>
      {view === 'terminal' && (
        <button
          type="button"
          onClick={toggleFilePanel}
          aria-pressed={filePanelOpen}
          data-testid="toggle-file-panel"
          className={`flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
            filePanelOpen
              ? 'border-accent/40 bg-accent/15 text-primary'
              : 'border-border bg-elevated text-secondary hover:bg-hover hover:text-primary'
          }`}
        >
          <FolderIcon width={13} height={13} />
          {t('files.title')}
        </button>
      )}
    </div>
    {placement === 'strip' && (
      <div className="hidden shrink-0 items-center border-b border-border bg-surface/40 px-3 py-1 md:flex" data-testid="monitor-strip">
        <HostMeters sessions={sessions} selectedSessionId={selectedSessionId} />
      </div>
    )}
    </>
  )
}
