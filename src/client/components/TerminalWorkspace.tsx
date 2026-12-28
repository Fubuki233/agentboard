/**
 * TerminalWorkspace.tsx - Desktop terminals as VS Code style tabs and split groups.
 * Dockview owns the arrangement and is the one source of order. Clicking a session
 * opens a preview tab in the active group; dragging one onto the compass splits.
 * Each group's tab row ends in a "+" that starts a new session in that group.
 * File previews open here too, as tabs beside the terminals, and the file
 * explorer is a panel that can sit at either edge or among the tabs.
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
import type { Session } from '@shared/types'
import { MAX_PANES, useWorkspaceStore } from '../stores/workspaceStore'
import { useSessionStore } from '../stores/sessionStore'
import { useThemeStore } from '../stores/themeStore'
import { createDockCompass } from '../lib/dockCompass'
import { SESSION_DRAG_TYPE, readSessionDragFromEvent, setSessionDragImage } from '../lib/sessionDrag'
import { getSessionDisplayName } from '../utils/sessionLabel'
import { useCompletionHighlight } from '../hooks/useCompletionHighlight'
import { playPaneAnimation } from '../lib/completionHighlight'
import TerminalPane from './TerminalPane'
import TerminalTab from './TerminalTab'
import NewTabButton from './NewTabButton'
import HibernatingSessionView from './HibernatingSessionView'
import FilePanel from './FilePanel'
import FileTab, { fileTabTitle } from './FileTab'
import { ExplorerPanel, ExplorerTab } from './ExplorerPanel'
import { PortsPanel, PortsTab } from './PortsPanel'
import { PreviewPanel, PreviewTab } from './PreviewPanel'
import { usePanelVisible } from './dockPanelVisibility'
import ChatPane from './chat/ChatPane'
import ChatTab from './chat/ChatTab'
import { EmptyWorkspacePage, NewSessionPanel, NewSessionTab } from './chat/NewSessionTab'
import { useChatStore } from '../stores/chatStore'
import {
  EXPLORER_PANEL_ID,
  NEW_SESSION_PANEL_ID,
  PORTS_PANEL_ID,
  chatPanelId,
  filePanelId,
  isSidebarToolPanelId,
  isToolPanelId,
  parseChatPanelId,
  pickContentGroup,
  planFileOpen,
  previewPanelId,
  terminalPaneCount,
} from '../lib/filePanels'
import { scrollActiveTabIntoView } from '../lib/tabScroll'
import SashRatioTag from './SashRatioTag'
import PaneDim from './PaneDim'
import {
  WorkspaceContext,
  hibernatingPanelId,
  useWorkspaceActions,
  type ChatTabParams,
  type FileTabParams,
  type NewSessionTabParams,
  type PreviewTabParams,
  type TabParams,
  type TerminalTabParams,
  type WorkspaceActions,
} from './workspaceContext'

/** Asks the workspace to close the active tab, from outside Dockview. */
export const CLOSE_ACTIVE_TAB_EVENT = 'agentboard:close-active-tab'
const PANE_FLASH_MS = 1200

