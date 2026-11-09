/**
 * TerminalPane.tsx - One live, interactive terminal in the multi-terminal grid.
 */
import { useEffect } from 'react'
import { Maximize02Icon, Minimize02Icon, XCloseIcon } from '@untitledui-icons/react/line'
import type { Session } from '@shared/types'
import { getFontFamily, useSettingsStore } from '../stores/settingsStore'
import { useSessionStore } from '../stores/sessionStore'
import { terminalThemes, useThemeStore } from '../stores/themeStore'
import { useTerminal } from '../hooks/useTerminal'
import { usePaneConnection } from '../hooks/usePaneConnection'
import { canQuickReply, getBoardColumn } from '../lib/sessionBoard'
import { startSessionDrag } from '../lib/sessionDrag'
import { getPathLeaf, getSessionDisplayName } from '../utils/sessionLabel'
import { useAppTranslation } from '../i18n/useAppTranslation'
import StatusGlyph from './StatusGlyph'
import PathDropHint from './PathDropHint'
import { useTerminalPathDrop } from '../hooks/useTerminalPathDrop'
import { useFileViewer } from '../hooks/useFileViewer'

interface TerminalPaneProps {
  session: Session
  isSelected: boolean
  onRemove: (sessionId: string) => void
  systemUser: string
  isMaximized: boolean
  onToggleMaximize: (sessionId: string) => void
}

export default function TerminalPane({ session, isSelected, onRemove, systemUser, isMaximized, onToggleMaximize }: TerminalPaneProps) {
  const { t } = useAppTranslation()
  const connection = usePaneConnection()
  const theme = terminalThemes[useThemeStore((state) => state.theme)]
  const useWebGL = useSettingsStore((state) => state.useWebGL)
  const fontSize = useSettingsStore((state) => state.fontSize)
  const lineHeight = useSettingsStore((state) => state.lineHeight)
  const letterSpacing = useSettingsStore((state) => state.letterSpacing)
  const fontOption = useSettingsStore((state) => state.fontOption)
  const customFontFamily = useSettingsStore((state) => state.customFontFamily)
  const remoteAllowAttach = useSessionStore((state) => state.remoteAllowAttach)
  const isUnread = useSessionStore((state) => state.unreadSessionIds.includes(session.id))

  const fileViewer = useFileViewer(session, session.systemUser || systemUser)

  const { containerRef, terminalRef } = useTerminal({
    sessionId: session.id,
    tmuxTarget: session.tmuxWindow,
    agentType: session.agentType,
    allowAttach: session.remote !== true || remoteAllowAttach,
    connectionStatus: connection.connectionStatus,
    connectionEpoch: connection.connectionEpoch,
    sendMessage: connection.sendMessage,
    subscribe: connection.subscribe,
    theme,
    fontSize,
    lineHeight,
    letterSpacing,
    fontFamily: getFontFamily(fontOption, customFontFamily),
    useWebGL,
    onFilePathOpen: fileViewer.openPreview,
    filePathHint: t('files.pathDetected'),
  })

  useEffect(() => {
    if (isSelected) terminalRef.current?.focus()
  }, [isSelected, terminalRef])

  const canType = session.remote !== true || remoteAllowAttach
  const { isPathOver, pathDropProps } = useTerminalPathDrop(
    canType ? (data) => connection.sendMessage({ type: 'terminal-input', sessionId: session.id, data }) : null
  )

  const column = getBoardColumn(session.status, isUnread)
  const needsYou = column === 'attention'
  const meta = [session.agentType, getPathLeaf(session.projectPath)].filter(Boolean).join(' · ')
  const quickReply = canQuickReply(session)
  const reply = (action: 'allow' | 'deny') =>
    connection.sendMessage({ type: 'session-quick-reply', sessionId: session.id, action })

  return (
    <div
      data-testid="terminal-pane"
      data-session-id={session.id}
      className={`flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-[10px] border ${
        isSelected ? 'border-accent' : needsYou ? 'border-approval/70' : 'border-border'
      }`}
      style={{ backgroundColor: theme.background }}
    >
      <header
        draggable
        data-testid="terminal-pane-header"
        onDragStart={(event) => startSessionDrag(event, session.id)}
        onDoubleClick={() => onToggleMaximize(session.id)}
        className={`flex shrink-0 cursor-grab items-center gap-2 px-2.5 py-1.5 active:cursor-grabbing ${
          needsYou ? 'bg-approval/15' : 'bg-elevated'
        }`}
      >
        <svg width="10" height="14" viewBox="0 0 10 14" className="shrink-0 text-muted" fill="currentColor" aria-hidden="true">
          {[2, 7, 12].flatMap((y) => [2, 8].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.2" />))}
        </svg>
        <StatusGlyph column={column} />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-primary">{getSessionDisplayName(session)}</span>
        <span className="hidden shrink-0 truncate text-[11px] text-muted lg:inline">{meta}</span>
        <button
          type="button"
          onClick={() => onToggleMaximize(session.id)}
          onDoubleClick={(event) => event.stopPropagation()}
          aria-label={isMaximized ? t('workspace.restorePane') : t('workspace.maximizePane')}
          title={isMaximized ? t('workspace.restorePane') : t('workspace.maximizePane')}
          data-testid="terminal-pane-maximize"
          className="shrink-0 rounded p-0.5 text-muted hover:bg-hover hover:text-primary"
        >
          {isMaximized ? <Minimize02Icon width={12} height={12} /> : <Maximize02Icon width={12} height={12} />}
        </button>
        <button
          type="button"
          onClick={() => onRemove(session.id)}
          aria-label={t('workspace.removePane')}
          title={t('workspace.removePane')}
          className="shrink-0 rounded p-0.5 text-muted hover:bg-hover hover:text-primary"
        >
          <XCloseIcon width={12} height={12} />
        </button>
      </header>
      <div className="relative min-h-0 flex-1" {...pathDropProps}>
        {isPathOver && <PathDropHint />}
        <div ref={containerRef} className="agentboard-terminal absolute inset-0" style={{ backgroundColor: theme.background }} />
      </div>
      {fileViewer.viewer}
      {needsYou && quickReply && (
        <div className="flex shrink-0 items-center justify-end gap-1.5 bg-approval/10 px-2.5 py-1.5">
          <button type="button" className="rounded-md bg-hover px-3 py-1 text-xs text-primary" onClick={() => reply('deny')}>
            {t('workspace.deny')}
          </button>
          <button type="button" className="rounded-md bg-accent px-3 py-1 text-xs font-medium text-accent-foreground" onClick={() => reply('allow')}>
            {t('workspace.allow')}
          </button>
        </div>
      )}
    </div>
  )
}
