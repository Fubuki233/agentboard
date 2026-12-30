/**
 * sessionMenu.ts - The one definition of what a session's menu offers, for tmux terminals and
 * ACP chats alike. Wherever a menu opens (header, sidebar row, tab), it hands over the actions
 * it can run; labels, icons, order and grouping are decided here and nowhere else.
 */
import type { ParseKeys } from 'i18next'
import type { AcpChatSummary } from '@shared/acp'
import type { Session } from '@shared/types'

const GROUPS = [
  ['closeTab', 'closeOthers', 'closeRight', 'closeAll', 'pinTab', 'splitRight', 'openInTab', 'moveToBottom'],
  ['rename', 'togglePin', 'toAcp', 'toTmux', 'duplicate', 'fork', 'resume', 'exportMarkdown', 'hibernate', 'moveToSlot'],
  ['end'],
] as const

export type SessionMenuId = (typeof GROUPS)[number][number]

/** Actions a menu can run. An absent action is left out of the menu. */
export type SessionMenuActions = Partial<Record<SessionMenuId, (() => void) | undefined>>

/** Translation key of each item. */
const LABELS: Record<SessionMenuId, ParseKeys> = {
  closeTab: 'workspace.closeTab',
  closeOthers: 'workspace.closeOthers',
  closeRight: 'workspace.closeRight',
  closeAll: 'workspace.closeAll',
  pinTab: 'workspace.pinTab',
  splitRight: 'workspace.splitRight',
  openInTab: 'sessionMenu.openInTab',
  moveToBottom: 'sessionMenu.moveToBottom',
  rename: 'session.rename',
  togglePin: 'session.pin',
  toAcp: 'sessionMenu.toAcp',
  toTmux: 'sessionMenu.toTmux',
  duplicate: 'sessionMenu.duplicate',
  fork: 'sessionMenu.fork',
  resume: 'sessionMenu.resume',
  exportMarkdown: 'sessionMenu.exportMarkdown',
  hibernate: 'session.hibernate',
  moveToSlot: 'sessionMenu.moveToSlot',
  end: 'terminal.killConfirmTitle',
}

export interface SessionMenuItem {
  id: SessionMenuId
  labelKey: ParseKeys
  danger: boolean
  run: () => void
}

/** The items to show, in groups; empty groups are dropped. */
export function buildSessionMenu(actions: SessionMenuActions, isPinned = false): SessionMenuItem[][] {
  return GROUPS.map((ids) =>
    ids.flatMap((id): SessionMenuItem[] => {
      const run = actions[id]
      if (!run) return []
      const labelKey = id === 'togglePin' && isPinned ? 'session.unpin' : LABELS[id]
      return [{ id, labelKey, danger: id === 'end', run }]
    })
  ).filter((group) => group.length > 0)
}

type ById = ((id: string) => void) | undefined
const bind = (run: ById, id: string) => (run ? () => run(id) : undefined)

/** Handlers are required, `undefined` included, so that no menu can silently miss one. */
export interface TerminalMenuHandlers {
  /** False for remote sessions the server only lets us watch. */
  canControl: boolean
  onRename: () => void
  onEnd: () => void
  onSwitchToAcp: ById
  onDuplicate: ById
  onHibernate: ById
  onMoveToSlot: ById
}

export function terminalMenuActions(session: Session, handlers: TerminalMenuHandlers): SessionMenuActions {
  if (!handlers.canControl) return {}
  const agentSessionId = session.agentSessionId?.trim()
  const canHibernate = agentSessionId && session.source === 'managed' && !session.remote
  return {
    rename: handlers.onRename,
    toAcp: bind(handlers.onSwitchToAcp, session.id),
    duplicate: bind(handlers.onDuplicate, session.id),
    hibernate: canHibernate ? bind(handlers.onHibernate, agentSessionId) : undefined,
    moveToSlot: bind(handlers.onMoveToSlot, session.id),
    end: handlers.onEnd,
  }
}

export interface ChatMenuHandlers {
  onRename: () => void
  onTogglePin: () => void
  onFork: () => void
  onEnd: () => void
  onSwitchToTmux: ById
}

export function chatMenuActions(chat: AcpChatSummary, handlers: ChatMenuHandlers): SessionMenuActions {
  return {
    rename: handlers.onRename,
    togglePin: handlers.onTogglePin,
    toTmux: bind(handlers.onSwitchToTmux, chat.id),
    fork: handlers.onFork,
    end: handlers.onEnd,
  }
}
