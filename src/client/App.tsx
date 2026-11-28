import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentSession, ServerMessage, Session, SessionKillSource } from '@shared/types'
import Header from './components/Header'
import SessionList from './components/SessionList'
import Terminal from './components/Terminal'
import NewSessionModal from './components/NewSessionModal'
import SettingsModal from './components/SettingsModal'
import MoveToSlotModal from './components/MoveToSlotModal'
import { getSelectedSlot } from './lib/workspaceSlot'
import { DEFAULT_SLOT_ID } from '@shared/slots'
import { ToastViewport } from './components/Toast'
import { useSessionStore } from './stores/sessionStore'
import {
  useSettingsStore,
  useSettingsHasHydrated,
  resolveSystemUserPathPreferences,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
} from './stores/settingsStore'
import { useThemeStore } from './stores/themeStore'
import { useWebSocket } from './hooks/useWebSocket'
import { invalidateSnapshotCache } from './hooks/useTerminal'
import { useVisualViewport } from './hooks/useVisualViewport'
import { useCloudSettings } from './hooks/useCloudSettings'
import { sortSessions } from './utils/sessions'
import { flushSync } from 'react-dom'
import { setClientLogLevel } from './utils/clientLog'
import { getEffectiveModifier, matchesModifier } from './utils/device'
import { playPermissionSound, playIdleSound, playFailureSound, primeAudio, needsUserGesture } from './utils/sound'
import { useWorkspaceStore } from './stores/workspaceStore'
import { useSystemMetricsStore } from './stores/systemMetricsStore'
import { LOCAL_HOST_ID, useHostMetricsStore } from './stores/hostMetricsStore'
import { isIOSDevice } from './utils/device'
import type { QuickReplyAction } from '@shared/quickReply'
import { useIsMobileLayout } from './hooks/useMobileLayout'
import WorkspaceTopBar from './components/WorkspaceTopBar'
import { SidebarFooter, SidebarNav } from './components/SidebarNav'
import UploadTray from './components/UploadTray'
import BoardView from './components/BoardView'
import TerminalWorkspace, { CLOSE_ACTIVE_TAB_EVENT } from './components/TerminalWorkspace'
import { hibernatingPanelId } from './components/workspaceContext'
import MobileBoard from './components/MobileBoard'
import {
  configureNativeCompletionNotifications,
  sendCompletionNotification,
} from './utils/completionNotification'
import { useAppTranslation } from './i18n/useAppTranslation'

// The explorer (tree library and file icons) loads the first time the panel opens.
const FileExplorerPanel = lazy(() => import('./components/FileExplorerPanel'))

interface ServerInfo {
  port: number
  tailscaleIp: string | null
  protocol: string
}

function filterAgentSessions(
  sessions: AgentSession[],
  projectFilters: string[],
  hostFilters: string[]
) {
  let next = sessions
  if (projectFilters.length > 0) {
    next = next.filter((session) => projectFilters.includes(session.projectPath))
  }
  if (hostFilters.length > 0) {
    next = next.filter((session) => hostFilters.includes(session.host ?? ''))
  }
  return next
}

interface AppProps {
  authUsername?: string
  onSignOut?: () => void
  systemUsers?: string[]
  systemUser?: string
  onSystemUserChange?: (username: string) => void
  /** Display name of the workspace slot this tab works in. */
  slotName?: string
  onSwitchSlot?: () => void
}

const COLLAPSED_SIDEBAR_WIDTH = 64

