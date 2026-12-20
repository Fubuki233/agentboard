import { useState, useRef, useEffect, useCallback, useMemo, forwardRef, type DragEvent } from 'react'
import { motion, AnimatePresence, useReducedMotion } from 'motion/react'
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { HandIcon, XCloseIcon } from '@untitledui-icons/react/line'
import Copy01Icon from '@untitledui-icons/react/line/esm/Copy01Icon'
import File06Icon from '@untitledui-icons/react/line/esm/File06Icon'
import ChevronDownIcon from '@untitledui-icons/react/line/esm/ChevronDownIcon'
import ChevronRightIcon from '@untitledui-icons/react/line/esm/ChevronRightIcon'
import Edit05Icon from '@untitledui-icons/react/line/esm/Edit05Icon'
import ArchiveIcon from '@untitledui-icons/react/line/esm/ArchiveIcon'
import PlusIcon from '@untitledui-icons/react/line/esm/PlusIcon'
import SwitchHorizontal01Icon from '@untitledui-icons/react/line/esm/SwitchHorizontal01Icon'
import type { AgentSession, Session, SessionKillSource } from '@shared/types'
import {
  getAgentHistory,
  getSessionOrderKey,
  getUniqueHosts,
  getUniqueProjects,
  sortSessions,
} from '../utils/sessions'
import { formatRelativeTime } from '../utils/time'
import { getPathLeaf, getSessionDisplayName } from '../utils/sessionLabel'
import { getBoardColumn, groupSessionsByProject } from '../lib/sessionBoard'
import { startSessionDrag } from '../lib/sessionDrag'
import { useWorkspaceStore } from '../stores/workspaceStore'
import StatusGlyph from './StatusGlyph'
import { getSessionIdShort } from '../utils/sessionId'
import { copyText } from '../utils/copyText'
import { composeSortableTransform } from '../utils/sortableTransform'
import { useSettingsStore } from '../stores/settingsStore'
import { useSessionStore } from '../stores/sessionStore'
import {
  getSystemUserKey,
  normalizeSessionSidebarPreferences,
  useSessionSidebarStore,
} from '../stores/sessionSidebarStore'
import { isIOSDevice } from '../utils/device'
import { moveWithinVisible } from '../lib/sessionOrder'
import { useCounterBump } from '../hooks/useCounterBump'
import { useExitCleanup } from '../hooks/useExitCleanup'
import AgentIcon from './AgentIcon'
import HistorySessionItem from './HistorySessionItem'
import ProjectBadge from './ProjectBadge'
import HostBadge from './HostBadge'
import HostFilterDropdown from './HostFilterDropdown'
import ProjectFilterDropdown from './ProjectFilterDropdown'
import SessionPreviewModal from './SessionPreviewModal'
import HibernatingSessionItem from './HibernatingSessionItem'
import { useAppTranslation } from '../i18n/useAppTranslation'

interface SessionListProps {
  sessions: Session[]
  activeAgentSessions?: AgentSession[]
  hibernatingSessions?: AgentSession[]
  historySessions?: AgentSession[]
  selectedSessionId: string | null
  selectedHibernatingSessionId?: string | null
  loading: boolean
  error: string | null
  onSelect: (sessionId: string) => void
  onSelectHibernating?: (sessionId: string) => void
  onRename: (sessionId: string, newName: string) => void
  onResume?: (sessionId: string) => void
  onHibernate?: (sessionId: string) => void
  onKill?: (sessionId: string, source?: SessionKillSource) => void
  onDuplicate?: (sessionId: string) => void
  onSwitchToAcp?: (sessionId: string) => void
  /** Open the "move to workspace slot" chooser for a running session. */
  onMoveToSlot?: (sessionId: string) => void
  onMoveToHistory?: (sessionId: string) => void
  onNewSession?: () => void
  /** Desktop sidebar: grouped by project with one-line rows. */
  variant?: 'sidebar' | 'drawer'
  /** Render inside an outer scroll container without creating a nested vertical scroller. */
  embedded?: boolean
  /** Disable dnd-kit row drag listeners (e.g. inside mobile touch drawer so touch scroll is never hijacked). */
  disableDrag?: boolean
}

/** Status pill classes for the time/activity badge */
const statusPillClass: Record<Session['status'], string> = {
  working: 'bg-green-500/20 text-green-600',
  waiting: 'bg-zinc-500/20 text-zinc-400',
  permission: 'bg-amber-500/20 text-amber-600',
  unknown: 'bg-zinc-500/20 text-zinc-400',
}

function useTimestampRefresh() {
  const [, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 30000)
    return () => clearInterval(id)
  }, [])
}

