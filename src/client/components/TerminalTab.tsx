/**
 * TerminalTab.tsx - A VS Code style tab: double-click keeps a preview, right-click for actions.
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { IDockviewPanelHeaderProps } from 'dockview-react'
import { LayoutBottomIcon, Maximize02Icon, MessageSquare01Icon, Minimize02Icon, XCloseIcon } from '@untitledui-icons/react/line'
import { useSessionStore } from '../stores/sessionStore'
import { useRemoteControl } from './workspaceHooks'
import { getBoardColumn } from '../lib/sessionBoard'
import { getPathLeaf, getSessionDisplayName } from '../utils/sessionLabel'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { useEscapeToClose } from '../hooks/useEscapeToClose'
import { useWorkspaceActions, type TerminalTabParams } from './workspaceContext'
import ProjectBadge from './ProjectBadge'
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
  const menuRef = useRef<HTMLDivElement>(null)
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

  useEffect(() => {
    if (!menu) return
    const close = (event: Event) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenu(null)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenu(null)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', escape)
    }
  }, [menu])

  const pin = () => api.updateParameters({ preview: false })
  const close = () => containerApi.getPanel(api.id) && api.close()
  const toggleMaximize = () => {
    if (api.isMaximized()) api.exitMaximized()
    else api.maximize()
    setIsMaximized(api.isMaximized())
  }
  const closeOthers = () => {
    for (const panel of [...api.group.panels]) if (panel.id !== api.id) panel.api.close()
  }

  const name = live ? getSessionDisplayName(live) : sleeping?.displayName || params.sessionId.slice(0, 8)
  const project = getPathLeaf((live ?? sleeping)?.projectPath ?? '')
  const maximizeLabel = t(isMaximized ? 'workspace.restorePane' : 'workspace.maximizePane')
  const agentSessionId = live?.agentSessionId?.trim()
  const canHibernate = Boolean(live && agentSessionId && !live.remote && live.source === 'managed')

  const item = (label: string, onSelect: () => void, danger = false) => (
    <button
      type="button"
      role="menuitem"
      className={`block w-full px-3 py-1.5 text-left text-sm hover:bg-hover ${danger ? 'text-danger' : 'text-primary'}`}
      onClick={() => {
        setMenu(null)
        onSelect()
      }}
    >
      {label}
    </button>
  )

  return (
    <div
      className={`ab-tab flex h-full items-center gap-1.5 pl-2.5 pr-1 ${finishedBehind ? 'ab-tab-done' : ''} ${isPulsing ? 'ab-tab-pulse' : ''}`}
      data-testid="terminal-pane-header"
      data-session-id={params.sessionId}
      data-preview={params.preview ? 'true' : undefined}
      onDoubleClick={() => (params.preview ? pin() : toggleMaximize())}
      onContextMenu={(event) => {
        event.preventDefault()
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
        <span className={`max-w-[180px] truncate font-medium ${params.preview ? 'italic' : ''}`}>{name}</span>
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
      {live && canControl && actions.onSwitchSessionToAcp && (
        <button
          type="button"
          data-testid="terminal-tab-switch-acp"
          aria-label="切为 ACP 聊天"
          title="切为 ACP 聊天"
          onClick={(event) => {
            event.stopPropagation()
            actions.onSwitchSessionToAcp?.(params.sessionId)
          }}
          onDoubleClick={(event) => event.stopPropagation()}
          className="ab-tab-close flex h-[22px] w-[22px] items-center justify-center rounded"
        >
          <MessageSquare01Icon width={13} height={13} />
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
          <div
            ref={menuRef}
            role="menu"
            data-testid="terminal-tab-menu"
            className="fixed z-[80] min-w-[160px] rounded-lg border border-border bg-elevated py-1 shadow-lg"
            style={{ left: menu.x, top: menu.y }}
          >
            {item(t('workspace.closeTab'), close)}
            {item(t('workspace.closeOthers'), closeOthers)}
            {params.preview && item(t('workspace.pinTab'), pin)}
            {live && actions.onMoveToBottom && item('移到底部终端栏', () => actions.onMoveToBottom?.(params.sessionId))}
            {live && canControl && item(t('session.rename'), () => setRenameValue(name))}
            {live && canControl && actions.onSwitchSessionToAcp && item('切为 ACP 聊天', () => actions.onSwitchSessionToAcp?.(params.sessionId))}
            {canHibernate && item(t('session.hibernate'), () => actions.onHibernate(agentSessionId!))}
            {live && canControl && item(t('terminal.killConfirmTitle'), () => setConfirmingEnd(true), true)}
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
