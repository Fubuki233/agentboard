/**
 * usePhoneTerminals.ts - Which terminal a phone shows full screen, and the tabs in its title
 * bar. A terminal lies over the open chat, or is the screen itself when no chat is open.
 */
import type { AgentSession, Session } from '@shared/types'
import { getBoardColumn } from '../../lib/sessionBoard'
import { useSessionStore } from '../../stores/sessionStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { getPathLeaf, getSessionDisplayName } from '../../utils/sessionLabel'
import type { PhoneTerminalTab } from './PhoneTerminalBar'

interface PhoneTerminalsInput {
  sessions: Session[]
  selectedSession: Session | null
  selectedHibernatingSession: AgentSession | null
  hasChat: boolean
}

export interface PhoneTerminals {
  /** False while the chat is in front. */
  isShown: boolean
  session: Session | null
  hibernatingSession: AgentSession | null
  tabs: PhoneTerminalTab[]
}

export function usePhoneTerminals({ sessions, selectedSession, selectedHibernatingSession, hasChat }: PhoneTerminalsInput): PhoneTerminals {
  const openIds = useWorkspaceStore((state) => state.bottomTerminalIds)
  const activeId = useWorkspaceStore((state) => state.activeBottomTerminalId)
  const isOpen = useWorkspaceStore((state) => state.bottomTerminalOpen)
  const unreadIds = useSessionStore((state) => state.unreadSessionIds)

  const open = openIds.flatMap((id) => sessions.find((session) => session.id === id) ?? [])
  const session = hasChat ? open.find(({ id }) => id === activeId) ?? open.at(-1) ?? null : selectedSession
  const hibernatingSession = hasChat || session ? null : selectedHibernatingSession

  const shown = session && !open.some(({ id }) => id === session.id) ? [...open, session] : open
  const tabs = shown.map((item): PhoneTerminalTab => ({
    id: item.id,
    name: getSessionDisplayName(item),
    column: getBoardColumn(item.status, unreadIds.includes(item.id), item.backgroundOnly),
  }))
  if (hibernatingSession) {
    tabs.push({
      id: hibernatingSession.sessionId,
      name: hibernatingSession.displayName || getPathLeaf(hibernatingSession.projectPath) || hibernatingSession.sessionId.slice(0, 8),
      column: 'idle',
    })
  }
  return { isShown: !hasChat || isOpen, session, hibernatingSession, tabs }
}
