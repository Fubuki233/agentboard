/**
 * TerminalWorkspace.tsx - Desktop terminals as VS Code style tabs and split groups.
 * Dockview owns the arrangement and is the one source of order. Clicking a session
 * opens a preview tab in the active group; dragging one onto the compass splits.
 * Each group's tab row ends in a "+" that starts a new session in that group.
 * File previews open here too, as tabs beside the terminals.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import 'dockview-react/dist/styles/dockview.css'
import {
  DockviewReact,
  positionToDirection,
  type DockviewApi,
  type DockviewDidDropEvent,
  type DockviewDndOverlayEvent,
  type DockviewReadyEvent,
  type DockviewTheme,
  type IDockviewPanelProps,
  type SerializedDockview,
} from 'dockview-react'
import { PlusIcon } from '@untitledui-icons/react/line'
import type { Session } from '@shared/types'
import { MAX_PANES, useWorkspaceStore } from '../stores/workspaceStore'
import { useSessionStore } from '../stores/sessionStore'
import { useThemeStore } from '../stores/themeStore'
import { createDockCompass } from '../lib/dockCompass'
import { SESSION_DRAG_TYPE, readSessionDragFromEvent, setSessionDragImage } from '../lib/sessionDrag'
import { getSessionDisplayName } from '../utils/sessionLabel'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { useCompletionHighlight } from '../hooks/useCompletionHighlight'
import { playPaneAnimation } from '../lib/completionHighlight'
import TerminalPane from './TerminalPane'
import TerminalTab from './TerminalTab'
import NewTabButton from './NewTabButton'
import HibernatingSessionView from './HibernatingSessionView'
import FilePanel from './FilePanel'
import FileTab, { fileTabTitle } from './FileTab'
import { filePanelId, planFileOpen, terminalPaneCount } from '../lib/filePanels'
import SashRatioTag from './SashRatioTag'
import PaneDim from './PaneDim'
import {
  WorkspaceContext,
  hibernatingPanelId,
  useWorkspaceActions,
  type FileTabParams,
  type TabParams,
  type TerminalTabParams,
  type WorkspaceActions,
} from './workspaceContext'

/** Asks the workspace to close the active tab, from outside Dockview. */
export const CLOSE_ACTIVE_TAB_EVENT = 'agentboard:close-active-tab'
const PANE_FLASH_MS = 1200

function LivePanel({ params, api }: IDockviewPanelProps<TabParams>) {
  const { selectedSessionId, systemUser } = useWorkspaceActions()
  const session = useSessionStore((state) => state.sessions.find((item) => item.id === params.sessionId))
  if (!session) return null
  return (
    // Typing into a preview means the user is staying, as with editing in VS Code.
    <div
      className="relative h-full"
      onKeyDownCapture={() => {
        if (params.preview) api.updateParameters({ preview: false })
      }}
    >
      <TerminalPane session={session} isSelected={session.id === selectedSessionId} systemUser={systemUser} />
      <PaneDim api={api} />
    </div>
  )
}

function HibernatingPanel({ params, api }: IDockviewPanelProps<TabParams>) {
  const { hibernatingSessions, onResume, onMoveToHistory } = useWorkspaceActions()
  const session = hibernatingSessions.find((item) => item.sessionId === params.sessionId)
  if (!session) return null
  return (
    <div className="relative h-full">
      <HibernatingSessionView session={session} onResume={onResume} onMoveToHistory={onMoveToHistory} />
      <PaneDim api={api} />
    </div>
  )
}

function EmptyWorkspace() {
  const { t } = useAppTranslation()
  const { onNewSession } = useWorkspaceActions()
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted" data-testid="terminal-grid-empty">
      <span>{t('workspace.dragIn')}</span>
      <button
        type="button"
        className="flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground hover:bg-accent/90"
        data-testid="workspace-empty-new-session"
        onClick={() => onNewSession()}
      >
        <PlusIcon width={15} height={15} />
        {t('header.newSession')}
      </button>
    </div>
  )
}

const COMPONENTS = { terminal: LivePanel, hibernating: HibernatingPanel, file: FilePanel }
const TAB_COMPONENTS = { terminal: TerminalTab, file: FileTab }

const panelParams = (panel: { params?: Record<string, unknown> }) => panel.params as TabParams | undefined
const terminalCount = (api: DockviewApi) => terminalPaneCount(api.panels.map((panel) => panel.id))

function acceptSessionDrag(event: DockviewDndOverlayEvent) {
  const native = event.nativeEvent
  if ('dataTransfer' in native && native.dataTransfer?.types.includes(SESSION_DRAG_TYPE)) event.accept()
}

interface PanelTarget {
  id: string
  sessionId: string
  kind: TerminalTabParams['kind']
  title: string
}

function addPanel(api: DockviewApi, target: PanelTarget, preview: boolean, position?: Parameters<DockviewApi['addPanel']>[0]['position']) {
  return api.addPanel<TerminalTabParams>({
    id: target.id,
    title: target.title,
    component: target.kind === 'live' ? 'terminal' : 'hibernating',
    tabComponent: 'terminal',
    params: { sessionId: target.sessionId, kind: target.kind, preview },
    renderer: 'always',
    position,
  })
}

