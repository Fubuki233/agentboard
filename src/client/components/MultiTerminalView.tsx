/**
 * MultiTerminalView.tsx - Terminals docked with Dockview and an aim-at-a-cell compass.
 * The workspace store decides which sessions are shown; Dockview owns the arrangement.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import 'dockview-react/dist/styles/dockview.css'
import {
  DockviewReact,
  positionToDirection,
  type DockviewApi,
  type DockviewDndOverlayEvent,
  type DockviewDidDropEvent,
  type DockviewReadyEvent,
  type DockviewTheme,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
  type SerializedDockview,
} from 'dockview-react'
import { Maximize02Icon, Minimize02Icon, XCloseIcon } from '@untitledui-icons/react/line'
import type { Session } from '@shared/types'
import { MAX_PANES, useWorkspaceStore } from '../stores/workspaceStore'
import { useSessionStore } from '../stores/sessionStore'
import { createDockCompass } from '../lib/dockCompass'
import { SESSION_DRAG_TYPE, readSessionDragFromEvent, setSessionDragImage } from '../lib/sessionDrag'
import { getBoardColumn } from '../lib/sessionBoard'
import { getPathLeaf, getSessionDisplayName } from '../utils/sessionLabel'
import { useAppTranslation } from '../i18n/useAppTranslation'
import TerminalPane from './TerminalPane'
import ProjectBadge from './ProjectBadge'
import StatusGlyph from './StatusGlyph'
import SashRatioTag from './SashRatioTag'

const THEME: DockviewTheme = { name: 'agentboard', className: 'dockview-theme-agentboard', colorScheme: 'dark' }

interface PaneParams {
  sessionId: string
}

const PaneContext = createContext<{ selectedSessionId: string | null; systemUser: string }>({
  selectedSessionId: null,
  systemUser: '',
})

const useSession = (sessionId: string): Session | undefined =>
  useSessionStore((state) => state.sessions.find((session) => session.id === sessionId))

function TerminalPanel({ params }: IDockviewPanelProps<PaneParams>) {
  const { selectedSessionId, systemUser } = useContext(PaneContext)
  const session = useSession(params.sessionId)
  if (!session) return null
  return <TerminalPane session={session} isSelected={session.id === selectedSessionId} systemUser={systemUser} />
}

function TerminalTab({ api, containerApi, params }: IDockviewPanelHeaderProps<PaneParams>) {
  const { t } = useAppTranslation()
  const session = useSession(params.sessionId)
  const isUnread = useSessionStore((state) => state.unreadSessionIds.includes(params.sessionId))
  const [isMaximized, setIsMaximized] = useState(() => api.isMaximized())
  useEffect(() => {
    const subscription = containerApi.onDidMaximizedGroupChange(() => setIsMaximized(api.isMaximized()))
    return () => subscription.dispose()
  }, [api, containerApi])
  const toggleMaximize = () => {
    if (api.isMaximized()) api.exitMaximized()
    else api.maximize()
    setIsMaximized(api.isMaximized())
  }
  const project = session ? getPathLeaf(session.projectPath) : null
  const label = t(isMaximized ? 'workspace.restorePane' : 'workspace.maximizePane')

  return (
    <div
      className="flex h-full items-center gap-1.5 px-2"
      data-testid="terminal-pane-header"
      data-session-id={params.sessionId}
      onDoubleClick={toggleMaximize}
    >
      {session && <StatusGlyph column={getBoardColumn(session.status, isUnread)} />}
      <span className="max-w-[180px] truncate font-medium">{session ? getSessionDisplayName(session) : params.sessionId}</span>
      {project && <ProjectBadge name={project} className="shrink-0" />}
      <button
        type="button"
        data-testid="terminal-pane-maximize"
        aria-label={label}
        title={label}
        onClick={toggleMaximize}
        onDoubleClick={(event) => event.stopPropagation()}
        className="rounded p-0.5 text-muted hover:bg-hover hover:text-primary"
      >
        {isMaximized ? <Minimize02Icon width={12} height={12} /> : <Maximize02Icon width={12} height={12} />}
      </button>
      <button
        type="button"
        aria-label={t('workspace.removePane')}
        title={t('workspace.removePane')}
        onClick={() => useWorkspaceStore.getState().removeSession(params.sessionId)}
        onDoubleClick={(event) => event.stopPropagation()}
        className="rounded p-0.5 text-muted hover:bg-hover hover:text-primary"
      >
        <XCloseIcon width={12} height={12} />
      </button>
    </div>
  )
}

function EmptyGrid() {
  const { t } = useAppTranslation()
  return (
    <div className="flex h-full items-center justify-center text-sm text-muted" data-testid="terminal-grid-empty">
      {t('workspace.dragIn')}
    </div>
  )
}

const COMPONENTS = { terminal: TerminalPanel }
const TAB_COMPONENTS = { terminal: TerminalTab }

function acceptSessionDrag(event: DockviewDndOverlayEvent) {
  const native = event.nativeEvent
  if ('dataTransfer' in native && native.dataTransfer?.types.includes(SESSION_DRAG_TYPE)) event.accept()
}

/** Splits the roomiest pane along its longer side, so new panes stay usable. */
function addPanelAuto(api: DockviewApi, sessionId: string) {
  const largest = [...api.groups].sort((a, b) => b.width * b.height - a.width * a.height)[0]
  api.addPanel<PaneParams>({
    id: sessionId,
    component: 'terminal',
    tabComponent: 'terminal',
    params: { sessionId },
    renderer: 'always',
    position: largest ? { referenceGroup: largest, direction: largest.width >= largest.height ? 'right' : 'below' } : undefined,
  })
}