export default function App({
  authUsername,
  onSignOut,
  systemUsers = [],
  systemUser,
  onSystemUserChange,
  slotName,
  onSwitchSlot,
}: AppProps = {}) {
  const { t } = useAppTranslation()
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [newSessionInitialHost, setNewSessionInitialHost] = useState<string | undefined>(undefined)
  const [newSessionInitialPath, setNewSessionInitialPath] = useState<string | undefined>(undefined)
  const [newSessionInitialCommand, setNewSessionInitialCommand] = useState<string | undefined>(undefined)
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)
  const [moveSlotSessionId, setMoveSlotSessionId] = useState<string | null>(null)
  const [serverError, setServerError] = useState<string | null>(null)
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null)
  const [pendingHibernatingSession, setPendingHibernatingSession] =
    useState<AgentSession | null>(null)

  const sessions = useSessionStore((state) => state.sessions)
  const agentSessions = useSessionStore((state) => state.agentSessions)
  const agentSessionsEpoch = useSessionStore((state) => state.agentSessionsEpoch)
  const selectedSessionId = useSessionStore(
    (state) => state.selectedSessionId
  )
  const selectedHibernatingSessionId = useSessionStore(
    (state) => state.selectedHibernatingSessionId
  )
  const setSessions = useSessionStore((state) => state.setSessions)
  const setAgentSessions = useSessionStore((state) => state.setAgentSessions)
  const setActiveAgentSessions = useSessionStore(
    (state) => state.setActiveAgentSessions
  )
  const setHostStatuses = useSessionStore((state) => state.setHostStatuses)
  const updateSession = useSessionStore((state) => state.updateSession)
  const setSelectedSessionId = useSessionStore(
    (state) => state.setSelectedSessionId
  )
  const setSelectedHibernatingSessionId = useSessionStore(
    (state) => state.setSelectedHibernatingSessionId
  )
  const hasLoaded = useSessionStore((state) => state.hasLoaded)
  const connectionStatus = useSessionStore(
    (state) => state.connectionStatus
  )
  const connectionError = useSessionStore((state) => state.connectionError)
  const clearExitingSession = useSessionStore((state) => state.clearExitingSession)
  const markSessionExiting = useSessionStore((state) => state.markSessionExiting)
  const setRemoteAllowControl = useSessionStore((state) => state.setRemoteAllowControl)
  const setRemoteAllowAttach = useSessionStore((state) => state.setRemoteAllowAttach)
  const setHostLabel = useSessionStore((state) => state.setHostLabel)
  const setPreferWindowName = useSessionStore((state) => state.setPreferWindowName)
  const hostStatuses = useSessionStore((state) => state.hostStatuses)
  const remoteAllowControl = useSessionStore((state) => state.remoteAllowControl)
  const hostLabel = useSessionStore((state) => state.hostLabel)

  const theme = useThemeStore((state) => state.theme)
  const settingsHydrated = useSettingsHasHydrated()
  const cloudSettingsStatus = useCloudSettings({
    authUsername,
    systemUser,
    enabled: settingsHydrated,
  })
  const legacyDefaultProjectDir = useSettingsStore(
    (state) => state.defaultProjectDir
  )
  const commandPresets = useSettingsStore((state) => state.commandPresets)
  const defaultPresetId = useSettingsStore((state) => state.defaultPresetId)
  const legacyLastProjectPath = useSettingsStore((state) => state.lastProjectPath)
  const legacyRecentPaths = useSettingsStore((state) => state.recentPaths)
  const systemUserPaths = useSettingsStore((state) => state.systemUserPaths)
  const setSystemUserLastProjectPath = useSettingsStore(
    (state) => state.setSystemUserLastProjectPath
  )
  const addSystemUserRecentPath = useSettingsStore(
    (state) => state.addSystemUserRecentPath
  )
  const systemUserPathPreferences = useMemo(
    () => resolveSystemUserPathPreferences(systemUserPaths, systemUser, {
      defaultProjectDir: legacyDefaultProjectDir,
      lastProjectPath: legacyLastProjectPath,
      recentPaths: legacyRecentPaths,
    }),
    [
      legacyDefaultProjectDir,
      legacyLastProjectPath,
      legacyRecentPaths,
      systemUser,
      systemUserPaths,
    ]
  )
  const defaultProjectDir = systemUserPathPreferences.defaultProjectDir
  const lastProjectPath = systemUserPathPreferences.lastProjectPath
  const shortcutModifier = useSettingsStore((state) => state.shortcutModifier)
  const sidebarWidth = useSettingsStore((state) => state.sidebarWidth)
  const setSidebarWidth = useSettingsStore((state) => state.setSidebarWidth)
  const projectFilters = useSettingsStore((state) => state.projectFilters)
  const hostFilters = useSettingsStore((state) => state.hostFilters)
  const soundOnPermission = useSettingsStore((state) => state.soundOnPermission)
  const soundOnIdle = useSettingsStore((state) => state.soundOnIdle)
  const notifyOnCompletion = useSettingsStore((state) => state.notifyOnCompletion)

  useEffect(() => {
    if (!settingsHydrated) return
    const configured = configureNativeCompletionNotifications(
      notifyOnCompletion,
      systemUser || ''
    )
    return () => {
      if (configured) {
        configureNativeCompletionNotifications(false, systemUser || '')
      }
    }
  }, [notifyOnCompletion, settingsHydrated, systemUser])

  // The server decides when to notify (finished turn from the agent log, or a
  // new input request); pane status changes alone are too noisy.
  const notifyAgentEvent = useCallback((event: Extract<ServerMessage, { type: 'agent-notification' }>) => {
    const fallback = event.kind === 'permission'
      ? t('settings.permissionFallback')
      : t('settings.completionFallback')
    const session = useSessionStore.getState().sessions.find((s) => s.id === event.sessionId)
    void sendCompletionNotification({
      sessionId: event.sessionId,
      systemUser: session?.systemUser || event.systemUser || systemUser || '',
      title: event.title,
      body: session?.activitySummary?.trim() || event.body || fallback,
    })
  }, [systemUser, t])

  const connectionEpoch = useSessionStore((state) => state.connectionEpoch)
  const { sendMessage, subscribe, getConnectionEpoch } = useWebSocket()

  // Handle mobile keyboard viewport adjustments
  useVisualViewport()

  // Prime audio on user interaction. Persistent listener (not once) because Safari
  // suspends AudioContext after sleep/wake and needs a fresh gesture to resume.
  useEffect(() => {
    if (typeof document === 'undefined') return
    if (!soundOnPermission && !soundOnIdle) return

    let primed = false
    const unlockAudio = () => {
      // After initial prime, only re-prime when wake detection flags it
      if (primed && !needsUserGesture()) return
      primed = true
      void primeAudio()
    }

    document.addEventListener('click', unlockAudio, { passive: true })
    document.addEventListener('keydown', unlockAudio, { passive: true })
    document.addEventListener('touchstart', unlockAudio, { passive: true })

    return () => {
      document.removeEventListener('click', unlockAudio)
      document.removeEventListener('keydown', unlockAudio)
      document.removeEventListener('touchstart', unlockAudio)
    }
  }, [soundOnPermission, soundOnIdle])

  // A task that finished while the tab was hidden counts as read once the
  // user is back on that session
  useEffect(() => {
    if (typeof document === 'undefined') return
    const markSelectedRead = () => {
      if (document.visibilityState !== 'visible') return
      const { selectedSessionId, markSessionRead } = useSessionStore.getState()
      markSessionRead(selectedSessionId)
    }
    document.addEventListener('visibilitychange', markSelectedRead)
    return () => document.removeEventListener('visibilitychange', markSelectedRead)
  }, [])

  // Sidebar resize handling
  const isResizing = useRef(false)
  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    isResizing.current = true
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }, [])

  useEffect(() => {
    // Guard for SSR/test environments where document.addEventListener may not exist
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
      return
    }

    const handleMouseMove = (e: MouseEvent) => {
      if (!isResizing.current) return
      const newWidth = e.clientX
      setSidebarWidth(
        Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, newWidth))
      )
    }

    const handleMouseUp = () => {
      if (isResizing.current) {
        isResizing.current = false
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }
    }

    document.addEventListener('mousemove', handleMouseMove)
    document.addEventListener('mouseup', handleMouseUp)

    return () => {
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
    }
  }, [setSidebarWidth])

  useEffect(() => {
    const unsubscribe = subscribe((message: ServerMessage) => {
      if (message.type === 'terminal-output') {
        return
      }

      if (message.type === 'sessions') {
        const currentSessions = useSessionStore.getState().sessions

        // Discard pending kills from a previous connection — the first
        // snapshot after reconnect is authoritative.  Uses getConnectionEpoch()
        // (reads manager directly) instead of a render-dependent ref so the
        // check is correct even if this message arrives before React re-renders.
        if (pendingKills.current.size > 0) {
          const currentEpoch = getConnectionEpoch()
          for (const [id, entry] of pendingKills.current) {
            if (entry.epoch !== currentEpoch) {
              pendingKills.current.delete(id)
            }
          }
        }

        // Filter out sessions with pending kills so stale refresh snapshots
        // don't re-add optimistically removed sessions (causes multi-second
        // delay before the session card finally disappears).
        // Note: we intentionally do NOT clear pendingKills here — only
        // kill-failed clears entries (for rollback).  Entries persist until
        // reconnect (epoch mismatch) so stale async refreshes can't
        // resurrect the killed session even after session-removed arrives.
        const nextSessions = pendingKills.current.size > 0
          ? message.sessions.filter((session) => !pendingKills.current.has(session.id))
          : message.sessions

        const {
          selectedSessionId: previousSelectedSessionId,
          selectedHibernatingSessionId: previousSelectedHibernatingSessionId,
        } = useSessionStore.getState()
        const removedSelectedAgentSessionId =
          previousSelectedSessionId !== null &&
          previousSelectedHibernatingSessionId === null &&
          !nextSessions.some((session) => session.id === previousSelectedSessionId)
            ? currentSessions.find((session) => session.id === previousSelectedSessionId)?.agentSessionId?.trim() ?? null
            : null

        if (removedSelectedAgentSessionId) {
          // Another client hibernates the live session before the hibernating bucket updates.
          pendingHibernateSelectionRef.current = removedSelectedAgentSessionId
        }

        setSessions(nextSessions)

        const pendingWakeSelectionId = pendingWakeSelectionRef.current
        const {
          selectedSessionId: currentSelectedSessionId,
          selectedHibernatingSessionId: currentSelectedHibernatingSessionId,
        } = useSessionStore.getState()
        const { projectFilters, hostFilters } = useSettingsStore.getState()
        if (
          pendingWakeSelectionId &&
          currentSelectedSessionId === null &&
          currentSelectedHibernatingSessionId === null
        ) {
          const matchingSession = nextSessions.find((session) => {
            if (session.agentSessionId?.trim() !== pendingWakeSelectionId) {
              return false
            }
            if (
              projectFilters.length > 0 &&
              !projectFilters.includes(session.projectPath)
            ) {
              return false
            }
            if (
              hostFilters.length > 0 &&
              !hostFilters.includes(session.host ?? '')
            ) {
              return false
            }
            return true
          })
          if (matchingSession) {
            pendingWakeSelectionRef.current = null
            setSelectedSessionId(matchingSession.id)
          }
        }
      }
      if (message.type === 'host-status') {
        setHostStatuses(message.hosts)
      }
      if (message.type === 'server-config') {
        setRemoteAllowControl(message.remoteAllowControl)
        setRemoteAllowAttach(message.remoteAllowAttach)
        setHostLabel(message.hostLabel)
        setPreferWindowName(message.preferWindowName)
        if (message.clientLogLevel) {
          setClientLogLevel(message.clientLogLevel)
        }
      }
      if (message.type === 'session-update') {
        updateSession(message.session)
      }
      if (message.type === 'agent-notification') {
        // Sounds follow the same server events as notifications: a finished
        // turn from the agent log or a new input request, not status flips
        const { soundOnPermission, soundOnIdle, notifyOnCompletion } = useSettingsStore.getState()
        if (message.kind === 'permission' && soundOnPermission) void playPermissionSound()
        if (message.kind === 'completion' && soundOnIdle) void playIdleSound()
        if (notifyOnCompletion) notifyAgentEvent(message)
        return
      }
      if (message.type === 'session-created') {
        // Add session to list immediately (don't wait for async refresh)
        const currentSessions = useSessionStore.getState().sessions
        if (!currentSessions.some((s) => s.id === message.session.id)) {
          setSessions([message.session, ...currentSessions])
        }
        setSelectedSessionId(message.session.id)
        if (
          !message.session.remote ||
          (message.session.systemUser && message.session.systemUser === systemUser)
        ) {
          addSystemUserRecentPath(systemUser, message.session.projectPath)
        }

        // Auto-add to filter if filters are active and project isn't included
        const { projectFilters, setProjectFilters } = useSettingsStore.getState()
        if (projectFilters.length > 0 && !projectFilters.includes(message.session.projectPath)) {
          setProjectFilters([...projectFilters, message.session.projectPath])
        }
      }
      if (message.type === 'session-removed') {
        // Do NOT clear pendingKills here — stale async refreshes (e.g. the
        // periodic 2s refresh) can arrive AFTER session-removed and re-add
        // the killed window if the tmux process hasn't fully exited yet.
        // Keeping the entry in pendingKills filters
        // those stale broadcasts.  Cleanup happens on reconnect (epoch mismatch)
        // or kill-failed (rollback).
        invalidateSnapshotCache(message.sessionId)
        const currentSessions = useSessionStore.getState().sessions
        const nextSessions = currentSessions.filter(
          (session) => session.id !== message.sessionId
        )
        if (nextSessions.length !== currentSessions.length) {
          setSessions(nextSessions)
        }
      }
      if (message.type === 'monitor-hosts') {
        useHostMetricsStore.getState().setHosts(message.hosts)
      }
      if (message.type === 'host-metrics') {
        useHostMetricsStore.getState().apply(message.hostId, message.metrics)
      }
      if (message.type === 'system-metrics') {
        useHostMetricsStore.getState().apply(LOCAL_HOST_ID, message.metrics)
        useSystemMetricsStore.getState().apply(message.metrics)
      }
      if (message.type === 'agent-sessions') {
        const active = Array.isArray(message.active) ? message.active : []
        const hibernating = Array.isArray(message.hibernating) ? message.hibernating : []
        const history = Array.isArray(message.history) ? message.history : []
        const { selectedHibernatingSessionId: currentSelectedHibernatingSessionId } =
          useSessionStore.getState()
        const pendingHibernateSelectionId = pendingHibernateSelectionRef.current
        if (
          currentSelectedHibernatingSessionId &&
          !hibernating.some(
            (session) => session.sessionId === currentSelectedHibernatingSessionId
          )
        ) {
          pendingWakeSelectionRef.current = currentSelectedHibernatingSessionId
        }
        setAgentSessions(active, hibernating, history)
        setPendingHibernatingSession((current) =>
          current &&
          hibernating.some((session) => session.sessionId === current.sessionId)
            ? null
            : current
        )
        if (
          pendingHibernateSelectionId &&
          hibernating.some((session) => session.sessionId === pendingHibernateSelectionId)
        ) {
          pendingHibernateSelectionRef.current = null
          setSelectedHibernatingSessionId(pendingHibernateSelectionId)
        } else if (pendingHibernateSelectionId) {
          pendingHibernateSelectionRef.current = null
        }
      }
      if (message.type === 'agent-sessions-active') {
        setActiveAgentSessions(Array.isArray(message.active) ? message.active : [])
      }
      if (message.type === 'session-orphaned') {
        // When a session is superseded by slug (plan→execute transition),
        // don't remove the card — session-activated will update it in place.
        if (!message.supersededBy) {
          const currentSessions = useSessionStore.getState().sessions
          const nextSessions = currentSessions.filter(
            (session) => session.agentSessionId?.trim() !== message.session.sessionId
          )
          if (nextSessions.length !== currentSessions.length) {
            setSessions(nextSessions)
          }
        }
      }
      if (message.type === 'session-activated') {
        // Update the session card's agent metadata in place (e.g., after slug supersede
        // or orphan rematch). Merges onto existing card — no-op if no card matches.
        const existing = useSessionStore.getState().sessions.find(
          (s) => s.tmuxWindow === message.window
        )
        if (existing) {
          updateSession({
            ...existing,
            agentSessionId: message.session.sessionId,
            agentSessionName: message.session.displayName,
            logFilePath: message.session.logFilePath,
            isPinned: message.session.isPinned,
            lastUserMessage: message.session.lastUserMessage ?? existing.lastUserMessage,
          })
        }
      }
      if (message.type === 'session-wake-result') {
        if (message.ok && message.session) {
          setPendingHibernatingSession((current) =>
            current?.sessionId === message.sessionId ? null : current
          )
          // Add woken session to list immediately
          const currentSessions = useSessionStore.getState().sessions
          if (!currentSessions.some((s) => s.id === message.session!.id)) {
            setSessions([message.session, ...currentSessions])
          }
          setSelectedSessionId(message.session.id)
        } else if (!message.ok) {
          setServerError(`${message.error?.code}: ${message.error?.message}`)
          window.setTimeout(() => setServerError(null), 6000)
        }
      }
      if (message.type === 'session-hibernate-result') {
        if (message.ok) {
          if (message.session) {
            setPendingHibernatingSession(message.session)
          }
          setSelectedHibernatingSessionId(message.sessionId)
        } else {
          setServerError(message.error ?? 'Failed to hibernate session')
          window.setTimeout(() => setServerError(null), 6000)
        }
      }
      if (message.type === 'terminal-error') {
        if (!message.sessionId || message.sessionId === selectedSessionId) {
          setServerError(`${message.code}: ${message.message}`)
          window.setTimeout(() => setServerError(null), 6000)
        }
      }
      if (message.type === 'terminal-ready') {
        if (message.sessionId === selectedSessionId) {
          setServerError(null)
        }
      }
      if (message.type === 'error') {
        setServerError(message.message)
        window.setTimeout(() => setServerError(null), 6000)
      }
      if (message.type === 'kill-failed') {
        // Restore optimistically removed session from pending-kill snapshot
        // (not exitingSessions, which may have been cleared by animation timer)
        const pending = pendingKills.current.get(message.sessionId)
        if (pending) {
          const currentSessions = useSessionStore.getState().sessions
          // Guard: a `sessions` broadcast may have re-added the session already
          if (!currentSessions.some(s => s.id === message.sessionId)) {
            setSessions([pending.session, ...currentSessions])
          }
          if (pending.wasSelected) {
            setSelectedSessionId(message.sessionId)
          }
          pendingKills.current.delete(message.sessionId)
        }
        clearExitingSession(message.sessionId)
        setServerError(message.message)
        window.setTimeout(() => setServerError(null), 6000)
      }
      if (message.type === 'session-move-to-history-result') {
        if (!message.ok && message.error) {
          setServerError(message.error)
          window.setTimeout(() => setServerError(null), 6000)
        }
      }
    })

    return () => { unsubscribe() }
  }, [
    selectedSessionId,
    selectedHibernatingSessionId,
    addSystemUserRecentPath,
    clearExitingSession,
    sendMessage,
    setSelectedSessionId,
    setSelectedHibernatingSessionId,
    setPendingHibernatingSession,
    setSessions,
    setAgentSessions,
    setActiveAgentSessions,
    setHostStatuses,
    setRemoteAllowControl,
    setRemoteAllowAttach,
    setHostLabel,
    setPreferWindowName,
    notifyAgentEvent,
    subscribe,
    systemUser,
    updateSession,
  ])

  const selectedSession = useMemo(() => {
    return (
      sessions.find((session) => session.id === selectedSessionId) || null
    )
  }, [selectedSessionId, sessions])
  const activeAgentSessions = agentSessions.active ?? []
  const hibernatingAgentSessions = agentSessions.hibernating ?? []
  const historyAgentSessions = agentSessions.history ?? []
  const filteredHibernatingSessions = useMemo(
    () => filterAgentSessions(hibernatingAgentSessions, projectFilters, hostFilters),
    [hibernatingAgentSessions, projectFilters, hostFilters]
  )
  const selectedHibernatingSession = useMemo(() => {
    return (
      filteredHibernatingSessions.find(
        (session) => session.sessionId === selectedHibernatingSessionId
      ) ||
      (pendingHibernatingSession?.sessionId === selectedHibernatingSessionId
        ? pendingHibernatingSession
        : null)
    )
  }, [
    filteredHibernatingSessions,
    pendingHibernatingSession,
    selectedHibernatingSessionId,
  ])

  // Track last viewed project path
  useEffect(() => {
    if (
      selectedSession?.projectPath &&
      selectedSession.systemUser === systemUser
    ) {
      setSystemUserLastProjectPath(systemUser, selectedSession.projectPath)
    }
  }, [
    selectedSession?.projectPath,
    selectedSession?.remote,
    selectedSession?.systemUser,
    setSystemUserLastProjectPath,
    systemUser,
  ])

  const sessionSortMode = useSettingsStore((state) => state.sessionSortMode)
  const sessionSortDirection = useSettingsStore(
    (state) => state.sessionSortDirection
  )
  const manualSessionOrder = useSettingsStore(
    (state) => state.manualSessionOrder
  )

  const sortedSessions = useMemo(
    () =>
      sortSessions(sessions, {
        mode: sessionSortMode,
        direction: sessionSortDirection,
        manualOrder: manualSessionOrder,
      }),
    [sessions, sessionSortMode, sessionSortDirection, manualSessionOrder]
  )

  // Apply filters to sorted sessions for keyboard navigation
  const filteredSortedSessions = useMemo(() => {
    let next = sortedSessions
    if (projectFilters.length > 0) {
      next = next.filter((session) => projectFilters.includes(session.projectPath))
    }
    if (hostFilters.length > 0) {
      next = next.filter((session) => hostFilters.includes(session.host ?? ''))
    }
    return next
  }, [sortedSessions, projectFilters, hostFilters])

  const lastSelectedHibernatingSessionIdRef = useRef<string | null>(
    selectedHibernatingSessionId
  )
  const pendingHibernateSelectionRef = useRef<string | null>(null)
  const pendingWakeSelectionRef = useRef<string | null>(null)
  const lastConnectionEpochRef = useRef(connectionEpoch)

  const selectFirstVisibleTarget = useCallback(() => {
    if (filteredSortedSessions.length > 0) {
      setSelectedSessionId(filteredSortedSessions[0].id)
      return true
    }
    if (filteredHibernatingSessions.length > 0) {
      setSelectedHibernatingSessionId(filteredHibernatingSessions[0].sessionId)
      return true
    }
    return false
  }, [
    filteredSortedSessions,
    filteredHibernatingSessions,
    setSelectedSessionId,
    setSelectedHibernatingSessionId,
  ])

  useEffect(() => {
    const previousHibernatingSelectionId = lastSelectedHibernatingSessionIdRef.current

    if (
      previousHibernatingSelectionId &&
      selectedHibernatingSessionId === null &&
      !hibernatingAgentSessions.some(
        (session) => session.sessionId === previousHibernatingSelectionId
      )
    ) {
      pendingWakeSelectionRef.current = previousHibernatingSelectionId
    } else if (selectedHibernatingSessionId !== null) {
      pendingWakeSelectionRef.current = null
    }

    lastSelectedHibernatingSessionIdRef.current = selectedHibernatingSessionId
  }, [hibernatingAgentSessions, selectedHibernatingSessionId])

  useEffect(() => {
    if (!pendingHibernatingSession) return
    if (selectedHibernatingSessionId === pendingHibernatingSession.sessionId) return
    setPendingHibernatingSession(null)
  }, [pendingHibernatingSession, selectedHibernatingSessionId])

  useEffect(() => {
    if (lastConnectionEpochRef.current === connectionEpoch) {
      return
    }

    lastConnectionEpochRef.current = connectionEpoch
    pendingHibernateSelectionRef.current = null
    pendingWakeSelectionRef.current = null
    setPendingHibernatingSession(null)
  }, [connectionEpoch])

  // Auto-select first visible session when current selection is filtered out
  useEffect(() => {
    if (!hasLoaded) return
    if (selectedHibernatingSessionId) return
    if (!selectedSessionId) return
    if (filteredSortedSessions.some((session) => session.id === selectedSessionId)) {
      return
    }
    if (selectFirstVisibleTarget()) return
    setSelectedSessionId(null)
  }, [
    hasLoaded,
    selectedSessionId,
    selectedHibernatingSessionId,
    selectFirstVisibleTarget,
    setSelectedSessionId,
  ])

  useEffect(() => {
    if (!selectedHibernatingSessionId) return
    if (pendingHibernatingSession?.sessionId === selectedHibernatingSessionId) {
      return
    }
    if (agentSessionsEpoch !== connectionEpoch) {
      return
    }
    if (
      filteredHibernatingSessions.some(
        (session) => session.sessionId === selectedHibernatingSessionId
      )
    ) {
      return
    }

    const matchingLiveSession = filteredSortedSessions.find(
      (session) => session.agentSessionId?.trim() === selectedHibernatingSessionId
    )
    if (matchingLiveSession) {
      setSelectedSessionId(matchingLiveSession.id)
      return
    }

    if (selectFirstVisibleTarget()) return
    setSelectedHibernatingSessionId(null)
  }, [
    filteredHibernatingSessions,
    filteredSortedSessions,
    agentSessionsEpoch,
    pendingHibernatingSession,
    selectedHibernatingSessionId,
    selectFirstVisibleTarget,
    setSelectedSessionId,
    setSelectedHibernatingSessionId,
    connectionEpoch,
  ])

  useEffect(() => {
    const pendingWakeSelectionId = pendingWakeSelectionRef.current
    if (!pendingWakeSelectionId) return
    if (selectedHibernatingSessionId !== null) {
      pendingWakeSelectionRef.current = null
      return
    }

    const matchingLiveSession = filteredSortedSessions.find(
      (session) => session.agentSessionId?.trim() === pendingWakeSelectionId
    )
    if (matchingLiveSession) {
      pendingWakeSelectionRef.current = null
      setSelectedSessionId(matchingLiveSession.id)
      return
    }

    if (selectedSessionId !== null) {
      pendingWakeSelectionRef.current = null
      return
    }

    if (selectFirstVisibleTarget()) {
      pendingWakeSelectionRef.current = null
    }
  }, [
    filteredSortedSessions,
    selectedSessionId,
    selectedHibernatingSessionId,
    selectFirstVisibleTarget,
    setSelectedSessionId,
  ])

  // Auto-select first session on mobile when sessions load
  useEffect(() => {
    const isMobile = window.matchMedia('(max-width: 767px)').matches
    if (
      isMobile &&
      hasLoaded &&
      selectedSessionId === null &&
      selectedHibernatingSessionId === null &&
      (filteredSortedSessions.length > 0 || filteredHibernatingSessions.length > 0)
    ) {
      selectFirstVisibleTarget()
    }
  }, [
    filteredHibernatingSessions.length,
    filteredSortedSessions.length,
    hasLoaded,
    selectFirstVisibleTarget,
    selectedSessionId,
    selectedHibernatingSessionId,
  ])

  // Pending kills: snapshot + selection state for rollback on kill-failed.
  // Separate from exitingSessions (which gets cleaned up by animation timers).
  // Each entry stores the connectionEpoch at which the kill was issued so stale
  // entries from a previous connection can be discarded on reconnect.
  const pendingKills = useRef<Map<string, { session: Session; wasSelected: boolean; epoch: number }>>(new Map())

  const handleKillSession = useCallback((
    sessionId: string,
    source: SessionKillSource = 'unknown',
  ) => {
    invalidateSnapshotCache(sessionId)
    // Snapshot session and selection state before removal for kill-failed rollback
    const { sessions: currentSessions, selectedSessionId: currentSelected } = useSessionStore.getState()
    const session = currentSessions.find(s => s.id === sessionId)
    if (session) {
      pendingKills.current.set(sessionId, {
        session,
        wasSelected: currentSelected === sessionId,
        epoch: getConnectionEpoch(),
      })
    }
    // Force synchronous DOM update so the session card disappears immediately,
    // even if the browser's main thread is busy with WebSocket messages or
    // xterm.js rendering. Without flushSync, React 18 may defer the paint.
    flushSync(() => {
      markSessionExiting(sessionId)
      setSessions(currentSessions.filter(s => s.id !== sessionId))
    })
    sendMessage({ type: 'session-kill', sessionId, source })
  }, [markSessionExiting, setSessions, sendMessage])

  useEffect(() => {
    const effectiveModifier = getEffectiveModifier(shortcutModifier)

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return

      // Use event.code for consistent detection across browsers
      // (event.key fails in Chrome/Arc on macOS due to Option dead keys)
      const code = event.code
      const isShortcut = matchesModifier(event, effectiveModifier)

      // Bracket navigation: [mod]+[ / ]
      // When only hibernating sessions are visible, fall back to navigating
      // within the hibernating bucket so the keyboard shortcut keeps working.
      if (isShortcut && (code === 'BracketLeft' || code === 'BracketRight')) {
        event.preventDefault()
        const delta = code === 'BracketLeft' ? -1 : 1
        const activeNav = filteredSortedSessions
        if (activeNav.length === 0) {
          const hibernatingNav = filteredHibernatingSessions
          if (hibernatingNav.length === 0) return
          const currentIndex = hibernatingNav.findIndex(
            s => s.sessionId === selectedHibernatingSessionId
          )
          if (currentIndex === -1) {
            setSelectedHibernatingSessionId(hibernatingNav[0].sessionId)
            return
          }
          const newIndex =
            (currentIndex + delta + hibernatingNav.length) % hibernatingNav.length
          setSelectedHibernatingSessionId(hibernatingNav[newIndex].sessionId)
          return
        }
        const currentIndex = activeNav.findIndex(s => s.id === selectedSessionId)
        if (currentIndex === -1) {
          setSelectedSessionId(activeNav[0].id)
          return
        }
        const newIndex = (currentIndex + delta + activeNav.length) % activeNav.length
        setSelectedSessionId(activeNav[newIndex].id)
        return
      }

      // Direct navigation: [mod]+1..9 selects the corresponding visible
      // session. As with bracket navigation, use hibernating sessions only
      // when there are no visible live sessions. Invalid indices remain
      // unhandled so the browser/terminal keeps the key event.
      if (isShortcut && /^Digit[1-9]$/.test(code)) {
        const index = Number(code.slice('Digit'.length)) - 1
        if (filteredSortedSessions.length > 0) {
          const target = filteredSortedSessions[index]
          if (!target) return
          event.preventDefault()
          setSelectedSessionId(target.id)
          return
        }

        const target = filteredHibernatingSessions[index]
        if (!target) return
        event.preventDefault()
        setSelectedHibernatingSessionId(target.sessionId)
        return
      }

      // Workspace views: [mod]+B / M. Digits already select sessions.
      const workspaceShortcut = { KeyB: 'board', KeyM: 'terminal' } as const
      if (isShortcut && code in workspaceShortcut) {
        event.preventDefault()
        useWorkspaceStore.getState().setView(workspaceShortcut[code as keyof typeof workspaceShortcut])
        return
      }

      // Close tab: [mod]+D. Browsers reserve the W combinations.
      if (isShortcut && code === 'KeyD') {
        event.preventDefault()
        window.dispatchEvent(new Event(CLOSE_ACTIVE_TAB_EVENT))
        return
      }

      // New session: [mod]+N
      if (isShortcut && code === 'KeyN') {
        event.preventDefault()
        if (!isModalOpen && settingsHydrated) {
          setIsModalOpen(true)
        }
        return
      }

      // Kill session: [mod]+X
      if (isShortcut && code === 'KeyX') {
        event.preventDefault()
        if (selectedSessionId && !isModalOpen) {
          handleKillSession(selectedSessionId, 'keyboard_shortcut')
        }
        return
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    isModalOpen,
    selectedSessionId,
    selectedHibernatingSessionId,
    setSelectedSessionId,
    setSelectedHibernatingSessionId,
    filteredSortedSessions,
    filteredHibernatingSessions,
    handleKillSession,
    shortcutModifier,
    settingsHydrated,
  ])

  const handleNewSession = (): boolean => {
    if (!settingsHydrated) return false
    setNewSessionInitialHost(undefined)
    setNewSessionInitialPath(undefined)
    setNewSessionInitialCommand(undefined)
    setIsModalOpen(true)
    return true
  }
  const handleOpenSettings = () => setIsSettingsOpen(true)

  const handleCreateSession = (
    projectPath: string,
    name?: string,
    command?: string,
    host?: string
  ) => {
    sendMessage({
      type: 'session-create',
      projectPath,
      name,
      command,
      host,
    })
    if (!host) setSystemUserLastProjectPath(systemUser, projectPath)
  }

  const handleResumeSession = (sessionId: string) => {
    sendMessage({ type: 'session-wake', sessionId })
  }

  const handleHibernateSession = useCallback((sessionId: string) => {
    sendMessage({ type: 'session-hibernate', sessionId })
  }, [sendMessage])

  const handleRenameSession = (sessionId: string, newName: string) => {
    sendMessage({ type: 'session-rename', sessionId, newName })
  }

  const handleDuplicateSession = useCallback((sessionId: string) => {
    const session = sessions.find((s) => s.id === sessionId)
    if (!session) return
    const isRoutedSystemUserSession = Boolean(
      session.remote &&
      session.systemUser &&
      session.systemUser === systemUser &&
      session.host === hostLabel
    )
    sendMessage({
      type: 'session-create',
      projectPath: session.projectPath,
      command: session.command || undefined,
      host: session.remote && session.host && !isRoutedSystemUserSession
        ? session.host
        : undefined,
    })
  }, [hostLabel, sessions, sendMessage, systemUser])

  const handleMoveToSlot = useCallback((sessionId: string) => {
    setMoveSlotSessionId(sessionId)
  }, [])
  const moveSlotSession = moveSlotSessionId
    ? sessions.find((session) => session.id === moveSlotSessionId)
    : undefined

  const handleMoveToHistory = useCallback((sessionId: string) => {
    sendMessage({ type: 'session-move-to-history', sessionId })
  }, [sendMessage])

  // Apply theme to document
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
  }, [theme])

  // Fetch server info (including Tailscale IP) on mount
  useEffect(() => {
    fetch('/api/server-info')
      .then((res) => res.json())
      .then((info: ServerInfo) => setServerInfo(info))
      .catch(() => {})
  }, [])

  const isMobile = useIsMobileLayout()
  const workspaceView = useWorkspaceStore((state) => state.view)
  const sidebarCollapsed = useWorkspaceStore((state) => state.sidebarCollapsed)
  const filePanelOpen = useWorkspaceStore((state) => state.filePanelOpen)
  // iPads keep the classic terminal for its touch key strip.
  const usesClassicTerminal = isMobile || isIOSDevice()
  const filePanelSession = selectedSession
  const mobileBoardOpen = useWorkspaceStore((state) => state.mobileBoardOpen)
  const setMobileBoardOpen = useWorkspaceStore((state) => state.setMobileBoardOpen)

  // Selecting a session opens or focuses its tab in the terminal workspace.
  const openSession = useCallback((sessionId: string) => {
    const workspace = useWorkspaceStore.getState()
    if (workspace.panes.includes(sessionId)) workspace.requestFlash(sessionId)
    setSelectedSessionId(sessionId)
    workspace.setView('terminal')
  }, [setSelectedSessionId])

  const openHibernatingSession = useCallback((sessionId: string) => {
    const workspace = useWorkspaceStore.getState()
    const panelId = hibernatingPanelId(sessionId)
    if (workspace.panes.includes(panelId)) workspace.requestFlash(panelId)
    setSelectedHibernatingSessionId(sessionId)
    workspace.setView('terminal')
  }, [setSelectedHibernatingSessionId])

  const handleQuickReply = useCallback((sessionId: string, action: QuickReplyAction) => {
    sendMessage({ type: 'session-quick-reply', sessionId, action })
  }, [sendMessage])

  useEffect(() => {
    if (!hasLoaded || connectionStatus !== 'connected') return
    useWorkspaceStore.getState().pruneSessions(new Set([
      ...sessions.map((session) => session.id),
      ...hibernatingAgentSessions.map((session) => hibernatingPanelId(session.sessionId)),
    ]))
  }, [sessions, hibernatingAgentSessions, hasLoaded, connectionStatus])

  const previousConnectionRef = useRef(connectionStatus)
  useEffect(() => {
    const wasConnected = previousConnectionRef.current === 'connected'
    previousConnectionRef.current = connectionStatus
    if (wasConnected && connectionStatus !== 'connected' && useSettingsStore.getState().soundOnFailure) {
      void playFailureSound()
    }
  }, [connectionStatus])

  const remoteHostStatuses = useMemo(() => {
    if (!hostLabel) return hostStatuses
    return hostStatuses.filter((hostStatus) => hostStatus.host !== hostLabel)
  }, [hostStatuses, hostLabel])

  return (
    <div className="flex h-full min-w-0 overflow-hidden">
      {/* Left column: header + sidebar - always hidden on mobile (drawer handles it) */}
      <div
        className="hidden h-full flex-col border-r border-border bg-sidebar md:flex md:shrink-0"
        style={{ width: sidebarCollapsed ? COLLAPSED_SIDEBAR_WIDTH : sidebarWidth }}
      >
        {!sidebarCollapsed && <Header
          connectionStatus={connectionStatus}
          onNewSession={handleNewSession}
          onOpenSettings={handleOpenSettings}
          tailscaleIp={serverInfo?.tailscaleIp ?? null}
          authUsername={authUsername}
          systemUser={systemUser}
          slotName={slotName}
          onSwitchSlot={onSwitchSlot}
          onSignOut={onSignOut}
          hideNewSession
          hideSettings
        />}
        <SidebarNav shortcutsEnabled={!isMobile && !isModalOpen && !isSettingsOpen} />
        {sidebarCollapsed ? <div className="flex-1" /> : <SessionList
          variant="sidebar"
          sessions={sessions}
          activeAgentSessions={activeAgentSessions}
          hibernatingSessions={hibernatingAgentSessions}
          historySessions={historyAgentSessions}
          selectedSessionId={selectedSessionId}
          selectedHibernatingSessionId={selectedHibernatingSessionId}
          onSelect={openSession}
          onSelectHibernating={openHibernatingSession}
          onRename={handleRenameSession}
          onResume={handleResumeSession}
          onHibernate={handleHibernateSession}
          onKill={handleKillSession}
          onDuplicate={handleDuplicateSession}
          onMoveToSlot={systemUser ? handleMoveToSlot : undefined}
          onMoveToHistory={handleMoveToHistory}
          onNewSession={handleNewSession}
          loading={!hasLoaded}
          error={connectionError || serverError}
        />}
        <SidebarFooter onOpenSettings={handleOpenSettings} onNewSession={handleNewSession} />
      </div>

      {/* Sidebar resize handle */}
      <div
        className={`${sidebarCollapsed ? 'hidden' : 'hidden md:block'} w-1 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-white/10 active:bg-white/20`}
        onMouseDown={handleResizeStart}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <WorkspaceTopBar
          sessions={filteredSortedSessions}
          selectedSessionId={selectedSessionId}
          onOpen={openSession}
        />
        <div className="flex min-h-0 min-w-0 flex-1">
          {/* Desktop board and grid replace the terminal; its socket must detach
              so one tmux window is never resized by two clients. */}
          {(isMobile || (usesClassicTerminal && workspaceView === 'terminal')) && (
          <Terminal
            session={selectedSession}
            sessions={filteredSortedSessions}
            hibernatingSession={selectedHibernatingSession}
            activeAgentSessions={activeAgentSessions}
            hibernatingSessions={hibernatingAgentSessions}
            connectionStatus={connectionStatus}
            connectionEpoch={connectionEpoch}
            sendMessage={sendMessage}
            subscribe={subscribe}
            onClose={() => setSelectedSessionId(null)}
            onSelectSession={setSelectedSessionId}
            onSelectHibernatingSession={setSelectedHibernatingSessionId}
            onNewSession={handleNewSession}
            onKillSession={handleKillSession}
            onRenameSession={handleRenameSession}
            onOpenSettings={handleOpenSettings}
            authUsername={authUsername}
            systemUser={systemUser}
            onSignOut={onSignOut}
            slotName={slotName}
            onSwitchSlot={onSwitchSlot}
            onMoveToSlot={systemUser ? handleMoveToSlot : undefined}
            onResumeSession={handleResumeSession}
            onHibernateSession={handleHibernateSession}
            onMoveToHistory={handleMoveToHistory}
            historySessions={historyAgentSessions}
            loading={!hasLoaded}
            error={connectionError || serverError}
          />
          )}
          {!isMobile && workspaceView === 'board' && (
            <BoardView sessions={filteredSortedSessions} onOpen={openSession} onQuickReply={handleQuickReply} sendMessage={sendMessage} subscribe={subscribe} />
          )}
          {!usesClassicTerminal && workspaceView === 'terminal' && (
            <TerminalWorkspace
              sessions={filteredSortedSessions}
              hibernatingSessions={hibernatingAgentSessions}
              selectedSessionId={selectedSessionId}
              selectedHibernatingSessionId={selectedHibernatingSessionId}
              systemUser={systemUser || ''}
              onRename={handleRenameSession}
              onHibernate={handleHibernateSession}
              onKill={handleKillSession}
              onResume={handleResumeSession}
              onMoveToHistory={handleMoveToHistory}
              onNewSession={handleNewSession}
            />
          )}
          {!usesClassicTerminal && filePanelOpen && filePanelSession && workspaceView === 'terminal' && (
            <Suspense fallback={<aside className="w-72 shrink-0 border-l border-border bg-sidebar" />}>
              <FileExplorerPanel
                session={filePanelSession}
                systemUser={filePanelSession.systemUser || systemUser || ''}
                onClose={() => useWorkspaceStore.getState().toggleFilePanel()}
              />
            </Suspense>
          )}
        </div>
      </div>

      {isMobile && mobileBoardOpen && (
        <MobileBoard
          sessions={filteredSortedSessions}
          onClose={() => setMobileBoardOpen(false)}
          onOpen={(sessionId) => {
            setSelectedSessionId(sessionId)
            setMobileBoardOpen(false)
          }}
          onQuickReply={handleQuickReply}
        />
      )}

      <NewSessionModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onCreate={handleCreateSession}
        defaultProjectDir={defaultProjectDir}
        commandPresets={commandPresets}
        defaultPresetId={defaultPresetId}
        lastProjectPath={lastProjectPath}
        activeProjectPath={
          selectedSession &&
          !selectedSession.remote &&
          selectedSession.systemUser === systemUser
            ? selectedSession.projectPath
            : undefined
        }
        remoteHosts={remoteHostStatuses}
        remoteAllowControl={remoteAllowControl}
        initialHost={newSessionInitialHost}
        initialPath={newSessionInitialPath}
        initialCommand={newSessionInitialCommand}
      />

      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        authUsername={authUsername}
        cloudSettingsStatus={cloudSettingsStatus}
        systemUsers={systemUsers}
        systemUser={systemUser}
        onSystemUserChange={onSystemUserChange}
        slotName={slotName}
        onSwitchSlot={onSwitchSlot}
      />

      {moveSlotSession && systemUser && (
        <MoveToSlotModal
          systemUser={systemUser}
          currentSlotId={getSelectedSlot() ?? DEFAULT_SLOT_ID}
          sessionName={moveSlotSession.agentSessionName || moveSlotSession.name}
          onMove={(slot) => {
            sendMessage({ type: 'session-move-slot', sessionId: moveSlotSession.id, slot })
            if (selectedSessionId === moveSlotSession.id) setSelectedSessionId(null)
            setMoveSlotSessionId(null)
          }}
          onClose={() => setMoveSlotSessionId(null)}
        />
      )}

      <UploadTray />
      <ToastViewport />
    </div>
  )
}