/** Opens in the active group, reusing its preview tab; at the limit, its active tab. */
function openPreview(api: DockviewApi, target: PanelTarget) {
  const group = api.activeGroup ?? api.groups[0]
  const preview = group?.panels.find((panel) => {
    const params = panelParams(panel)
    return params?.preview && params.kind !== 'file'
  })
  const fallback = group?.activePanel && panelParams(group.activePanel)?.kind !== 'file' ? group.activePanel : undefined
  const replaced = preview ?? (terminalCount(api) >= MAX_PANES ? fallback : undefined)
  addPanel(api, target, true, group ? { referenceGroup: group, direction: 'within' } : undefined)
  if (replaced) api.removePanel(replaced)
}

interface TerminalWorkspaceProps extends Omit<WorkspaceActions, 'selectedSessionId'> {
  sessions: Session[]
  selectedSessionId: string | null
  selectedHibernatingSessionId: string | null
}

export default function TerminalWorkspace({ sessions, selectedHibernatingSessionId, ...actions }: TerminalWorkspaceProps) {
  const { selectedSessionId, hibernatingSessions } = actions
  const panes = useWorkspaceStore((state) => state.panes)
  const pinRequest = useWorkspaceStore((state) => state.pinRequest)
  const flashRequest = useWorkspaceStore((state) => state.flashRequest)
  const fileRequest = useWorkspaceStore((state) => state.fileRequest)
  const colorScheme = useThemeStore((state) => state.theme)
  const apiRef = useRef<DockviewApi | null>(null)
  const [ready, setReady] = useState(false)
  const syncCompletionMarks = useCompletionHighlight(apiRef, ready)
  const containerRef = useRef<HTMLDivElement>(null)
  const [compass] = useState(createDockCompass)
  const theme = useMemo<DockviewTheme>(
    () => ({ name: 'agentboard', className: 'dockview-theme-agentboard', colorScheme, gap: 8 }),
    [colorScheme]
  )

  const lookup = useRef({ sessions, hibernatingSessions })
  lookup.current = { sessions, hibernatingSessions }

  const targetFor = useCallback((id: string): PanelTarget | null => {
    const live = lookup.current.sessions.find((session) => session.id === id)
    if (live) return { id, sessionId: id, kind: 'live', title: getSessionDisplayName(live) }
    const sleeping = lookup.current.hibernatingSessions.find((session) => hibernatingPanelId(session.sessionId) === id)
    return sleeping
      ? { id, sessionId: sleeping.sessionId, kind: 'hibernating', title: sleeping.displayName || sleeping.sessionId.slice(0, 8) }
      : null
  }, [])

  useEffect(() => (containerRef.current ? compass.attach(containerRef.current) : undefined), [compass])

  const handleReady = useCallback((event: DockviewReadyEvent) => {
    const { api } = event
    apiRef.current = api
    const store = useWorkspaceStore.getState
    const saved = store().dockLayout as SerializedDockview | null
    if (saved) {
      try {
        api.fromJSON(saved)
      } catch {
        // A layout from an older version just starts over.
        api.clear()
      }
    }
    const syncPanes = () => store().setPanes(api.panels.map((panel) => panel.id))
    syncPanes()
    api.onDidAddPanel(syncPanes)
    api.onDidRemovePanel(syncPanes)
    api.onDidLayoutChange(() => {
      store().setDockLayout(api.toJSON())
      syncCompletionMarks()
    })
    api.onUnhandledDragOver(acceptSessionDrag)
    // This event replays its last value on subscribe. That value is the restored tab,
    // which must not override a session the user just chose from the board or sidebar.
    let replaying = true
    api.onDidActivePanelChange(({ panel }) => {
      const sessionStore = useSessionStore.getState()
      if (replaying && (sessionStore.selectedSessionId || sessionStore.selectedHibernatingSessionId)) return
      if (!panel) {
        sessionStore.setSelectedSessionId(null)
        return
      }
      const { sessionId, kind } = panel.params as unknown as TabParams
      // A file tab leaves the selected session alone.
      if (kind === 'file') return
      if (kind === 'hibernating') sessionStore.setSelectedHibernatingSessionId(sessionId)
      else if (sessionStore.selectedSessionId !== sessionId) sessionStore.setSelectedSessionId(sessionId)
    })
    replaying = false
    api.onWillDragPanel((dragEvent) => {
      dragEvent.panel.api.updateParameters({ preview: false })
      const native = dragEvent.nativeEvent
      if ('dataTransfer' in native && native.dataTransfer) {
        setSessionDragImage(native.dataTransfer, dragEvent.panel.title ?? dragEvent.panel.id)
      }
    })
    setReady(true)
  }, [syncCompletionMarks])

  // Sessions that ended leave the store; ones added from outside become tabs.
  useEffect(() => {
    const api = apiRef.current
    if (!api || !ready) return
    for (const panel of [...api.panels]) {
      if (!panes.includes(panel.id)) api.removePanel(panel)
    }
    for (const id of panes) {
      if (api.getPanel(id)) continue
      const target = targetFor(id)
      if (!target) continue
      const group = api.activeGroup
      addPanel(api, target, false, group ? { referenceGroup: group, direction: 'within' } : undefined)
    }
  }, [panes, ready, targetFor])

  // Any selection opens or focuses its tab, except the fallback after a session ends.
  const selectedPanelId = selectedHibernatingSessionId ? hibernatingPanelId(selectedHibernatingSessionId) : selectedSessionId
  const previousSelection = useRef<string | null>(null)
  useEffect(() => {
    const api = apiRef.current
    const previous = previousSelection.current
    previousSelection.current = selectedPanelId
    if (!api || !ready || !selectedPanelId) return
    const panel = api.getPanel(selectedPanelId)
    if (panel) {
      if (api.activePanel?.id !== selectedPanelId) panel.api.setActive()
      return
    }
    if (previous && !targetFor(previous) && api.activePanel) {
      useSessionStore.getState().setSelectedSessionId(api.activePanel.id)
      return
    }
    const target = targetFor(selectedPanelId)
    if (target) openPreview(api, target)
  }, [selectedPanelId, ready, targetFor])

  useEffect(() => {
    const api = apiRef.current
    if (!pinRequest || !api || !ready) return
    const panel = api.getPanel(pinRequest)
    if (!panel) return
    panel.api.updateParameters({ preview: false })
    useWorkspaceStore.getState().requestPin(null)
  }, [pinRequest, panes, ready])

  // Clicking something already on screen shows where it is.
  useEffect(() => {
    const api = apiRef.current
    if (!flashRequest || !api || !ready) return
    const panel = api.getPanel(flashRequest.id)
    if (!panel) return
    panel.api.setActive()
    return playPaneAnimation(panel.group.element, 'ab-pane-flash', PANE_FLASH_MS)
  }, [flashRequest, ready])

  // While mounted, file previews from the sidebar and terminal links open as tabs here.
  useEffect(() => {
    if (!ready) return
    const store = useWorkspaceStore.getState()
    store.setFileTabsAvailable(true)
    return () => store.setFileTabsAvailable(false)
  }, [ready])

  useEffect(() => {
    const api = apiRef.current
    if (!fileRequest || !api || !ready) return
    useWorkspaceStore.getState().clearFileRequest()
    const { sessionId, systemUser, path, line, column } = fileRequest
    const id = filePanelId(sessionId, path)
    const group = api.activeGroup ?? api.groups[0]
    const plan = planFileOpen(
      api.panels.map((panel) => panel.id),
      group?.panels.map((panel) => ({ id: panel.id, preview: Boolean(panelParams(panel)?.preview) })) ?? [],
      id
    )
    if ('focus' in plan) {
      const panel = api.getPanel(plan.focus)
      panel?.api.updateParameters({ line, column })
      panel?.api.setActive()
      return
    }
    api.addPanel<FileTabParams>({
      id: plan.add,
      title: fileTabTitle(path),
      component: 'file',
      tabComponent: 'file',
      params: { kind: 'file', sessionId, systemUser, path, line, column, preview: true },
      position: group ? { referenceGroup: group, direction: 'within' } : undefined,
    })
    if (plan.replace) api.getPanel(plan.replace)?.api.close()
  }, [fileRequest, ready])

  useEffect(() => {
    const closeActive = () => apiRef.current?.activePanel?.api.close()
    window.addEventListener(CLOSE_ACTIVE_TAB_EVENT, closeActive)
    return () => window.removeEventListener(CLOSE_ACTIVE_TAB_EVENT, closeActive)
  }, [])

  const handleDrop = useCallback(
    (event: DockviewDidDropEvent) => {
      const api = apiRef.current
      const sessionId = 'dataTransfer' in event.nativeEvent ? readSessionDragFromEvent(event.nativeEvent) : null
      if (!api || !sessionId) return
      const direction = positionToDirection(event.position)
      const isLayoutEdge = !event.group || compass.isLayoutEdgeDrop()
      const existing = api.getPanel(sessionId)
      if (existing) {
        existing.api.updateParameters({ preview: false })
        if (!isLayoutEdge && event.group) existing.api.moveTo({ group: event.group, position: event.position })
        return
      }
      const target = targetFor(sessionId)
      if (!target || terminalCount(api) >= MAX_PANES) return
      addPanel(api, target, false, isLayoutEdge ? { direction } : { referenceGroup: event.group!, direction })
    },
    [compass, targetFor]
  )

  return (
    <WorkspaceContext.Provider value={actions}>
      <div ref={containerRef} className="relative min-h-0 min-w-0 flex-1 bg-base p-1.5" data-testid="terminal-workspace">
        <DockviewReact
          theme={theme}
          components={COMPONENTS}
          tabComponents={TAB_COMPONENTS}
          leftHeaderActionsComponent={NewTabButton}
          watermarkComponent={EmptyWorkspace}
          defaultRenderer="always"
          dropPositionResolver={compass.resolver}
          onReady={handleReady}
          onDidDrop={handleDrop}
        />
        <SashRatioTag containerRef={containerRef} />
      </div>
    </WorkspaceContext.Provider>
  )
}
