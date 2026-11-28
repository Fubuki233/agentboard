/**
 * workspaceContext.ts - What terminal tabs and panels need from the app shell.
 * Dockview renders them through portals, which keep this React context.
 */
import { createContext, useContext } from 'react'
import type { AgentSession, Session, SessionKillSource } from '@shared/types'

export interface WorkspaceActions {
  selectedSessionId: string | null
  systemUser: string
  /** Session whose project the explorer panel shows (the selected one). */
  explorerSession: Session | null
  hibernatingSessions: AgentSession[]
  onRename: (sessionId: string, name: string) => void
  onHibernate: (agentSessionId: string) => void
  onKill: (sessionId: string, source: SessionKillSource) => void
  onResume: (sessionId: string) => void
  onMoveToHistory: (sessionId: string) => void
  /** Opens the new-session dialog; the created session opens in the active group. */
  onNewSession: () => boolean | void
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

/** A file preview tab; it reads the file through its session. */
export interface FileTabParams {
  sessionId: string
  kind: 'file'
  systemUser: string
  path: string
  line?: number
  column?: number
  /** Replaced by the next file opened in its group until pinned. */
  preview: boolean
}

/** The explorer panel carries no data; it follows the selected session. */
export interface ExplorerTabParams {
  kind: 'explorer'
  preview?: false
}

export type TabParams = TerminalTabParams | FileTabParams | ExplorerTabParams

export const hibernatingPanelId = (sessionId: string) => `hibernating:${sessionId}`