interface MultiTerminalViewProps {
  sessions: Session[]
  selectedSessionId: string | null
  systemUser: string
}

export default function MultiTerminalView({ selectedSessionId, systemUser }: MultiTerminalViewProps) {
  const panes = useWorkspaceStore((state) => state.panes)
  const apiRef = useRef<DockviewApi | null>(null)
  const [ready, setReady] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const [compass] = useState(createDockCompass)

  useEffect(() => (containerRef.current ? compass.attach(containerRef.current) : undefined), [compass])

  const handleReady = useCallback((event: DockviewReadyEvent) => {
    const { api } = event
    apiRef.current = api
    const saved = useWorkspaceStore.getState().dockLayout as SerializedDockview | null
    if (saved) {
      try {
        api.fromJSON(saved)
      } catch {
        // A layout from an older version just starts over.
        api.clear()
      }
    }
    api.onDidLayoutChange(() => useWorkspaceStore.getState().setDockLayout(api.toJSON()))
    api.onUnhandledDragOver(acceptSessionDrag)
    api.onWillDragPanel((dragEvent) => {
      const native = dragEvent.nativeEvent
      if ('dataTransfer' in native && native.dataTransfer) {
        setSessionDragImage(native.dataTransfer, dragEvent.panel.title ?? dragEvent.panel.id)
      }
    })
    setReady(true)
  }, [])

  // The store is the source of truth for which sessions have a pane.
  useEffect(() => {
    const api = apiRef.current
    if (!api || !ready) return
    for (const panel of [...api.panels]) {
      if (!panes.includes(panel.id)) api.removePanel(panel)
    }
    for (const sessionId of panes) {
      if (!api.getPanel(sessionId)) addPanelAuto(api, sessionId)
    }
  }, [panes, ready])

  useEffect(() => {
    if (selectedSessionId) apiRef.current?.getPanel(selectedSessionId)?.api.setActive()
  }, [selectedSessionId, panes, ready])

  const handleDrop = useCallback((event: DockviewDidDropEvent) => {
    const api = apiRef.current
    const sessionId = 'dataTransfer' in event.nativeEvent ? readSessionDragFromEvent(event.nativeEvent) : null
    if (!api || !sessionId) return
    const store = useWorkspaceStore.getState()
    const direction = positionToDirection(event.position)
    const isLayoutEdge = !event.group || compass.isLayoutEdgeDrop()
    const position = isLayoutEdge ? { direction } : { referenceGroup: event.group!, direction }
    const existing = api.getPanel(sessionId)
    if (existing) {
      if (!isLayoutEdge && event.group) existing.api.moveTo({ group: event.group, position: event.position })
      return
    }
    if (store.panes.length >= MAX_PANES) return
    api.addPanel<PaneParams>({
      id: sessionId,
      component: 'terminal',
      tabComponent: 'terminal',
      params: { sessionId },
      renderer: 'always',
      position,
    })
    store.addSession(sessionId)
  }, [compass])

  return (
    <PaneContext.Provider value={{ selectedSessionId, systemUser }}>
      <div ref={containerRef} className="relative min-h-0 min-w-0 flex-1 bg-base" data-testid="multi-terminal-view">
        <DockviewReact
          theme={THEME}
          components={COMPONENTS}
          tabComponents={TAB_COMPONENTS}
          watermarkComponent={EmptyGrid}
          defaultRenderer="always"
          dropPositionResolver={compass.resolver}
          onReady={handleReady}
          onDidDrop={handleDrop}
        />
        <SashRatioTag containerRef={containerRef} />
      </div>
    </PaneContext.Provider>
  )
}