export default function SessionList({
  sessions,
  activeAgentSessions = [],
  hibernatingSessions = [],
  historySessions = [],
  selectedSessionId,
  selectedHibernatingSessionId = null,
  loading,
  error,
  onSelect,
  onSelectHibernating,
  onRename,
  onResume,
  onHibernate,
  onKill,
  onDuplicate,
  onSwitchToAcp,
  onMoveToSlot,
  onMoveToHistory,
  onNewSession,
  variant = 'drawer',
  embedded = false,
  disableDrag = false,
}: SessionListProps) {
  const { t } = useAppTranslation()
  const isSidebar = variant === 'sidebar'
  const [searchQuery, setSearchQuery] = useState('')
  const workspaceView = useWorkspaceStore((state) => state.view)
  const gridPanes = useWorkspaceStore((state) => state.panes)
  // Native drag and dnd-kit sorting cannot share a row, so sorting pauses here.
  const terminalDrag = isSidebar && workspaceView === 'terminal' && !isIOSDevice()
  useTimestampRefresh()
  const isSafari = useMemo(() => {
    if (typeof navigator === 'undefined') return false
    return /^((?!chrome|android).)*safari/i.test(navigator.userAgent)
  }, [])
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null)
  const showHistory = useSettingsStore((state) => state.historySessionsExpanded)
  const setShowHistory = useSettingsStore((state) => state.setHistorySessionsExpanded)
  const showHibernating = useSettingsStore((state) => state.hibernatingSessionsExpanded)
  const setShowHibernating = useSettingsStore((state) => state.setHibernatingSessionsExpanded)
  const [previewSession, setPreviewSession] = useState<AgentSession | null>(null)
  const [historyLimit, setHistoryLimit] = useState(20)
  const prefersReducedMotion = useReducedMotion()
  const useSafariLayoutFallback = isSafari && !prefersReducedMotion
  const dormantSessions = useMemo(
    () => [...hibernatingSessions, ...historySessions],
    [hibernatingSessions, historySessions]
  )
  const agentHistory = useMemo(
    () => getAgentHistory(activeAgentSessions, hibernatingSessions, historySessions),
    [activeAgentSessions, hibernatingSessions, historySessions]
  )

  // Reset pagination when history panel is collapsed
  useEffect(() => {
    if (!showHistory) {
      setHistoryLimit(20)
    }
  }, [showHistory])

  // Animation sequencing constants (in ms)
  const EXIT_DURATION = 200

  // Counter bump animations
  const [activeCounterBump, clearActiveCounterBump] = useCounterBump(
    sessions.length,
    EXIT_DURATION
  )
  const [historyCounterBump, clearHistoryCounterBump] = useCounterBump(
    agentHistory.length,
    EXIT_DURATION,
    true
  )

  // Track newly added sessions for entry animations
  const prevActiveIdsRef = useRef<Set<string>>(new Set(sessions.map((s) => s.id)))
  const prevDormantIdsForActiveRef = useRef<Set<string>>(
    new Set(
      [...hibernatingSessions, ...historySessions].map((session) => session.sessionId)
    )
  )
  const [newlyActiveIds, setNewlyActiveIds] = useState<Set<string>>(new Set())

  // Detect newly active sessions
  useEffect(() => {
    const currentIds = new Set(sessions.map((s) => s.id))
    const currentDormantIds = new Set(
      [...hibernatingSessions, ...historySessions].map((session) => session.sessionId)
    )
    const newIds = new Set<string>()
    for (const id of currentIds) {
      if (!prevActiveIdsRef.current.has(id)) {
        newIds.add(id)
      }
    }
    for (const session of sessions) {
      const agentId = session.agentSessionId?.trim()
      if (
        agentId &&
        prevDormantIdsForActiveRef.current.has(agentId) &&
        !currentDormantIds.has(agentId)
      ) {
        newIds.add(session.id)
      }
    }
    prevActiveIdsRef.current = currentIds
    prevDormantIdsForActiveRef.current = currentDormantIds

    if (newIds.size > 0) {
      setNewlyActiveIds(newIds)
    }
  }, [sessions, hibernatingSessions, historySessions])

  // Auto-clear newlyActiveIds after delay (separate effect to avoid timer bugs)
  useEffect(() => {
    if (newlyActiveIds.size === 0) return
    const timer = setTimeout(() => setNewlyActiveIds(new Set()), 500)
    return () => clearTimeout(timer)
  }, [newlyActiveIds])

  const sessionSortMode = useSettingsStore((state) => state.sessionSortMode)
  const setSessionSortMode = useSettingsStore((state) => state.setSessionSortMode)
  const sessionSortDirection = useSettingsStore(
    (state) => state.sessionSortDirection
  )
  const manualSessionOrder = useSettingsStore((state) => state.manualSessionOrder)
  const setManualSessionOrder = useSettingsStore((state) => state.setManualSessionOrder)
  const showProjectName = useSettingsStore((state) => state.showProjectName)
  const showLastUserMessage = useSettingsStore(
    (state) => state.showLastUserMessage
  )
  const showSessionIdPrefix = useSettingsStore(
    (state) => state.showSessionIdPrefix
  )
  const projectFilters = useSettingsStore((state) => state.projectFilters)
  const setProjectFilters = useSettingsStore((state) => state.setProjectFilters)
  const hostFilters = useSettingsStore((state) => state.hostFilters)
  const setHostFilters = useSettingsStore((state) => state.setHostFilters)
  const selectedSystemUser = useSettingsStore((state) => state.selectedSystemUser)
  const preferencesBySystemUser = useSessionSidebarStore(
    (state) => state.preferencesBySystemUser
  )
  const togglePinnedSession = useSessionSidebarStore(
    (state) => state.togglePinnedSession
  )
  const setSessionHidden = useSessionSidebarStore(
    (state) => state.setSessionHidden
  )
  const setHiddenExpanded = useSessionSidebarStore(
    (state) => state.setHiddenExpanded
  )
  const pruneMissingSessions = useSessionSidebarStore(
    (state) => state.pruneMissingSessions
  )
  const sidebarPreferences = useMemo(
    () => normalizeSessionSidebarPreferences(
      preferencesBySystemUser[getSystemUserKey(selectedSystemUser)]
    ),
    [preferencesBySystemUser, selectedSystemUser]
  )
  const pinnedSessionIds = useMemo(
    () => new Set(sidebarPreferences.pinnedSessionIds),
    [sidebarPreferences.pinnedSessionIds]
  )
  const hiddenSessionIds = useMemo(
    () => new Set(sidebarPreferences.hiddenSessionIds),
    [sidebarPreferences.hiddenSessionIds]
  )

  // Get exiting sessions from store (for kill-failed rollback only)
  const exitingSessions = useSessionStore((state) => state.exitingSessions)
  const clearExitingSession = useSessionStore((state) => state.clearExitingSession)
  const hostStatuses = useSessionStore((state) => state.hostStatuses)
  const remoteAllowControl = useSessionStore((state) => state.remoteAllowControl)

  // Clean up exiting session state after animations
  useExitCleanup(sessions, exitingSessions, clearExitingSession, EXIT_DURATION)

  useEffect(() => {
    if (loading) return
    pruneMissingSessions(selectedSystemUser, sessions.map((session) => session.id))
  }, [loading, pruneMissingSessions, selectedSystemUser, sessions])


  // Clean up manualSessionOrder when sessions are removed
  useEffect(() => {
    if (manualSessionOrder.length === 0) return
    // Both lists arrive after the first render, and in separate messages. Pruning
    // against a list that has not loaded yet would erase the saved order.
    if (sessions.length === 0 || dormantSessions.length === 0) return
    const currentIds = new Set<string>()
    for (const session of sessions) {
      currentIds.add(getSessionOrderKey(session))
      currentIds.add(session.id)
    }
    for (const session of dormantSessions) {
      currentIds.add(session.sessionId)
    }
    const validOrder = manualSessionOrder.filter((id) => currentIds.has(id))
    if (validOrder.length !== manualSessionOrder.length) {
      setManualSessionOrder(validOrder)
    }
  }, [sessions, dormantSessions, manualSessionOrder, setManualSessionOrder])

  const sortedActive = useMemo(
    () =>
      sortSessions(sessions, {
        mode: sessionSortMode,
        direction: sessionSortDirection,
        manualOrder: manualSessionOrder,
      }),
    [sessions, sessionSortMode, sessionSortDirection, manualSessionOrder]
  )

  // Don't add exiting sessions back to the list - let AnimatePresence handle
  // the exit animation naturally. This prevents the 250ms delay before animation starts.
  const sortedSessions = useMemo(
    () => [
      ...sortedActive.filter((session) => pinnedSessionIds.has(session.id)),
      ...sortedActive.filter((session) => !pinnedSessionIds.has(session.id)),
    ],
    [pinnedSessionIds, sortedActive]
  )

  const uniqueProjects = useMemo(
    () => getUniqueProjects(sessions, dormantSessions),
    [sessions, dormantSessions]
  )

  const uniqueHosts = useMemo(() => {
    const sessionHosts = getUniqueHosts(sessions, dormantSessions)
    const statusHosts = hostStatuses.map((status) => status.host)
    const seen = new Set<string>()
    const merged: string[] = []

    for (const host of statusHosts) {
      if (!host || seen.has(host)) continue
      seen.add(host)
      merged.push(host)
    }

    for (const host of sessionHosts) {
      if (!host || seen.has(host)) continue
      seen.add(host)
      merged.push(host)
    }

    return merged
  }, [sessions, dormantSessions, hostStatuses])

  // Auto-show host info when multiple hosts are present
  const showHostInfo = useMemo(() => uniqueHosts.length > 1, [uniqueHosts])

  const filteredAllSessions = useMemo(() => {
    let next = sortedSessions
    if (projectFilters.length > 0) {
      next = next.filter((session) => projectFilters.includes(session.projectPath))
    }
    if (hostFilters.length > 0) {
      next = next.filter((session) => hostFilters.includes(session.host ?? ''))
    }
    return next
  }, [sortedSessions, projectFilters, hostFilters])

  const filteredSessions = useMemo(
    () => {
      const query = searchQuery.trim().toLowerCase()
      return filteredAllSessions.filter((session) => {
        if (hiddenSessionIds.has(session.id)) return false
        if (!query) return true
        return [session.agentSessionName, session.name, session.projectPath, session.lastUserMessage]
          .some((value) => value?.toLowerCase().includes(query))
      })
    },
    [filteredAllSessions, hiddenSessionIds, searchQuery]
  )

  const displaySessions = useMemo(
    () => (isSidebar ? groupSessionsByProject(filteredSessions).flatMap((group) => group.sessions) : filteredSessions),
    [filteredSessions, isSidebar]
  )

  const filteredHiddenSessions = useMemo(
    () => filteredAllSessions.filter((session) => hiddenSessionIds.has(session.id)),
    [filteredAllSessions, hiddenSessionIds]
  )

  const filterKey = useMemo(
    () => {
      const projectKey = projectFilters.length === 0 ? 'all-projects' : projectFilters.join('|')
      const hostKey = hostFilters.length === 0 ? 'all-hosts' : hostFilters.join('|')
      return `${projectKey}::${hostKey}`
    },
    [projectFilters, hostFilters]
  )

  // Track sessions that became visible due to filter changes (for entry animation)
  const prevFilteredIdsRef = useRef<Set<string>>(new Set(filteredSessions.map((s) => s.id)))
  const [newlyFilteredInIds, setNewlyFilteredInIds] = useState<Set<string>>(new Set())

  // Detect sessions that became visible due to filter changes
  useEffect(() => {
    const currentFilteredIds = new Set(filteredSessions.map((s) => s.id))
    const newlyVisible = new Set<string>()

    // Find sessions that are now visible but weren't before
    for (const id of currentFilteredIds) {
      if (!prevFilteredIdsRef.current.has(id)) {
        // Only mark as "newly filtered in" if the session already existed (wasn't truly new)
        // This distinguishes filter changes from actual new sessions
        if (!newlyActiveIds.has(id)) {
          newlyVisible.add(id)
        }
      }
    }

    prevFilteredIdsRef.current = currentFilteredIds

    if (newlyVisible.size > 0) {
      setNewlyFilteredInIds(newlyVisible)
    }
  }, [filteredSessions, newlyActiveIds])

  // Auto-clear newlyFilteredInIds after delay (separate effect to avoid timer bugs)
  useEffect(() => {
    if (newlyFilteredInIds.size === 0) return
    const timer = setTimeout(() => setNewlyFilteredInIds(new Set()), 500)
    return () => clearTimeout(timer)
  }, [newlyFilteredInIds])

  const filteredHibernatingSessions = useMemo(() => {
    let next = hibernatingSessions
    if (projectFilters.length > 0) {
      next = next.filter((session) => projectFilters.includes(session.projectPath))
    }
    if (hostFilters.length > 0) {
      next = next.filter((session) => hostFilters.includes(session.host ?? ''))
    }
    return next
  }, [hibernatingSessions, projectFilters, hostFilters])

  const filteredHistorySessions = useMemo(() => {
    let next = agentHistory
    if (projectFilters.length > 0) {
      next = next.filter((session) => projectFilters.includes(session.projectPath))
    }
    if (hostFilters.length > 0) {
      next = next.filter((session) => hostFilters.includes(session.host ?? ''))
    }
    return next
  }, [agentHistory, projectFilters, hostFilters])

  const hiddenPermissionCount = useMemo(() => {
    if (projectFilters.length === 0) return 0
    const filterSet = new Set(projectFilters)
    return sessions.filter(
      (session) =>
        !filterSet.has(session.projectPath) && session.status === 'permission'
    ).length
  }, [sessions, projectFilters])

  useEffect(() => {
    // Skip cleanup when no projects loaded yet (would clear persisted filters on initial load)
    if (projectFilters.length === 0 || uniqueProjects.length === 0) return
    const validProjects = new Set(uniqueProjects)
    const nextFilters = projectFilters.filter((project) => validProjects.has(project))
    if (nextFilters.length !== projectFilters.length) {
      setProjectFilters(nextFilters)
    }
  }, [projectFilters, uniqueProjects, setProjectFilters])

  useEffect(() => {
    if (hostFilters.length === 0 || uniqueHosts.length === 0) return
    const validHosts = new Set(uniqueHosts)
    const nextFilters = hostFilters.filter((host) => validHosts.has(host))
    if (nextFilters.length !== hostFilters.length) {
      setHostFilters(nextFilters)
    }
  }, [hostFilters, uniqueHosts, setHostFilters])

  // Drag-and-drop setup
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8, // Require 8px movement to start drag (prevents accidental drags)
      },
    })
  )

  // Track active drag state for drop indicator
  const [activeId, setActiveId] = useState<string | null>(null)
  const [overId, setOverId] = useState<string | null>(null)

  const handleDragStart = useCallback((event: DragStartEvent) => {
    setActiveId(event.active.id as string)
  }, [])

  const handleDragOver = useCallback((event: DragOverEvent) => {
    setOverId(event.over?.id as string | null)
  }, [])

  const reorderSessions = useCallback(
    (fromId: string, toId: string) => {
      if (fromId === toId) return
      const fromIndex = filteredSessions.findIndex((s) => s.id === fromId)
      const toIndex = filteredSessions.findIndex((s) => s.id === toId)
      if (fromIndex === -1 || toIndex === -1) return
      const newOrder = moveWithinVisible(
        sortedSessions.map((s) => getSessionOrderKey(s)),
        filteredSessions.map((s) => getSessionOrderKey(s)),
        fromIndex,
        toIndex
      )

      // Switch to manual mode and update order
      if (sessionSortMode !== 'manual') {
        setSessionSortMode('manual')
      }
      setManualSessionOrder(newOrder)
    },
    [
      filteredSessions,
      sortedSessions,
      sessionSortMode,
      setSessionSortMode,
      setManualSessionOrder,
    ]
  )

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event
      setActiveId(null)
      setOverId(null)
      if (over) reorderSessions(active.id as string, over.id as string)
    },
    [reorderSessions]
  )

  // Beside the terminals a row is dragged natively so it can also reach a pane, which
  // dnd-kit cannot do. The same drag reorders the list when it is dropped on a row.
  const nativeDragId = useRef<string | null>(null)
  const reorderRef = useRef(reorderSessions)
  reorderRef.current = reorderSessions
  const nativeSort = useMemo<NativeSort>(() => {
    const clear = () => {
      nativeDragId.current = null
      setActiveId(null)
      setOverId(null)
    }
    return {
      start: (sessionId) => {
        nativeDragId.current = sessionId
        setActiveId(sessionId)
      },
      over: (event, sessionId) => {
        if (!nativeDragId.current) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        setOverId(sessionId)
      },
      drop: (event, sessionId) => {
        const fromId = nativeDragId.current
        if (!fromId) return
        event.preventDefault()
        clear()
        reorderRef.current(fromId, sessionId)
      },
      leave: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOverId(null)
      },
      end: clear,
    }
  }, [])

  const handleDragCancel = useCallback(() => {
    setActiveId(null)
    setOverId(null)
  }, [])

  useEffect(() => {
    if (!activeId && !overId) return
    const currentIds = new Set(filteredSessions.map((s) => s.id))
    if (activeId && !currentIds.has(activeId)) {
      setActiveId(null)
    }
    if (overId && !currentIds.has(overId)) {
      setOverId(null)
    }
  }, [filteredSessions, activeId, overId])

  const handleRename = (sessionId: string, newName: string) => {
    onRename(sessionId, newName)
    setEditingSessionId(null)
  }

  const renderFilters = (compact: boolean) => (
    <>
      {showHostInfo && (
        <HostFilterDropdown
          hosts={uniqueHosts}
          selectedHosts={hostFilters}
          onSelect={setHostFilters}
          statuses={hostStatuses}
          compact={compact}
        />
      )}
      <ProjectFilterDropdown
        projects={uniqueProjects}
        selectedProjects={projectFilters}
        onSelect={setProjectFilters}
        hasHiddenPermissions={hiddenPermissionCount > 0}
        compact={compact}
      />
    </>
  )

  return (
    <aside
      className={
        embedded
          ? `flex flex-col ${isSidebar ? 'bg-sidebar' : 'bg-transparent'}`
          : `flex min-h-0 flex-1 flex-col border-r border-border ${isSidebar ? 'bg-sidebar' : 'bg-elevated'}`
      }
    >
      {isSidebar && (
        <div className="flex shrink-0 items-center gap-1.5 px-3 pt-3">
          <input
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder={t('workspace.search')}
            aria-label={t('workspace.search')}
            className="min-w-0 flex-1 rounded-lg border-0 bg-surface px-2.5 py-1.5 text-xs text-primary outline-none placeholder:text-muted focus:ring-1 focus:ring-accent"
          />
          {renderFilters(true)}
        </div>
      )}
      {error && (
        <div className="shrink-0 border-b border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
          {error}
        </div>
      )}

      <div className={embedded ? '' : 'mobile-scroll-y min-h-0 flex-1 overflow-y-auto'}>
        {!isSidebar && (
          <div
            className={
              embedded
                ? 'flex h-10 items-center justify-start gap-2 border-b border-border/60 px-2'
                : 'sticky top-0 z-10 flex h-10 items-center justify-start gap-2 border-b border-border bg-elevated px-3'
            }
          >
            {renderFilters(false)}
          </div>
        )}
        {loading ? (
          <div className="space-y-1 p-2">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="h-14 animate-pulse rounded bg-surface"
              />
            ))}
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between px-3 py-2 text-xs font-medium uppercase tracking-wider text-muted">
              <span>{t('session.active')}</span>
              <div className="flex items-center gap-2">
                {filteredSessions.length === 0 && onNewSession && (
                  <button
                    type="button"
                    onClick={onNewSession}
                    className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium normal-case tracking-normal text-accent hover:bg-hover"
                    title={t('session.startNew')}
                  >
                    <PlusIcon className="h-3.5 w-3.5" />
                    {t('header.newSession')}
                  </button>
                )}
                <motion.span
                  className="w-8 text-right text-xs"
                  animate={activeCounterBump && !prefersReducedMotion ? { scale: [1, 1.3, 1] } : {}}
                  transition={{ duration: 0.3 }}
                  onAnimationComplete={clearActiveCounterBump}
                >
                  {filteredSessions.length}
                </motion.span>
              </div>
            </div>
            {filteredSessions.length > 0 && (
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragStart={handleDragStart}
                onDragOver={handleDragOver}
                onDragEnd={handleDragEnd}
                onDragCancel={handleDragCancel}
              >
                <SortableContext
                  items={displaySessions.map((s) => s.id)}
                  strategy={verticalListSortingStrategy}
                >
                  <div key={filterKey} onDragLeave={terminalDrag ? nativeSort.leave : undefined}>
                    {/* sync (not popLayout): without per-row layout animation,
                        popLayout would overlap an exiting row with the sibling
                        snapping into its place */}
                    <AnimatePresence initial={false} mode="sync">
                      {displaySessions.map((session, index) => {
                        const isTrulyNew = newlyActiveIds.has(session.id)
                        const isFilteredIn = newlyFilteredInIds.has(session.id)
                        const isRemote = session.remote === true
                        const isManaged = session.source === 'managed'
                        const canControl = !isRemote || (remoteAllowControl && isManaged)
                        const canHibernate = Boolean(
                          onHibernate &&
                          !isRemote &&
                          isManaged &&
                          session.agentSessionId?.trim()
                        )
                        // Calculate drop indicator position
                        const activeIndex = activeId
                          ? displaySessions.findIndex((s) => s.id === activeId)
                          : -1
                        const isOver = overId === session.id && activeId !== session.id
                        const showDropIndicator = isOver ? (activeIndex > index ? 'above' : 'below') : null
                        // Show bounce for both new and filter-in, but delay only for truly new
                        const isNew = isTrulyNew || isFilteredIn
                        return (
                          <SortableSessionItem
                            key={session.id}
                            session={session}
                            compact={isSidebar}
                            terminalDrag={terminalDrag}
                            disableDrag={disableDrag}
                            nativeSort={nativeSort}
                            inGrid={isSidebar && gridPanes.includes(session.id)}
                            groupLabel={
                              isSidebar && displaySessions[index - 1]?.projectPath !== session.projectPath
                                ? getPathLeaf(session.projectPath) ?? session.projectPath
                                : undefined
                            }
                            isNew={isNew}
                            exitDuration={EXIT_DURATION}
                            prefersReducedMotion={prefersReducedMotion}
                            useSafariLayoutFallback={useSafariLayoutFallback}
                            isSelected={session.id === selectedSessionId}
                            isEditing={session.id === editingSessionId}
                            isPinned={pinnedSessionIds.has(session.id)}
                            isHidden={false}
                            showSessionIdPrefix={showSessionIdPrefix}
                            showProjectName={showProjectName}
                            showLastUserMessage={showLastUserMessage}
                            showHostInfo={showHostInfo}
                            dropIndicator={showDropIndicator}
                            onSelect={() => onSelect(session.id)}
                            onPin={isSidebar ? () => useWorkspaceStore.getState().requestPin(session.id) : undefined}
                            onStartEdit={canControl ? () => setEditingSessionId(session.id) : undefined}
                            onCancelEdit={() => setEditingSessionId(null)}
                            onRename={(newName) => handleRename(session.id, newName)}
                            onTogglePin={() => togglePinnedSession(selectedSystemUser, session.id)}
                            onToggleHidden={() => setSessionHidden(selectedSystemUser, session.id, true)}
                            onHibernate={
                              canHibernate
                                ? () => onHibernate?.(session.agentSessionId!.trim())
                                : undefined
                            }
                            onKill={
                              onKill && canControl
                                ? () => onKill(session.id, 'session_list_context_menu')
                                : undefined
                            }
                            onDuplicate={onDuplicate && canControl ? () => onDuplicate(session.id) : undefined}
                            onSwitchToAcp={onSwitchToAcp && canControl ? () => onSwitchToAcp(session.id) : undefined}
                            onMoveToSlot={onMoveToSlot && canControl ? () => onMoveToSlot(session.id) : undefined}
                          />
                        )
                      })}
                    </AnimatePresence>
                  </div>
                </SortableContext>
              </DndContext>
            )}

            {filteredHiddenSessions.length > 0 && (
              <div className="border-t border-border">
                <button
                  type="button"
                  onClick={() => setHiddenExpanded(
                    selectedSystemUser,
                    !sidebarPreferences.hiddenExpanded
                  )}
                  className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-muted hover:text-primary"
                  aria-expanded={sidebarPreferences.hiddenExpanded}
                >
                  <span className="flex items-center gap-2">
                    {sidebarPreferences.hiddenExpanded ? (
                      <ChevronDownIcon className="h-4 w-4" />
                    ) : (
                      <ChevronRightIcon className="h-4 w-4" />
                    )}
                    {t('session.hidden')}
                  </span>
                  <span className="w-8 text-right text-xs text-muted">
                    {filteredHiddenSessions.length}
                  </span>
                </button>
                {sidebarPreferences.hiddenExpanded && (
                  <div className="py-1">
                    {filteredHiddenSessions.map((session) => {
                      const isRemote = session.remote === true
                      const isManaged = session.source === 'managed'
                      const canControl = !isRemote || (remoteAllowControl && isManaged)
                      const canHibernate = Boolean(
                        onHibernate &&
                        !isRemote &&
                        isManaged &&
                        session.agentSessionId?.trim()
                      )
                      return (
                        <SessionRow
                          key={session.id}
                          session={session}
                          isSelected={session.id === selectedSessionId}
                          isEditing={session.id === editingSessionId}
                          isPinned={pinnedSessionIds.has(session.id)}
                          isHidden
                          isSortable={false}
                          showSessionIdPrefix={showSessionIdPrefix}
                          showProjectName={showProjectName}
                          showLastUserMessage={showLastUserMessage}
                          showHostInfo={showHostInfo}
                          onSelect={() => onSelect(session.id)}
                          onStartEdit={canControl ? () => setEditingSessionId(session.id) : undefined}
                          onCancelEdit={() => setEditingSessionId(null)}
                          onRename={(newName) => handleRename(session.id, newName)}
                          onTogglePin={() => togglePinnedSession(selectedSystemUser, session.id)}
                          onToggleHidden={() => setSessionHidden(selectedSystemUser, session.id, false)}
                          onHibernate={
                            canHibernate
                              ? () => onHibernate?.(session.agentSessionId!.trim())
                              : undefined
                          }
                          onKill={
                            onKill && canControl
                              ? () => onKill(session.id, 'session_list_context_menu')
                              : undefined
                          }
                          onDuplicate={onDuplicate && canControl ? () => onDuplicate(session.id) : undefined}
                          onSwitchToAcp={onSwitchToAcp && canControl ? () => onSwitchToAcp(session.id) : undefined}
                          onMoveToSlot={onMoveToSlot && canControl ? () => onMoveToSlot(session.id) : undefined}
                        />
                      )
                    })}
                  </div>
                )}
              </div>
            )}

            {filteredHibernatingSessions.length > 0 && (
              <div className="border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowHibernating(!showHibernating)}
                  className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-muted hover:text-primary"
                >
                  <span className="flex items-center gap-2">
                    {showHibernating ? (
                      <ChevronDownIcon className="h-4 w-4" />
                    ) : (
                      <ChevronRightIcon className="h-4 w-4" />
                    )}
                    {t('session.hibernating')}
                  </span>
                  <span className="w-8 text-right text-xs text-muted">
                    {filteredHibernatingSessions.length}
                  </span>
                </button>
                {showHibernating && (
                  <div className="py-1">
                    {filteredHibernatingSessions.map((session) => (
                      <HibernatingSessionItem
                        key={session.sessionId}
                        session={session}
                        isSelected={selectedHibernatingSessionId === session.sessionId}
                        showSessionIdPrefix={showSessionIdPrefix}
                        showProjectName={showProjectName}
                        showLastUserMessage={showLastUserMessage}
                        onSelect={(sessionId) => onSelectHibernating?.(sessionId)}
                        onWake={(sessionId) => onResume?.(sessionId)}
                        onRename={(sessionId, newName) => handleRename(sessionId, newName)}
                        onMoveToHistory={onMoveToHistory}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {/* Shown even when empty, so the list does not vanish when nothing ended recently. */}
        <div className="border-t border-border">
          <button
            type="button"
            onClick={() => setShowHistory(!showHistory)}
            className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-muted hover:text-primary"
          >
            <span className="flex items-center gap-2">
              {showHistory ? (
                <ChevronDownIcon className="h-4 w-4" />
              ) : (
                <ChevronRightIcon className="h-4 w-4" />
              )}
              {t('session.history')}
            </span>
            <motion.span
              className="w-8 text-right text-xs"
              animate={historyCounterBump && !prefersReducedMotion ? { scale: [1, 1.3, 1] } : {}}
              transition={{ duration: 0.3 }}
              onAnimationComplete={clearHistoryCounterBump}
            >
              {filteredHistorySessions.length}
            </motion.span>
          </button>
          {showHistory && (
            <div className="py-1">
              {filteredHistorySessions.slice(0, historyLimit).map((session) => (
                <HistorySessionItem
                  key={`${session.host ?? ''}:${session.sessionId}`}
                  session={session}
                  showSessionIdPrefix={showSessionIdPrefix}
                  showProjectName={showProjectName}
                  showLastUserMessage={showLastUserMessage}
                  onResume={!session.isActive ? onResume : undefined}
                  onPreview={setPreviewSession}
                />
              ))}
              {filteredHistorySessions.length > historyLimit && (
                <button
                  type="button"
                  onClick={() => setHistoryLimit((prev) => prev + 20)}
                  className="w-full px-3 py-2 text-center text-xs text-muted hover:text-primary hover:bg-hover"
                >
                  {t('session.showMore', {
                    count: filteredHistorySessions.length - historyLimit,
                  })}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {previewSession && (
        <SessionPreviewModal
          session={previewSession}
          onClose={() => setPreviewSession(null)}
          onResume={
            !previewSession.isActive && onResume
              ? (sessionId) => {
                  setPreviewSession(null)
                  onResume(sessionId)
                }
              : undefined
          }
        />
      )}
    </aside>
  )
}

interface NativeSort {
  start: (sessionId: string) => void
  over: (event: DragEvent, sessionId: string) => void
  drop: (event: DragEvent, sessionId: string) => void
  leave: (event: DragEvent) => void
  end: () => void
}

interface SortableSessionItemProps {
  nativeSort: NativeSort
  onPin?: () => void
  compact: boolean
  terminalDrag: boolean
  disableDrag?: boolean
  inGrid: boolean
  groupLabel?: string
  session: Session
  isNew: boolean
  exitDuration: number
  prefersReducedMotion: boolean | null
  useSafariLayoutFallback: boolean
  isSelected: boolean
  isEditing: boolean
  isPinned: boolean
  isHidden: boolean
  showSessionIdPrefix: boolean
  showProjectName: boolean
  showLastUserMessage: boolean
  showHostInfo: boolean
  dropIndicator: 'above' | 'below' | null
  onSelect: () => void
  onStartEdit?: () => void
  onCancelEdit: () => void
  onRename: (newName: string) => void
  onTogglePin: () => void
  onToggleHidden: () => void
  onHibernate?: () => void
  onKill?: () => void
  onDuplicate?: () => void
  onSwitchToAcp?: () => void
  onMoveToSlot?: () => void
}

const SortableSessionItem = forwardRef<HTMLDivElement, SortableSessionItemProps>(function SortableSessionItem({
  session,
  onPin,
  compact,
  terminalDrag,
  disableDrag = false,
  nativeSort,
  inGrid,
  groupLabel,
  isNew,
  exitDuration,
  prefersReducedMotion,
  useSafariLayoutFallback,
  isSelected,
  isEditing,
  isPinned,
  isHidden,
  showSessionIdPrefix,
  showProjectName,
  showLastUserMessage,
  showHostInfo,
  dropIndicator,
  onSelect,
  onStartEdit,
  onCancelEdit,
  onRename,
  onTogglePin,
  onToggleHidden,
  onHibernate,
  onKill,
  onDuplicate,
  onSwitchToAcp,
  onMoveToSlot,
}, ref) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: session.id,
    disabled: isPinned || terminalDrag || disableDrag,
    animateLayoutChanges: ({ isSorting, wasDragging }) => isSorting || wasDragging,
  })
  const sortsNatively = terminalDrag && !isPinned

  const dndTransform = CSS.Transform.toString(transform)
  const shouldApplyStyleTransform = Boolean(prefersReducedMotion && dndTransform)
  const style = {
    ...(shouldApplyStyleTransform ? { transform: dndTransform, transition } : {}),
    zIndex: isDragging ? 10 : undefined,
    opacity: isDragging ? 0.9 : undefined,
  }

  const setRefs = useCallback(
    (node: HTMLDivElement | null) => {
      setNodeRef(node)
      if (typeof ref === 'function') {
        ref(node)
      } else if (ref) {
        ref.current = node
      }
    },
    [setNodeRef, ref],
  )

  return (
    // Deliberately no framer `layout` prop: animated resorts slide rows through
    // each other, overlapping two sessions' text mid-flight (#159). Rows snap to
    // their new position; drag previews still animate via the dnd-kit transform.
    <motion.div
      ref={setRefs}
      style={{ ...style, overflow: 'hidden' }}
      className="relative"
      transformTemplate={(_, generatedTransform) =>
        composeSortableTransform({
          useSafariLayoutFallback,
          isDragging,
          dndTransform,
          generatedTransform,
        })
      }
      initial={
        prefersReducedMotion || !isNew
          ? false
          : useSafariLayoutFallback
            ? { opacity: 0 }
            : { opacity: 0, scale: 0.97 }
      }
      animate={
        prefersReducedMotion
          ? { opacity: 1 }
          : isNew
            ? useSafariLayoutFallback
              ? { opacity: 1 }
              : { opacity: 1, scale: [1.02, 0.99, 1] }
            : { opacity: 1, scale: 1 }
      }
      exit={prefersReducedMotion
        ? { opacity: 0 }
        : useSafariLayoutFallback
          ? { opacity: 0, height: 0 }
          : { opacity: 0, height: 0, scale: 0.97 }}
      transition={
        prefersReducedMotion
          ? { duration: 0 }
          : useSafariLayoutFallback
            ? {
              opacity: { duration: exitDuration / 1000 },
              height: { duration: exitDuration / 1000, ease: 'easeOut' },
            }
            : {
              opacity: { duration: exitDuration / 1000 },
              scale: { duration: exitDuration / 1000, ease: [0.34, 1.56, 0.64, 1] },
              height: { duration: exitDuration / 1000, ease: 'easeOut' },
            }
      }
      {...(disableDrag ? {} : attributes)}
      // dnd-kit is off beside the terminals, where rows are dragged natively.
      aria-disabled={terminalDrag || disableDrag ? undefined : attributes['aria-disabled']}
      {...(disableDrag ? {} : listeners)}
    >
      {/* Drop indicator line */}
      {dropIndicator === 'above' && (
        <div className="absolute -top-px left-3 right-3 h-0.5 border-t-2 border-dashed border-accent" />
      )}
      {groupLabel && (
        <div className="truncate px-3 pb-0.5 pt-2.5 text-xs font-medium text-primary" data-testid="session-group-label">
          {groupLabel}
        </div>
      )}
      <div
        onDoubleClick={onPin}
        draggable={terminalDrag}
        onDragStart={
          terminalDrag
            ? (event) => {
                startSessionDrag(event, session.id, getSessionDisplayName(session))
                if (!isPinned) nativeSort.start(session.id)
              }
            : undefined
        }
        onDragOver={sortsNatively ? (event) => nativeSort.over(event, session.id) : undefined}
        onDrop={sortsNatively ? (event) => nativeSort.drop(event, session.id) : undefined}
        onDragEnd={terminalDrag ? nativeSort.end : undefined}
      >
      <SessionRow
        session={session}
        compact={compact}
        inGrid={inGrid}
        isSelected={isSelected}
        isEditing={isEditing}
        isPinned={isPinned}
        isHidden={isHidden}
        showSessionIdPrefix={showSessionIdPrefix}
        showProjectName={showProjectName}
        showLastUserMessage={showLastUserMessage}
        showHostInfo={showHostInfo}
        isDragging={isDragging}
        isSortable={!isPinned}
        onSelect={onSelect}
        onStartEdit={onStartEdit}
        onCancelEdit={onCancelEdit}
        onRename={onRename}
        onTogglePin={onTogglePin}
        onToggleHidden={onToggleHidden}
        onHibernate={onHibernate}
        onKill={onKill}
        onDuplicate={onDuplicate}
        onSwitchToAcp={onSwitchToAcp}
        onMoveToSlot={onMoveToSlot}
      />
      </div>
      {dropIndicator === 'below' && (
        <div className="absolute -bottom-px left-3 right-3 h-0.5 border-t-2 border-dashed border-accent" />
      )}
    </motion.div>
  )
})

SortableSessionItem.displayName = 'SortableSessionItem'

interface SessionRowProps {
  compact?: boolean
  inGrid?: boolean
  session: Session
  isSelected: boolean
  isEditing: boolean
  isPinned: boolean
  isHidden: boolean
  showSessionIdPrefix: boolean
  showProjectName: boolean
  showLastUserMessage: boolean
  showHostInfo: boolean
  isDragging?: boolean
  isSortable?: boolean
  onSelect: () => void
  onStartEdit?: () => void
  onCancelEdit: () => void
  onRename: (newName: string) => void
  onTogglePin: () => void
  onToggleHidden: () => void
  onHibernate?: () => void
  onKill?: () => void
  onDuplicate?: () => void
  onSwitchToAcp?: () => void
  onMoveToSlot?: () => void
}

function SessionRow({
  session,
  compact = false,
  inGrid = false,
  isSelected,
  isEditing,
  isPinned,
  isHidden,
  showSessionIdPrefix,
  showProjectName,
  showLastUserMessage,
  showHostInfo,
  isDragging = false,
  isSortable = true,
  onSelect,
  onStartEdit,
  onCancelEdit,
  onRename,
  onTogglePin,
  onToggleHidden,
  onHibernate,
  onKill,
  onDuplicate,
  onSwitchToAcp,
  onMoveToSlot,
}: SessionRowProps) {
  const { t } = useAppTranslation()
  const lastActivity = formatRelativeTime(session.lastActivity)
  const inputRef = useRef<HTMLInputElement>(null)
  const contextMenuRef = useRef<HTMLDivElement>(null)
  const displayName =
    session.agentSessionName?.trim() ||
    session.name?.trim() ||
    session.id
  const [editValue, setEditValue] = useState(displayName)
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null)
  const directoryLeaf = getPathLeaf(session.projectPath)
  const hostLabel = session.host?.trim()
  const needsInput = session.status === 'permission'
  const isUnread = useSessionStore((state) => state.unreadSessionIds.includes(session.id))
  const agentSessionId = session.agentSessionId?.trim()
  const sessionIdPrefix =
    showSessionIdPrefix && agentSessionId
      ? getSessionIdShort(agentSessionId)
      : ''
  const showDirectory = !compact && showProjectName && Boolean(directoryLeaf)
  const showHostBadge = showHostInfo && Boolean(hostLabel)
  const showMessage = showLastUserMessage && Boolean(session.lastUserMessage)

  // Track previous status for transition animation
  const prevStatusRef = useRef<Session['status']>(session.status)
  const [isPulsingComplete, setIsPulsingComplete] = useState(false)

  useEffect(() => {
    const prevStatus = prevStatusRef.current
    const currentStatus = session.status

    // Detect transition from working → waiting (not permission, which needs immediate attention)
    if (prevStatus === 'working' && currentStatus === 'waiting') {
      setIsPulsingComplete(true)
      // Don't update ref yet - will update when animation ends
    } else {
      prevStatusRef.current = currentStatus
    }
  }, [session.status])

  const handlePulseAnimationEnd = () => {
    setIsPulsingComplete(false)
    prevStatusRef.current = session.status
  }

  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus()
      inputRef.current.select()
    }
  }, [isEditing])

  useEffect(() => {
    setEditValue(displayName)
  }, [displayName])

  const handleSubmit = () => {
    const trimmed = editValue.trim()
    if (trimmed && trimmed !== displayName) {
      onRename(trimmed)
    } else {
      onCancelEdit()
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      handleSubmit()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setEditValue(displayName)
      onCancelEdit()
    }
  }

  const touchStartPos = useRef<{ x: number; y: number } | null>(null)

  const handleTouchStart = (e: React.TouchEvent) => {
    if (isDragging) return
    const touch = e.touches[0]
    touchStartPos.current = { x: touch.clientX, y: touch.clientY }
    longPressTimer.current = setTimeout(() => {
      if (touchStartPos.current) {
        setContextMenu(touchStartPos.current)
      }
    }, 500)
  }

  const handleTouchEnd = () => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current)
      longPressTimer.current = null
    }
  }

  // Close context menu on click outside or escape
  useEffect(() => {
    if (!contextMenu) return

    const handleClickOutside = (e: MouseEvent | TouchEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        setContextMenu(null)
      }
    }

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null)
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('touchstart', handleClickOutside)
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('touchstart', handleClickOutside)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [contextMenu])

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setContextMenu({ x: e.clientX, y: e.clientY })
  }

  return (
    <div
      className={`session-row group cursor-pointer select-none px-3 py-2 ${isSelected ? 'selected' : ''} ${isUnread ? 'unread' : ''} ${isDragging ? 'cursor-grabbing shadow-lg ring-1 ring-accent/30 bg-elevated' : isSortable ? 'cursor-grab' : ''}`}
      role="button"
      tabIndex={0}
      data-testid="session-card"
      data-session-id={session.id}
      data-pinned={isPinned ? 'true' : undefined}
      data-hidden={isHidden ? 'true' : undefined}
      onClick={isDragging ? undefined : onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onSelect()
      }}
      onContextMenu={handleContextMenu}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
    >
      <div className="flex flex-col gap-0.5 pl-0.5">
        {/* Line 1: Icon + Name + Time/Hand */}
        <div className="flex items-center gap-2">
          {compact ? (
            <span className="inline-flex shrink-0 items-center gap-1.5">
              <StatusGlyph column={getBoardColumn(session.status, isUnread, session.backgroundOnly)} />
              <AgentIcon
                agentType={session.agentType}
                command={session.command}
                className="h-3.5 w-3.5 shrink-0 text-muted"
              />
            </span>
          ) : (
            <AgentIcon
              agentType={session.agentType}
              command={session.command}
              className="h-3.5 w-3.5 shrink-0 text-muted"
            />
          )}
          {isEditing ? (
            <input
              ref={inputRef}
              type="text"
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onBlur={handleSubmit}
              onKeyDown={handleKeyDown}
              onClick={(e) => e.stopPropagation()}
              className="min-w-0 flex-1 rounded border border-border bg-surface px-1.5 py-0.5 text-sm font-medium text-primary outline-none focus:border-accent"
            />
          ) : (
            <span className={`min-w-0 flex-1 truncate text-sm text-primary ${isUnread ? 'font-semibold' : 'font-medium'}`}>
              {displayName}
              {isUnread && <span className="sr-only"> ({t('session.unread')})</span>}
            </span>
          )}
          {isPinned && (
            <span
              className="shrink-0 rounded border border-accent/30 px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-accent"
              aria-label={t('session.pinned')}
              title={t('session.pinnedHelp')}
            >
              {t('session.top')}
            </span>
          )}
          {sessionIdPrefix && (
            <span
              className="shrink-0 text-[11px] font-mono text-muted"
              title={agentSessionId}
            >
              {sessionIdPrefix}
            </span>
          )}
          {session.backgroundWork && (
            <span
              className="shrink-0 rounded bg-working/20 px-1 text-[10px] font-medium text-working"
              data-testid="session-background"
              title={t('workspace.backgroundHint')}
            >
              {t('workspace.background')}
            </span>
          )}
          {compact ? (
            <>
              {inGrid && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" data-testid="session-in-grid" />}
              <span className={`shrink-0 text-[11px] tabular-nums ${needsInput ? 'text-approval' : 'text-muted'}`}>
                {lastActivity}
              </span>
            </>
          ) : needsInput ? (
            <span
              className={`ml-1 flex shrink-0 items-center justify-center rounded-full px-1.5 py-0.5 ${statusPillClass[session.status]} pulse-approval`}
              onAnimationEnd={handlePulseAnimationEnd}
            >
              <HandIcon className="h-3 w-3" aria-label={t('session.needsInput')} />
            </span>
          ) : (
            <span
              className={`ml-1 shrink-0 rounded-full px-1.5 py-0.5 text-right text-xs tabular-nums ${statusPillClass[session.status]}${isPulsingComplete ? ' pulse-complete' : ''}`}
              onAnimationEnd={handlePulseAnimationEnd}
            >
              {lastActivity}
            </span>
          )}
        </div>

        {/* Line 2: Project badge + last user message (up to 2 lines total) */}
        {(showDirectory || showHostBadge || showMessage) && (
          <div className={`flex flex-wrap items-center gap-1 ${compact ? 'pl-[2.75rem]' : 'pl-[1.375rem]'}`}>
            {showHostBadge && <HostBadge name={hostLabel!} />}
            {showDirectory && (
              <ProjectBadge name={directoryLeaf!} fullPath={session.projectPath} />
            )}
            {showMessage && (
              <span className="line-clamp-2 text-xs italic text-muted">
                "{session.lastUserMessage!.length > 200
                  ? session.lastUserMessage!.slice(0, 200) + '…'
                  : session.lastUserMessage}"
              </span>
            )}
          </div>
        )}
      </div>

      {/* Context menu */}
      {contextMenu && (
        <div
          ref={contextMenuRef}
          className="fixed z-50 min-w-[160px] rounded-md border border-border bg-elevated shadow-lg py-1"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          role="menu"
        >
          {onStartEdit && (
            <button
              onClick={(e) => {
                e.stopPropagation()
                setContextMenu(null)
                onStartEdit()
              }}
              className="w-full px-3 py-2 text-left text-sm text-secondary hover:bg-hover hover:text-primary flex items-center gap-2"
              role="menuitem"
            >
              <Edit05Icon width={14} height={14} />
              {t('session.rename')}
            </button>
          )}
          {onDuplicate && (
            <button
              onClick={(e) => {
                e.stopPropagation()
                setContextMenu(null)
                onDuplicate()
              }}
              className="w-full px-3 py-2 text-left text-sm text-secondary hover:bg-hover hover:text-primary flex items-center gap-2"
              role="menuitem"
              title={t('session.duplicateHelp')}
            >
              <Copy01Icon width={14} height={14} />
              {t('session.duplicate')}
            </button>
          )}
          {onMoveToSlot && (
            <button
              onClick={(e) => {
                e.stopPropagation()
                setContextMenu(null)
                onMoveToSlot()
              }}
              className="w-full px-3 py-2 text-left text-sm text-secondary hover:bg-hover hover:text-primary flex items-center gap-2"
              role="menuitem"
            >
              <SwitchHorizontal01Icon width={14} height={14} />
              {t('session.moveToSlot')}
            </button>
          )}
          <button
            onClick={(e) => {
              e.stopPropagation()
              setContextMenu(null)
              onTogglePin()
            }}
            className="w-full px-3 py-2 text-left text-sm text-secondary hover:bg-hover hover:text-primary"
            role="menuitem"
          >
            {isPinned ? t('session.unpin') : t('session.pin')}
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation()
              setContextMenu(null)
              onToggleHidden()
            }}
            className="w-full px-3 py-2 text-left text-sm text-secondary hover:bg-hover hover:text-primary"
            role="menuitem"
            title={isHidden ? t('session.showActiveHelp') : t('session.hideHelp')}
          >
            {isHidden ? t('session.showActive') : t('session.hide')}
          </button>
          {onSwitchToAcp && (
            <button
              onClick={(e) => {
                e.stopPropagation()
                setContextMenu(null)
                onSwitchToAcp()
              }}
              data-testid="session-switch-to-acp"
              className="w-full px-3 py-2 text-left text-sm text-secondary hover:bg-hover hover:text-primary flex items-center gap-2"
              role="menuitem"
            >
              <SwitchHorizontal01Icon width={14} height={14} />
              切为 ACP 聊天
            </button>
          )}
          {onHibernate && (
            <button
              onClick={(e) => {
                e.stopPropagation()
                setContextMenu(null)
                onHibernate()
              }}
              className="w-full px-3 py-2 text-left text-sm text-secondary hover:bg-hover hover:text-primary flex items-center gap-2"
              role="menuitem"
              title={t('session.hibernateHelp')}
            >
              <ArchiveIcon width={14} height={14} />
              {t('session.hibernate')}
            </button>
          )}
          {session.logFilePath && (
            <button
              onClick={(e) => {
                e.stopPropagation()
                setContextMenu(null)
                if (session.logFilePath) {
                  copyText(session.logFilePath)
                }
              }}
              className="w-full px-3 py-2 text-left text-sm text-secondary hover:bg-hover hover:text-primary flex items-center gap-2"
              role="menuitem"
              title={session.logFilePath}
            >
              <File06Icon width={14} height={14} />
              {t('session.copyLogPath')}
            </button>
          )}
          {onKill && (
            <>
              <div className="my-1 border-t border-border" />
              <button
                onClick={(e) => {
                  e.stopPropagation()
                  setContextMenu(null)
                  onKill()
                }}
                className="w-full px-3 py-2 text-left text-sm text-danger hover:bg-danger/10 flex items-center gap-2"
                role="menuitem"
              >
                <XCloseIcon width={14} height={14} />
                Kill Session
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

export { formatRelativeTime }
