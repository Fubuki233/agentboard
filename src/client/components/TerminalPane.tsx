/**
 * TerminalPane.tsx - One live, interactive terminal in the multi-terminal grid.
 */
import { useCallback, useEffect, useState } from 'react'
import Copy01Icon from '@untitledui-icons/react/line/esm/Copy01Icon'
import { XCloseIcon } from '@untitledui-icons/react/line'
import type { Session } from '@shared/types'
import { getFontFamily, useSettingsStore } from '../stores/settingsStore'
import { useSessionStore } from '../stores/sessionStore'
import { terminalThemes, useThemeStore } from '../stores/themeStore'
import { useTerminal } from '../hooks/useTerminal'
import { usePaneConnection } from '../hooks/usePaneConnection'
import { canQuickReply, getBoardColumn } from '../lib/sessionBoard'
import { useAppTranslation } from '../i18n/useAppTranslation'
import PathDropHint from './PathDropHint'
import TerminalScrollbar from './TerminalScrollbar'
import { useTerminalPathDrop } from '../hooks/useTerminalPathDrop'
import { useFileViewer } from '../hooks/useFileViewer'
import { useSpeechEnabled } from '../hooks/useVoiceInput'
import VoiceFloatingButton from './VoiceFloatingButton'

interface TerminalPaneProps {
  session: Session
  isSelected: boolean
  systemUser: string
}

export default function TerminalPane({ session, isSelected, systemUser }: TerminalPaneProps) {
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

  const [showScrollButton, setShowScrollButton] = useState(false)
  const {
    containerRef,
    terminalRef,
    setTmuxCopyMode,
    isSwitching,
    isInputReady,
    scrollback,
    pendingClipboardOffer,
    copyPendingClipboardOffer,
    dismissPendingClipboardOffer,
  } = useTerminal({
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
    onScrollChange: (isAtBottom) => setShowScrollButton(!isAtBottom),
    onFilePathOpen: fileViewer.openPreview,
    filePathHint: t('files.pathDetected'),
    // Only the selected pane may take focus; background panes keep streaming.
    focusOnAttach: isSelected,
  })

  const { sendMessage: sendPaneMessage } = connection
  const scrollToBottom = useCallback(() => {
    sendPaneMessage({ type: 'tmux-cancel-copy-mode', sessionId: session.id })
    setTmuxCopyMode(false)
    terminalRef.current?.scrollToBottom()
  }, [sendPaneMessage, session.id, setTmuxCopyMode, terminalRef])

  useEffect(() => {
    if (isSelected) terminalRef.current?.focus()
  }, [isSelected, terminalRef])

  const resolvedSystemUser = session.systemUser || systemUser
  const canType = session.remote !== true || remoteAllowAttach
  const speechEnabled = useSpeechEnabled()
  // Dictation types into the agent's input as it is recognised; the user still presses Enter.
  const typeDictation = useCallback(
    (data: string) => sendPaneMessage({ type: 'terminal-input', sessionId: session.id, data }),
    [sendPaneMessage, session.id]
  )
  const { isPathOver, dropKind, pathDropProps } = useTerminalPathDrop(
    canType
      ? (data) => {
          setTmuxCopyMode(false)
          terminalRef.current?.scrollToBottom()
          connection.sendMessage({ type: 'terminal-paste', sessionId: session.id, data, exitCopyMode: true })
        }
      : null,
    () => terminalRef.current?.focus(),
    canType && session.projectPath.trim() && resolvedSystemUser.trim()
      ? { ctx: { sessionId: session.id, systemUser: resolvedSystemUser }, projectPath: session.projectPath }
      : null
  )

  const column = getBoardColumn(session.status, isUnread, session.backgroundOnly)
  const needsYou = column === 'attention'
  const quickReply = canQuickReply(session)
  const reply = (action: 'allow' | 'deny') =>
    connection.sendMessage({ type: 'session-quick-reply', sessionId: session.id, action })

  return (
    <div
      data-testid="terminal-pane"
      data-session-id={session.id}
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden"
      style={{ backgroundColor: theme.background }}
    >
      <div className="relative min-h-0 flex-1" {...pathDropProps}>
        {isPathOver && <PathDropHint mode={dropKind ?? 'path'} />}
        <div
          ref={containerRef}
          className="agentboard-terminal absolute inset-0"
          style={{ backgroundColor: theme.background, right: canType ? 14 : 0 }}
        />
        {canType && (
          <TerminalScrollbar
            key={`${session.id}:${connection.connectionEpoch}`}
            sessionId={session.id}
            enabled={connection.connectionStatus === 'connected' && isInputReady}
            sendMessage={connection.sendMessage}
            metrics={scrollback}
          />
        )}
        {canType && speechEnabled && (
          <VoiceFloatingButton
            key={session.id}
            terminalRef={terminalRef}
            containerRef={containerRef}
            onInput={typeDictation}
            disabled={connection.connectionStatus !== 'connected' || !isInputReady}
          />
        )}
        {!canType && (
          <div className="absolute inset-0 flex items-center justify-center text-center text-sm text-muted">
            {t('terminal.remoteReadOnly')}
          </div>
        )}
        {isSwitching && (
          <div role="status" className="absolute left-2 top-2 z-30 rounded-lg bg-black/60 px-2.5 py-1.5 text-xs text-white">
            {t('common.loading')}
          </div>
        )}
        {pendingClipboardOffer && (
          <div className="absolute bottom-8 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-lg border border-border bg-elevated px-2 py-1.5 shadow-lg">
            <span className="max-w-[18rem] truncate text-xs text-secondary">{t('terminal.selectionReady')}</span>
            <button type="button" onClick={copyPendingClipboardOffer} className="flex h-8 items-center gap-1.5 rounded bg-accent px-2.5 text-xs font-medium text-accent-foreground">
              <Copy01Icon width={14} height={14} />
              {t('terminal.copy')}
            </button>
            <button type="button" onClick={dismissPendingClipboardOffer} aria-label={t('terminal.dismiss')} className="flex h-8 w-8 items-center justify-center rounded border border-border text-secondary">
              <XCloseIcon width={14} height={14} />
            </button>
          </div>
        )}
        {showScrollButton && !pendingClipboardOffer && (
          <button
            type="button"
            onClick={scrollToBottom}
            className="absolute bottom-6 left-1/2 z-20 -translate-x-1/2 rounded-full bg-accent px-3 py-1.5 text-xs font-medium text-accent-foreground"
          >
            {t('terminal.jumpBottom')}
          </button>
        )}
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