function LivePanel({ params, api }: IDockviewPanelProps<TerminalTabParams>) {
  const { selectedSessionId, systemUser } = useWorkspaceActions()
  const isDockedBottom = useWorkspaceStore((state) => state.bottomTerminalIds.includes(params.sessionId))
  const session = useSessionStore((state) => state.sessions.find((item) => item.id === params.sessionId))
  if (!session || isDockedBottom) return null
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

function HibernatingPanel({ params, api }: IDockviewPanelProps<TerminalTabParams>) {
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

function ChatDockPanel({ params, api }: IDockviewPanelProps<ChatTabParams>) {
  const { systemUser, onOpenChat, onChatDeleted, onSwitchChatToTmux } = useWorkspaceActions()
  // A chat behind another tab keeps its DOM; skipping it makes switching back cheap.
  const visible = usePanelVisible(api)
  return (
    <div className="relative h-full" style={visible ? undefined : { contentVisibility: 'hidden' }}>
      <ChatPane
        chatId={params.chatId}
        systemUser={systemUser}
        onMarkPermanent={() => {
          if (params.preview) api.updateParameters({ preview: false })
        }}
        onDeleted={(deletedId) => {
          api.close()
          onChatDeleted?.(deletedId)
        }}
        onForked={(newChatId) => {
          onOpenChat?.(newChatId)
        }}
        onSwitchToTmux={
          onSwitchChatToTmux
            ? (id) => {
                api.close()
                onSwitchChatToTmux(id)
              }
            : undefined
        }
      />
      <PaneDim api={api} />
    </div>
  )
}

const COMPONENTS = {
  terminal: LivePanel,
  hibernating: HibernatingPanel,
  chat: ChatDockPanel,
  'new-session': NewSessionPanel,
  file: FilePanel,
  explorer: ExplorerPanel,
  ports: PortsPanel,
  preview: PreviewPanel,
}
const TAB_COMPONENTS = {
  terminal: TerminalTab,
  chat: ChatTab,
  'new-session': NewSessionTab,
  file: FileTab,
  explorer: ExplorerTab,
  ports: PortsTab,
  preview: PreviewTab,
}
const EXPLORER_WIDTH = 288

const panelParams = (panel: { params?: Record<string, unknown> }) => panel.params as TabParams | undefined
const terminalCount = (api: DockviewApi) => terminalPaneCount(api.panels.map((panel) => panel.id))

type PanelPosition = Parameters<DockviewApi['addPanel']>[0]['position']

/** Where terminals and files open: never into a group that holds only the explorer. */
function contentGroup(api: DockviewApi) {
  const id = pickContentGroup(
    api.groups.map((group) => ({ id: group.id, panelIds: group.panels.map((panel) => panel.id) })),
    api.activeGroup?.id ?? null
  )
  return id ? api.groups.find((group) => group.id === id) : undefined
}

function contentPosition(api: DockviewApi): PanelPosition {
  const group = contentGroup(api)
  if (group) return { referenceGroup: group, direction: 'within' }
  if (api.getPanel(EXPLORER_PANEL_ID)) return { referencePanel: EXPLORER_PANEL_ID, direction: 'left' }
  if (api.getPanel(PORTS_PANEL_ID)) return { referencePanel: PORTS_PANEL_ID, direction: 'left' }
  return undefined
}

function addNewSessionPanel(api: DockviewApi, params: Omit<NewSessionTabParams, 'kind'>) {
  return api.addPanel<NewSessionTabParams>({
    id: NEW_SESSION_PANEL_ID,
    title: '新会话',
    component: 'new-session',
    tabComponent: 'new-session',
    params: { kind: 'new-session', ...params },
    renderer: 'always',
    position: contentPosition(api),
  })
}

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

function addPanel(api: DockviewApi, target: PanelTarget, preview: boolean, position?: PanelPosition) {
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
  const group = contentGroup(api)
  const preview = group?.panels.find((panel) => panelParams(panel)?.preview && !isToolPanelId(panel.id))
  const fallback = group?.activePanel && !isToolPanelId(group.activePanel.id) ? group.activePanel : undefined
  const replaced = preview ?? (terminalCount(api) >= MAX_PANES ? fallback : undefined)
  addPanel(api, target, true, contentPosition(api))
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
  const previewRequest = useWorkspaceStore((state) => state.previewRequest)
  const chatRequest = useWorkspaceStore((state) => state.chatRequest)
  const newSessionRequest = useWorkspaceStore((state) => state.newSessionRequest)
  const newSessionCloseNonce = useWorkspaceStore((state) => state.newSessionCloseNonce)
  const tabTerminalRequest = useWorkspaceStore((state) => state.tabTerminalRequest)
  const filePanelOpen = useWorkspaceStore((state) => state.filePanelOpen)
  const portsPanelOpen = useWorkspaceStore((state) => state.portsPanelOpen)
  const filePanelFocusRequest = useWorkspaceStore((state) => state.filePanelFocusRequest)
  const portsFocusNonce = useWorkspaceStore((state) => state.portsFocusNonce)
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
        // A layout from an older or corrupted version just starts over.
        api.clear()
        store().setDockLayout(null)
      }
    }
    const syncPanes = () => store().setPanes(api.panels.map((panel) => panel.id))
    syncPanes()
    api.onDidAddPanel((panel) => {
      syncPanes()
      if (panel?.group?.element) scrollActiveTabIntoView(panel.group.element)
      if (panel.id === NEW_SESSION_PANEL_ID || isSidebarToolPanelId(panel.id)) return
      // The page only filled an empty workspace; it leaves once Dockview has placed the new tab.
      queueMicrotask(() => {
        const page = api.getPanel(NEW_SESSION_PANEL_ID)
        if (page && panelParams(page)?.preview) api.removePanel(page)
      })
    })
    api.onDidRemovePanel((panel) => {
      syncPanes()
      // Closing the explorer or ports panel from its tab turns the top-bar toggle off.
      if (panel.id === EXPLORER_PANEL_ID) store().setFilePanelOpen(false)
      if (panel.id === PORTS_PANEL_ID) store().setPortsPanelOpen(false)
    })
    // Dockview scrolls a tab row before React has drawn a new tab, so a far
    // tab could stay out of sight; scroll again once it has its real size.
    api.onDidActivePanelChange(({ panel }) => {
      if (panel?.group?.element) scrollActiveTabIntoView(panel.group.element)
    })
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
        useChatStore.getState().setSelectedChatId(null)
        return
      }
      const params = panel.params as unknown as TabParams | undefined
      if (!params) return
      // File, explorer, ports, and preview tabs leave the selected session alone.
      if (params.kind === 'file' || params.kind === 'explorer' || params.kind === 'ports' || params.kind === 'preview') return
      if (params.kind === 'chat') {
        if (sessionStore.selectedSessionId !== null) sessionStore.setSelectedSessionId(null)
        useChatStore.getState().setSelectedChatId(params.chatId)
        return
      }
      useChatStore.getState().setSelectedChatId(null)
      if (params.kind === 'new-session') {
        sessionStore.setSelectedSessionId(null)
        return
      }
      const { sessionId, kind } = params
      if (kind === 'hibernating') sessionStore.setSelectedHibernatingSessionId(sessionId)
      else if (sessionStore.selectedSessionId !== sessionId) sessionStore.setSelectedSessionId(sessionId)
    })
    replaying = false
    // Docking the sidebar tool group (explorer / ports) at an edge would split
    // the space evenly; keep the width it had before the drag instead.
    let explorerWidth = EXPLORER_WIDTH
    const isSidebarGroup = (group: { panels: ReadonlyArray<{ id: string }> }) =>
      group.panels.length > 0 && group.panels.every((item) => isSidebarToolPanelId(item.id))
    api.onDidMovePanel(({ panel }) => {
      if (!isSidebarToolPanelId(panel.id) || !isSidebarGroup(panel.group)) return
      requestAnimationFrame(() => panel.group.api.setSize({ width: explorerWidth }))
    })
    api.onWillDragPanel((dragEvent) => {
      if (isSidebarToolPanelId(dragEvent.panel.id) && isSidebarGroup(dragEvent.panel.group)) {
        explorerWidth = dragEvent.panel.group.width
      }
      dragEvent.panel.api.updateParameters({ preview: false })
      const native = dragEvent.nativeEvent
      if ('dataTransfer' in native && native.dataTransfer) {
        setSessionDragImage(native.dataTransfer, dragEvent.panel.title ?? dragEvent.panel.id)
      }
    })
    // If a previously saved layout had Explorer and Ports in separate sidebar-only
    // columns, co-locate Ports into Explorer's tab group automatically.
    const restoredExplorer = api.getPanel(EXPLORER_PANEL_ID)
    const restoredPorts = api.getPanel(PORTS_PANEL_ID)
    if (
      restoredExplorer &&
      restoredPorts &&
      restoredExplorer.group.id !== restoredPorts.group.id &&
      isSidebarGroup(restoredPorts.group)
    ) {
      restoredPorts.api.moveTo({ group: restoredExplorer.group, position: 'center' })
    }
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
      addPanel(api, target, false, contentPosition(api))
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
    if (useWorkspaceStore.getState().bottomTerminalIds.includes(selectedPanelId)) return
    const panel = api.getPanel(selectedPanelId)
    if (panel) {
      if (api.activePanel?.id !== selectedPanelId) panel.api.setActive()
      return
    }
    if (previous && !targetFor(previous) && api.activePanel) {
      const activeParams = panelParams(api.activePanel)
      if (activeParams?.kind === 'live') {
        useSessionStore.getState().setSelectedSessionId(activeParams.sessionId)
      } else if (activeParams?.kind === 'hibernating') {
        useSessionStore.getState().setSelectedHibernatingSessionId(activeParams.sessionId)
      } else if (activeParams?.kind === 'chat') {
        useSessionStore.getState().setSelectedSessionId(null)
        useChatStore.getState().setSelectedChatId(activeParams.chatId)
      } else {
        useSessionStore.getState().setSelectedSessionId(null)
      }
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

  // Always keep Ports docked right next to Explorer in the same tab bar (like
  // VS Code's built-in Ports tab) so new ports never pop a separate sidebar.
  useEffect(() => {
    const api = apiRef.current
    if (!api || !ready) return
    const explorerPanel = api.getPanel(EXPLORER_PANEL_ID)
    if (!filePanelOpen) {
      if (explorerPanel) api.removePanel(explorerPanel)
      return
    }
    const previous = api.activePanel
    let explorer = explorerPanel
    if (!explorer) {
      const portsPanel = api.getPanel(PORTS_PANEL_ID)
      explorer = api.addPanel({
        id: EXPLORER_PANEL_ID,
        title: EXPLORER_PANEL_ID,
        component: 'explorer',
        tabComponent: 'explorer',
        params: { kind: 'explorer' },
        position: portsPanel
          ? { referencePanel: PORTS_PANEL_ID, direction: 'within' }
          : { direction: 'right' },
        initialWidth: EXPLORER_WIDTH,
      })
    }
    // Always show the Ports tab beside Explorer in the same tab group.
    if (!api.getPanel(PORTS_PANEL_ID)) {
      api.addPanel({
        id: PORTS_PANEL_ID,
        title: PORTS_PANEL_ID,
        component: 'ports',
        tabComponent: 'ports',
        params: { kind: 'ports' },
        position: { referencePanel: EXPLORER_PANEL_ID, direction: 'within' },
      })
      useWorkspaceStore.getState().setPortsPanelOpen(true)
      // Keep Explorer visible as the default tab when opening the file panel.
      explorer.api.setActive()
    }
    if (previous && previous.group.id !== explorer.group.id) {
      previous.api.setActive()
    }
  }, [filePanelOpen, ready])

  useEffect(() => {
    const api = apiRef.current
    if (!api || !ready) return
    const panel = api.getPanel(PORTS_PANEL_ID)
    if (!portsPanelOpen) {
      if (panel) api.removePanel(panel)
      return
    }
    if (panel) return
    const previous = api.activePanel
    const explorerPanel = api.getPanel(EXPLORER_PANEL_ID)
    const added = api.addPanel({
      id: PORTS_PANEL_ID,
      title: PORTS_PANEL_ID,
      component: 'ports',
      tabComponent: 'ports',
      params: { kind: 'ports' },
      position: explorerPanel
        ? { referencePanel: EXPLORER_PANEL_ID, direction: 'within' }
        : { direction: 'right' },
      initialWidth: EXPLORER_WIDTH,
    })
    added.api.setActive()
    if (previous && previous.group.id !== added.group.id) {
      previous.api.setActive()
    }
  }, [portsPanelOpen, ready])

  // Clicking the top-bar Ports button focuses the existing Ports tab in place.
  useEffect(() => {
    const api = apiRef.current
    if (!api || !ready || portsFocusNonce === 0) return
    const panel = api.getPanel(PORTS_PANEL_ID)
    if (panel) panel.api.setActive()
  }, [portsFocusNonce, ready])

  useEffect(() => {
    const api = apiRef.current
    if (!filePanelFocusRequest || !api || !ready) return
    useWorkspaceStore.getState().clearFilePanelFocusRequest()
    const previous = api.activePanel
    const explorer = api.getPanel(EXPLORER_PANEL_ID)
    explorer?.api.setActive()
    if (explorer && previous && previous.group.id !== explorer.group.id) previous.api.setActive()
  }, [filePanelFocusRequest, ready])

  useEffect(() => {
    const api = apiRef.current
    if (!previewRequest || !api || !ready) return
    useWorkspaceStore.getState().clearPreviewRequest()
    const { port, nextPath } = previewRequest
    const id = previewPanelId(port)
    const existing = api.getPanel(id)
    if (existing) {
      if (nextPath !== undefined) existing.api.updateParameters({ nextPath })
      existing.api.setActive()
      return
    }
    const activeGroup = contentGroup(api)
    api.addPanel<PreviewTabParams>({
      id,
      title: `:${port}`,
      component: 'preview',
      tabComponent: 'preview',
      params: { kind: 'preview', port, nextPath },
      position: activeGroup
        ? { referenceGroup: activeGroup, direction: 'right' }
        : contentPosition(api),
    })
  }, [previewRequest, ready])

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
    const group = contentGroup(api)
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
      position: contentPosition(api),
    })
    if (plan.replace) api.getPanel(plan.replace)?.api.close()
  }, [fileRequest, ready])

  useEffect(() => {
    const api = apiRef.current
    if (!chatRequest || !api || !ready) return
    useWorkspaceStore.getState().clearChatRequest()
    const { chatId, replaceNewSession } = chatRequest
    const id = chatPanelId(chatId)
    const page = replaceNewSession ? api.getPanel(NEW_SESSION_PANEL_ID) : undefined
    const existing = api.getPanel(id)
    if (existing) {
      existing.api.setActive()
      if (page) api.removePanel(page)
      return
    }
    const chat = useChatStore.getState().chats.find((c) => c.id === chatId)
    const group = contentGroup(api)
    const preview = group?.panels.find(
      (panel) => panelParams(panel)?.kind === 'chat' && panelParams(panel)?.preview
    )
    api.addPanel<ChatTabParams>({
      id,
      title: chat?.title || '新聊天',
      component: 'chat',
      tabComponent: 'chat',
      params: { kind: 'chat', chatId, preview: false },
      renderer: 'always',
      position: page
        ? { referenceGroup: page.group, direction: 'within', index: page.group.panels.indexOf(page) }
        : contentPosition(api),
    })
    if (preview) api.removePanel(preview)
    if (page) api.removePanel(page)
  }, [chatRequest, ready])

  useEffect(() => {
    const api = apiRef.current
    if (!newSessionRequest || !api || !ready) return
    useWorkspaceStore.getState().clearNewSessionRequest()
    const { cwd } = newSessionRequest
    const existing = api.getPanel(NEW_SESSION_PANEL_ID)
    if (!existing) {
      addNewSessionPanel(api, { cwd, preview: false })
      return
    }
    existing.api.updateParameters(cwd ? { cwd, preview: false } : { preview: false })
    const group = contentGroup(api)
    if (group && group.id !== existing.group.id) existing.api.moveTo({ group, position: 'center' })
    existing.api.setActive()
  }, [newSessionRequest, ready])

  // Runs after the selection effect above, so the terminal's tab is already in the group.
  const handledCloseNonce = useRef(newSessionCloseNonce)
  useEffect(() => {
    if (handledCloseNonce.current === newSessionCloseNonce) return
    handledCloseNonce.current = newSessionCloseNonce
    const page = apiRef.current?.getPanel(NEW_SESSION_PANEL_ID)
    if (page) apiRef.current?.removePanel(page)
  }, [newSessionCloseNonce])

  // The watermark only covers a workspace without any panel; with just the explorer
  // or ports open, the page takes the content area as a tab instead.
  useEffect(() => {
    const api = apiRef.current
    if (!api || !ready || api.panels.length === 0 || contentGroup(api)) return
    const sidebar = api.groups[0]
    addNewSessionPanel(api, { preview: true })
    sidebar?.api.setSize({ width: EXPLORER_WIDTH })
  }, [panes, ready])

  useEffect(() => {
    const api = apiRef.current
    if (!tabTerminalRequest || !api || !ready) return
    useWorkspaceStore.getState().clearTabTerminalRequest()
    const { sessionId } = tabTerminalRequest
    const existing = api.getPanel(sessionId)
    if (existing) {
      existing.api.updateParameters({ preview: false })
      existing.api.setActive()
      return
    }
    const target = targetFor(sessionId)
    if (!target || terminalCount(api) >= MAX_PANES) return
    addPanel(api, target, false, contentPosition(api))
  }, [tabTerminalRequest, ready, targetFor])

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
      const draggedChatId = parseChatPanelId(sessionId)
      if (draggedChatId) {
        const chat = useChatStore.getState().chats.find((c) => c.id === draggedChatId)
        api.addPanel<ChatTabParams>({
          id: sessionId,
          title: chat?.title || '新聊天',
          component: 'chat',
          tabComponent: 'chat',
          params: { kind: 'chat', chatId: draggedChatId, preview: false },
          renderer: 'always',
          position: isLayoutEdge ? { direction } : { referenceGroup: event.group!, direction },
        })
        return
      }
      const target = targetFor(sessionId)
      if (!target || terminalCount(api) >= MAX_PANES) return
      const workspace = useWorkspaceStore.getState()
      if (workspace.bottomTerminalIds.includes(sessionId)) {
        workspace.closeBottomTerminal(sessionId)
      }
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
          watermarkComponent={EmptyWorkspacePage}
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
