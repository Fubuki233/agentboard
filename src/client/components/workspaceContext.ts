/**
 * workspaceContext.ts - What terminal tabs and panels need from the app shell.
 * Dockview renders them through portals, which keep this React context.
 */
import { createContext, useContext } from 'react'
import type { ChatTurnDiffFile } from '@shared/acp'
import type { AgentSession, SessionKillSource } from '@shared/types'

/** What the new-session page needs from the app shell, wherever it is shown. */
export interface NewSessionPageActions {
  slot?: string
  userName?: string
  /** Opens a chat in place of the page. */
  onOpenChat: (chatId: string) => void
  onCreateTerminal: (cwd: string) => void
  /** Opens the dialog for custom commands and remote hosts. */
  onOpenAdvancedTerminal: (cwd: string) => void
  /** Shows the full session list; absent while the list is already on screen. */
  onShowAllChats?: () => void
}

export interface WorkspaceActions {
  selectedSessionId: string | null
  systemUser: string
  hibernatingSessions: AgentSession[]
  onRename: (sessionId: string, name: string) => void
  onHibernate: (agentSessionId: string) => void
  onDuplicate?: (sessionId: string) => void
  onMoveToSlot?: (sessionId: string) => void
  onKill: (sessionId: string, source: SessionKillSource) => void
  onResume: (sessionId: string) => void
  onMoveToHistory: (sessionId: string) => void
  /** Opens the new-session tab in the active group. */
  onNewSession: () => boolean | void
  /** Opens or focuses an ACP chat tab. */
  onOpenChat?: (chatId: string) => void
  /** Connects the new-session page to the app shell. */
  newSessionPage: NewSessionPageActions
  /** Removes a deleted chat tab from Dockview. */
  onChatDeleted?: (chatId: string) => void
  /** Switches a single ACP chat session into a tmux terminal session. */
  onSwitchChatToTmux?: (chatId: string) => void
  /** Switches a single tmux terminal session into an ACP chat session. */
  onSwitchSessionToAcp?: (sessionId: string) => void
  /** Moves a standalone tmux terminal tab into the VS Code-style bottom terminal panel. */
  onMoveToBottom?: (sessionId: string) => void
}

export const WorkspaceContext = createContext<WorkspaceActions | null>(null)

export function useWorkspaceActions(): WorkspaceActions {
  const value = useContext(WorkspaceContext)
  if (!value) throw new Error('useWorkspaceActions needs a WorkspaceContext')
  return value
}

export interface TerminalTabParams {
  sessionId: string
  kind: 'live' | 'hibernating'
  /** A preview tab is replaced by the next session opened in its group. */
  preview: boolean
}

/** A file preview/editor tab; it reads and saves the file through its session. */
export interface FileTabParams {
  sessionId: string
  kind: 'file'
  systemUser: string
  path: string
  line?: number
  column?: number
  /** Replaced by the next file opened in its group until pinned. */
  preview: boolean
  /** True when the tab has unsaved edits in Monaco. */
  dirty?: boolean
}

/** An embedded frontend preview tab for a forwarded local port. */
export interface PreviewTabParams {
  kind: 'preview'
  port: number
  nextPath?: string
  preview?: false
}

/** An ACP chat tab sharing the Dockview workspace with terminals and file tabs. */
export interface ChatTabParams {
  kind: 'chat'
  chatId: string
  preview: boolean
}

/** The new-session page. */
export interface NewSessionTabParams {
  kind: 'new-session'
  cwd?: string
  preview?: false
}

/** A single-turn Diff Review tab showing uncompacted per-file diffs in Monaco. */
export interface DiffReviewTabParams {
  kind: 'diff-review'
  chatId: string
  systemUser: string
  cwd: string
  messageId?: string
  turnIndex?: number
  title?: string
  initialFile?: string
  diffs?: ChatTurnDiffFile[]
  outputPaths?: string[]
  preview?: false
}

export type TabParams =
  | TerminalTabParams
  | FileTabParams
  | PreviewTabParams
  | ChatTabParams
  | NewSessionTabParams
  | DiffReviewTabParams

export const hibernatingPanelId = (sessionId: string) => `hibernating:${sessionId}`
