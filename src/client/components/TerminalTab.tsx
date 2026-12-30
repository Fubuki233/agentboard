/**
 * TerminalTab.tsx - A VS Code style tab: double-click keeps a preview, right-click for actions.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { IDockviewPanelHeaderProps } from 'dockview-react'
import { LayoutBottomIcon, Maximize02Icon, Minimize02Icon, XCloseIcon } from '@untitledui-icons/react/line'
import { useSessionStore } from '../stores/sessionStore'
import {
  closeAllTabs,
  closeOtherTabs,
  closeTabsToRight,
  splitTabRight,
  useRemoteControl,
} from './workspaceHooks'
import { getBoardColumn } from '../lib/sessionBoard'
import { terminalMenuActions } from '../lib/sessionMenu'
import { getPathLeaf, getSessionDisplayName } from '../utils/sessionLabel'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { useEscapeToClose } from '../hooks/useEscapeToClose'
import { useWorkspaceActions, type TerminalTabParams } from './workspaceContext'
import ProjectBadge from './ProjectBadge'
import SessionMenu from './SessionMenu'
import StatusGlyph from './StatusGlyph'

const TAB_PULSE_MS = 1800

export default function TerminalTab({ api, containerApi, params }: IDockviewPanelHeaderProps<TerminalTabParams>) {
  const { t } = useAppTranslation()
  const actions = useWorkspaceActions()
  const live = useSessionStore((state) => state.sessions.find((session) => session.id === params.sessionId))
  const isUnread = useSessionStore((state) => state.unreadSessionIds.includes(params.sessionId))
  const sleeping = actions.hibernatingSessions.find((session) => session.sessionId === params.sessionId)
  const canControl = useRemoteControl(live)
  const [isMaximized, setIsMaximized] = useState(() => api.isMaximized())
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [renameValue, setRenameValue] = useState<string | null>(null)
  const [confirmingEnd, setConfirmingEnd] = useState(false)
  const closeMenu = useCallback(() => setMenu(null), [])
  const [isVisible, setIsVisible] = useState(() => api.isVisible)
  const [isPulsing, setIsPulsing] = useState(false)
  const finishedBehind = isUnread && !isVisible
  const wasFinishedBehind = useRef(finishedBehind)
  useEscapeToClose(confirmingEnd, () => setConfirmingEnd(false))

  useEffect(() => {
    const subscription = containerApi.onDidMaximizedGroupChange(() => setIsMaximized(api.isMaximized()))
    return () => subscription.dispose()
  }, [api, containerApi])

  useEffect(() => {
    const subscription = api.onDidVisibilityChange(({ isVisible: visible }) => setIsVisible(visible))
    return () => subscription.dispose()
  }, [api])

  // Only a finish that happens while the tab exists flashes; older ones just stay green.
  useEffect(() => {
    const started = finishedBehind && !wasFinishedBehind.current
    wasFinishedBehind.current = finishedBehind
    if (!finishedBehind) {
      setIsPulsing(false)
      return
    }
    if (!started) return
    setIsPulsing(true)
    const timer = window.setTimeout(() => setIsPulsing(false), TAB_PULSE_MS)
    return () => window.clearTimeout(timer)
  }, [finishedBehind])

  const pin = () => api.updateParameters({ preview: false })
  const close = () => containerApi.getPanel(api.id) && api.close()
  const toggleMaximize = () => {
    if (api.isMaximized()) api.exitMaximized()
    else api.maximize()
    setIsMaximized(api.isMaximized())
  }

  const name = live ? getSessionDisplayName(live) : sleeping?.displayName || params.sessionId.slice(0, 8)
  const project = getPathLeaf((live ?? sleeping)?.projectPath ?? '')
  const maximizeLabel = t(isMaximized ? 'workspace.restorePane' : 'workspace.maximizePane')
  return (
    <div
      className={`ab-tab flex h-full items-center gap-[7px] pl-[12px] pr-[6px] ${finishedBehind ? 'ab-tab-done' : ''} ${isPulsing ? 'ab-tab-pulse' : ''}`}
      data-testid="terminal-pane-header"
      data-session-id={params.sessionId}
      data-preview={params.preview ? 'true' : undefined}
      onDoubleClick={() => (params.preview ? pin() : toggleMaximize())}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation?.()
        setMenu({ x: event.clientX, y: event.clientY })
      }}
      onAuxClick={(event) => {
        if (event.button === 1) close()
      }}
    >
      <span className="inline-flex p-px">
        {live ? <StatusGlyph column={getBoardColumn(live.status, isUnread, live.backgroundOnly)} /> : <StatusGlyph column="idle" />}
      </span>
      {renameValue !== null ? (
        <input
          autoFocus
          value={renameValue}
          onChange={(event) => setRenameValue(event.target.value)}
          onClick={(event) => event.stopPropagation()}
          onBlur={() => setRenameValue(null)}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (event.key === 'Escape') setRenameValue(null)
            if (event.key === 'Enter') {
              if (renameValue.trim()) actions.onRename(params.sessionId, renameValue.trim())
              setRenameValue(null)
            }
          }}
          className="w-36 rounded border border-border bg-surface px-1 text-xs text-primary outline-none"
        />
      ) : (
        <span className={`max-w-[180px] ab-tab-name truncate ${params.preview ? 'italic' : ''}`}>{name}</span>
      )}
      {project && <ProjectBadge name={project} className="shrink-0" />}
      {live && actions.onMoveToBottom && (
        <button
          type="button"
          data-testid="terminal-tab-move-bottom"
          aria-label="移到底部终端栏"
          title="移到底部终端栏"
          onClick={(event) => {
            event.stopPropagation()
            actions.onMoveToBottom?.(params.sessionId)
          }}
          onDoubleClick={(event) => event.stopPropagation()}
          className="ab-tab-close flex h-[22px] w-[22px] items-center justify-center rounded"
        >
          <LayoutBottomIcon width={13} height={13} />
        </button>
      )}
      <button
        type="button"
        data-testid="terminal-pane-maximize"
        aria-label={maximizeLabel}
        title={maximizeLabel}
        onClick={toggleMaximize}
        onDoubleClick={(event) => event.stopPropagation()}
        className="ab-tab-close flex h-[22px] w-[22px] items-center justify-center rounded"
      >
        {isMaximized ? <Minimize02Icon width={13} height={13} /> : <Maximize02Icon width={13} height={13} />}
      </button>
      <button
        type="button"
        data-testid="terminal-tab-close"
        aria-label={t('workspace.closeTab')}
        title={t('workspace.closeTab')}
        onClick={(event) => {
          event.stopPropagation()
          close()
        }}
        onDoubleClick={(event) => event.stopPropagation()}
        className="ab-tab-close flex h-[22px] w-[22px] items-center justify-center rounded"
      >
        <XCloseIcon width={16} height={16} />
      </button>
      {menu &&
        createPortal(
          <div className="relative z-[80]" onDoubleClick={(event) => event.stopPropagation()}>
            <SessionMenu
              anchor={menu}
              actions={{
                closeTab: close,
                closeOthers: () => closeOtherTabs(api),
                closeRight: () => closeTabsToRight(api),
                closeAll: () => closeAllTabs(api),
                pinTab: params.preview ? pin : undefined,
                splitRight: () => splitTabRight(api, containerApi),
                ...(live && {
                  moveToBottom: actions.onMoveToBottom && (() => actions.onMoveToBottom?.(params.sessionId)),
                  ...terminalMenuActions(live, {
                    canControl,
                    onRename: () => setRenameValue(name),
                    onEnd: () => setConfirmingEnd(true),
                    onSwitchToAcp: actions.onSwitchSessionToAcp,
                    onDuplicate: actions.onDuplicate,
                    onHibernate: actions.onHibernate,
                    onMoveToSlot: actions.onMoveToSlot,
                  }),
                }),
              }}
              onClose={closeMenu}
            />
          </div>,
          document.body
        )}
      {confirmingEnd &&
        live &&
        createPortal(
          <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50">
            <div className="mx-4 w-full max-w-sm rounded-lg border border-border bg-elevated p-4 shadow-xl">
              <h3 className="mb-2 text-base font-medium text-primary">{t('terminal.killConfirmTitle')}</h3>
              <p className="mb-4 text-sm text-secondary">{t('terminal.killConfirmBody', { name })}</p>
              <div className="flex justify-end gap-2">
                <button type="button" className="btn px-3 py-1.5 text-sm" onClick={() => setConfirmingEnd(false)}>
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  autoFocus
                  className="btn btn-danger px-3 py-1.5 text-sm"
                  onClick={() => {
                    setConfirmingEnd(false)
                    actions.onKill(params.sessionId, 'terminal_confirm_modal')
                  }}
                >
                  {t('terminal.killConfirmTitle')}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  )
}
