import { lazy, Suspense, useState, useCallback, useEffect, useRef } from 'react'
import { clientLog } from '../utils/clientLog'
import type {
  AgentSession,
  Session,
  SendClientMessage,
  SessionKillSource,
  SubscribeServerMessage,
} from '@shared/types'
import { useSessionStore, type ConnectionStatus } from '../stores/sessionStore'
import { useTerminal } from '../hooks/useTerminal'
import { useIsMobileLayout } from '../hooks/useMobileLayout'
import { useOnClickOutside } from '../hooks/useOnClickOutside'
import { useEscapeToClose } from '../hooks/useEscapeToClose'
import { useEdgeSwipeToOpenDrawer } from '../hooks/useEdgeSwipeToOpenDrawer'
import { useThemeStore, terminalThemes } from '../stores/themeStore'
import { useSettingsStore, getFontFamily } from '../stores/settingsStore'
import { isIOSDevice, getEffectiveModifier, getModifierDisplay } from '../utils/device'
import { keepA11yRowsStable } from '../utils/a11yRowStability'
import { formatRelativeTime } from '../utils/time'
import { getPathLeaf } from '../utils/sessionLabel'
import TerminalControls from './TerminalControls'
import TerminalScrollbar from './TerminalScrollbar'
import TerminalTextSheet from './TerminalTextSheet'
import { normalizeCapturedText, readTerminalText } from '../utils/terminalText'
import SessionDrawer from './SessionDrawer'
import HibernatingSessionView from './HibernatingSessionView'
import { PlusIcon, XCloseIcon, DotsVerticalIcon, Globe01Icon, MessageSquare01Icon,
} from '@untitledui-icons/react/line'
import ArchiveIcon from '@untitledui-icons/react/line/esm/ArchiveIcon'
import Copy01Icon from '@untitledui-icons/react/line/esm/Copy01Icon'
import Edit05Icon from '@untitledui-icons/react/line/esm/Edit05Icon'
import Moon01Icon from '@untitledui-icons/react/line/esm/Moon01Icon'
import Settings01Icon from '@untitledui-icons/react/line/esm/Settings01Icon'
import SwitchHorizontal01Icon from '@untitledui-icons/react/line/esm/SwitchHorizontal01Icon'
import SunIcon from '@untitledui-icons/react/line/esm/SunIcon'
import { FolderIcon } from './LocalIcons'
import PathDropHint from './PathDropHint'
import { useTerminalPathDrop } from '../hooks/useTerminalPathDrop'
import { pathToTerminalInput } from '../lib/sessionDrag'
import { uploadNodesFromFiles, uploadToUserUploads } from '../lib/uploadEntries'
import { useAppTranslation } from '../i18n/useAppTranslation'
import {
  consumeTouchScrollDelta,
  normalizeTouchMomentumVelocity,
  TOUCH_SCROLL_MAX_LINES_PER_FRAME,
  TOUCH_SCROLL_MOMENTUM_DECAY,
} from '../utils/touchScroll'
import { useFileViewer } from '../hooks/useFileViewer'
import { useSpeechEnabled } from '../hooks/useVoiceInput'
import VoiceFloatingButton from './VoiceFloatingButton'
import { isSubmitKey } from '../lib/dictation'

const FileManagerModal = lazy(() => import('./FileManagerModal'))

interface TerminalProps {
  session: Session | null
  sessions: Session[]
  hibernatingSession?: AgentSession | null
  activeAgentSessions?: AgentSession[]
  hibernatingSessions?: AgentSession[]
  historySessions?: AgentSession[]
  connectionStatus: ConnectionStatus
  connectionEpoch?: number
  sendMessage: SendClientMessage
  subscribe: SubscribeServerMessage
  onClose: () => void
  onSelectSession: (sessionId: string) => void
  onSelectHibernatingSession?: (sessionId: string) => void
  onNewSession: () => void
  onKillSession: (sessionId: string, source?: SessionKillSource) => void
  onRenameSession: (sessionId: string, newName: string) => void
  onResumeSession: (sessionId: string) => void
  onHibernateSession?: (sessionId: string) => void
  onMoveToHistory?: (sessionId: string) => void
  /** Continues this tmux session as an ACP chat. */
  onSwitchToAcp?: (sessionId: string) => void
  onOpenSettings: () => void
  onOpenPorts?: () => void
  authUsername?: string
  systemUser?: string
  onSignOut?: () => void
  /** Current workspace slot; onSwitchSlot returns to the slot picker. */
  slotName?: string
  onSwitchSlot?: () => void
  onMoveToSlot?: (sessionId: string) => void
  loading?: boolean
  error?: string | null
}

type IOSResumeInputState = 'idle' | 'focused' | 'interrupted' | 'armed'

const statusClass: Record<Session['status'], string> = {
  working: 'text-working',
  waiting: 'text-waiting',
  permission: 'text-approval',
  unknown: 'text-muted',
}

function triggerHaptic() {
  if ('vibrate' in navigator) {
    navigator.vibrate(10)
  }
}

export default function Terminal({
  session,
  sessions,
  hibernatingSession = null,
  activeAgentSessions = [],
  hibernatingSessions = [],
  historySessions = [],
  connectionStatus,
  connectionEpoch = 0,
  sendMessage,
  subscribe,
  onClose: _onClose,
  onSelectSession,
  onSelectHibernatingSession,
  onNewSession,
  onKillSession,
  onRenameSession,
  onResumeSession,
  onHibernateSession,
  onMoveToHistory,
  onSwitchToAcp,
  onOpenSettings,
  onOpenPorts,
  authUsername,
  systemUser,
  onSignOut,
  slotName,
  onSwitchSlot,
  onMoveToSlot,
  loading = false,
  error = null,
}: TerminalProps) {
  const { t } = useAppTranslation()
  void _onClose // Keep for interface compatibility
  const statusText: Record<Session['status'], string> = {
    working: t('terminal.working'),
    waiting: t('terminal.waiting'),
    permission: t('terminal.needsInput'),
    unknown: t('terminal.unknown'),
  }
  const connectionText: Record<ConnectionStatus, string> = {
    connecting: t('terminal.connecting'),
    connected: '',
    reconnecting: t('terminal.reconnecting'),
    disconnected: t('terminal.disconnected'),
  }
  const theme = useThemeStore((state) => state.theme)
  const toggleTheme = useThemeStore((state) => state.toggleTheme)
  const terminalTheme = terminalThemes[theme]
  const useWebGL = useSettingsStore((state) => state.useWebGL)
  const fontSize = useSettingsStore((state) => state.fontSize)
  const lineHeight = useSettingsStore((state) => state.lineHeight)
  const letterSpacing = useSettingsStore((state) => state.letterSpacing)
  const fontOption = useSettingsStore((state) => state.fontOption)
  const customFontFamily = useSettingsStore((state) => state.customFontFamily)
  const fontFamily = getFontFamily(fontOption, customFontFamily)
  const shortcutModifier = useSettingsStore((state) => state.shortcutModifier)
  const modDisplay = getModifierDisplay(getEffectiveModifier(shortcutModifier))
  const isiOS = isIOSDevice()
  const isMobileLayout = useIsMobileLayout()
  const [showScrollButton, setShowScrollButton] = useState(false)
  const [isSelectingText, setIsSelectingText] = useState(false)
  const [showEndConfirm, setShowEndConfirm] = useState(false)
  const [showMoreMenu, setShowMoreMenu] = useState(false)
  const [isDrawerOpen, setIsDrawerOpen] = useState(false)
  const [isRenaming, setIsRenaming] = useState(false)
  const [terminalTextSnapshot, setTerminalTextSnapshot] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const lastSelectionInsideRef = useRef(false)
  const clearIOSSelectionRef = useRef<(() => void) | null>(null)
  const moreMenuRef = useRef<HTMLDivElement>(null)
  const renameInputRef = useRef<HTMLInputElement>(null)
  const endSessionButtonRef = useRef<HTMLButtonElement>(null)
  const isRemoteSession = session?.remote === true
  const remoteAllowControl = useSessionStore((s) => s.remoteAllowControl)
  const remoteAllowAttach = useSessionStore((s) => s.remoteAllowAttach)
  const isReadOnly = isRemoteSession && !remoteAllowAttach
  const speechEnabled = useSpeechEnabled()
  const canControl = !isRemoteSession || (remoteAllowControl && session?.source === 'managed')
  const hibernatingDisplayName = hibernatingSession
    ? hibernatingSession.displayName ||
      getPathLeaf(hibernatingSession.projectPath) ||
      hibernatingSession.sessionId.slice(0, 8)
    : ''
  const canHibernate =
    !!session &&
    !!onHibernateSession &&
    session.source === 'managed' &&
    !session.remote &&
    !!session.agentSessionId?.trim()

  const fileViewer = useFileViewer(
    session,
    session?.systemUser || systemUser || '',
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/65 text-sm text-white" role="status">
      {t('files.loading')}
    </div>
  )
  const handleFilePathOpen = fileViewer.openPreview

  const {
    containerRef,
    terminalRef,
    inTmuxCopyModeRef,
    appMouseRef,
    setTmuxCopyMode,
    isSwitching,
    isInputReady,
    scrollback,
    pendingClipboardOffer,
    copyPendingClipboardOffer,
    dismissPendingClipboardOffer,
  } = useTerminal({
    sessionId: session?.id ?? null,
    tmuxTarget: session?.tmuxWindow ?? null,
    agentType: session?.agentType,
    allowAttach: !isReadOnly,
    connectionStatus,
    connectionEpoch,
    sendMessage,
    subscribe,
    theme: terminalTheme,
    fontSize,
    lineHeight,
    letterSpacing,
    fontFamily,
    useWebGL,
    onScrollChange: (isAtBottom) => {
      setShowScrollButton(!isAtBottom)
    },
    onFilePathOpen: handleFilePathOpen,
    filePathHint: t('files.pathDetected'),
  })

  const resolvedSystemUser = session?.systemUser || systemUser || ''
  const activeSessionIdRef = useRef<string | null>(session?.id ?? null)
  activeSessionIdRef.current = session?.id ?? null
  const terminalUploadTarget =
    session && !isReadOnly && session.projectPath.trim() && resolvedSystemUser.trim()
      ? { ctx: { sessionId: session.id, systemUser: resolvedSystemUser }, projectPath: session.projectPath }
      : null
  const { isPathOver, dropKind, pathDropProps } = useTerminalPathDrop(
    session && !isReadOnly
      ? (data) => {
          if (activeSessionIdRef.current === session.id) {
            setTmuxCopyMode(false)
            terminalRef.current?.scrollToBottom()
          }
          sendMessage({ type: 'terminal-paste', sessionId: session.id, data, exitCopyMode: true })
        }
      : null,
    session
      ? () => {
          if (activeSessionIdRef.current === session.id) terminalRef.current?.focus()
        }
      : undefined,
    terminalUploadTarget
  )

  const handleMobileUploadFiles = useCallback(
    async (files: File[]) => {
      if (!terminalUploadTarget || !session || files.length === 0) return
      const uploadedPaths = await uploadToUserUploads(
        terminalUploadTarget.ctx,
        terminalUploadTarget.projectPath,
        uploadNodesFromFiles(files)
      )
      if (uploadedPaths.length === 0) return
      const payload = uploadedPaths.map(pathToTerminalInput).join('')
      if (activeSessionIdRef.current === session.id) {
        setTmuxCopyMode(false)
        terminalRef.current?.scrollToBottom()
      }
      sendMessage({ type: 'terminal-paste', sessionId: session.id, data: payload, exitCopyMode: true })
      if (activeSessionIdRef.current === session.id) {
        terminalRef.current?.focus()
      }
    },
    [sendMessage, session, setTmuxCopyMode, terminalUploadTarget]
  )

  const scrollToBottom = useCallback(() => {
    // Exit tmux copy-mode to return to live output (oracle recommendation)
    if (!session || isReadOnly) return
    sendMessage({ type: 'tmux-cancel-copy-mode', sessionId: session.id })
    setTmuxCopyMode(false)
    terminalRef.current?.scrollToBottom()
  }, [session, isReadOnly, sendMessage, setTmuxCopyMode, terminalRef])

  // Edge swipe to open drawer
  const handleOpenDrawer = useCallback(() => {
    setIsDrawerOpen(true)
    triggerHaptic()
  }, [])
  const isEdgeSwipingRef = useEdgeSwipeToOpenDrawer({
    enabled: isMobileLayout || isiOS,
    isOpen: isDrawerOpen,
    onOpen: handleOpenDrawer,
  })

  // Close drawer when switching to desktop layout
  useEffect(() => {
    if (!isMobileLayout && !isiOS && isDrawerOpen) {
      setIsDrawerOpen(false)
    }
  }, [isDrawerOpen, isMobileLayout, isiOS])

  // Close more menu when clicking outside
  const handleCloseMoreMenu = useCallback(() => setShowMoreMenu(false), [])
  useOnClickOutside(moreMenuRef, showMoreMenu, handleCloseMoreMenu)

  // Focus rename input when renaming
  useEffect(() => {
    if (isRenaming && renameInputRef.current) {
      renameInputRef.current.focus()
      renameInputRef.current.select()
    }
  }, [isRenaming])

  // Focus kill session button when confirm modal opens
  useEffect(() => {
    if (showEndConfirm && endSessionButtonRef.current) {
      endSessionButtonRef.current.focus()
    }
  }, [showEndConfirm])

  // Handle Escape key to close confirm modal
  const handleCloseConfirm = useCallback(() => setShowEndConfirm(false), [])
  useEscapeToClose(showEndConfirm, handleCloseConfirm)

  const handleEndSession = () => {
    if (!session) return
    onKillSession(session.id, 'terminal_confirm_modal')
    setShowEndConfirm(false)
  }

  const handleRequestEndSession = () => {
    setShowMoreMenu(false)
    setShowEndConfirm(true)
  }

  const handleHibernateSession = () => {
    if (!session || !canHibernate) return
    onHibernateSession?.(session.agentSessionId!.trim())
    setShowMoreMenu(false)
  }

  const handleStartRename = () => {
    if (!session) return
    setRenameValue(session.agentSessionName || session.name)
    setIsRenaming(true)
    setShowMoreMenu(false)
  }

  const handleRenameSubmit = () => {
    if (!session) return
    const trimmed = renameValue.trim()
    const displayName = session.agentSessionName || session.name
    if (trimmed && trimmed !== displayName) {
      onRenameSession(session.id, trimmed)
    }
    setIsRenaming(false)
  }

  const handleRenameKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      handleRenameSubmit()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setIsRenaming(false)
    }
  }

  useEffect(() => {
    if (!isiOS || !session) {
      setIsSelectingText(false)
      return
    }

    const container = containerRef.current
    if (!container) return

    const isSelectionInside = (sel: Selection) => {
      const a11yTree = container.querySelector('.xterm-accessibility-tree')
      if (!a11yTree) return false
      const anchor = sel.anchorNode
      const focus = sel.focusNode
      return (!!anchor && a11yTree.contains(anchor)) || (!!focus && a11yTree.contains(focus))
    }

    const forceA11yRepaint = () => {
      const a11yRoot = container.querySelector('.xterm-accessibility') as HTMLElement | null
      const a11yTree = container.querySelector('.xterm-accessibility-tree') as HTMLElement | null
      if (!a11yRoot || !a11yTree) return

      a11yRoot.style.setProperty('opacity', '0')
      a11yTree.style.setProperty('opacity', '0')
      a11yRoot.style.setProperty('-webkit-user-select', 'none')
      a11yRoot.style.setProperty('user-select', 'none')
      a11yTree.style.setProperty('-webkit-user-select', 'none')
      a11yTree.style.setProperty('user-select', 'none')
      void a11yRoot.offsetHeight // Force reflow

      requestAnimationFrame(() => {
        a11yRoot.style.removeProperty('opacity')
        a11yTree.style.removeProperty('opacity')
        a11yRoot.style.removeProperty('-webkit-user-select')
        a11yRoot.style.removeProperty('user-select')
        a11yTree.style.removeProperty('-webkit-user-select')
        a11yTree.style.removeProperty('user-select')
      })
    }

    // Hard-clear iOS selection by removing ranges and forcing a11y repaint
    const clearIOSSelection = () => {
      lastSelectionInsideRef.current = false
      const sel = window.getSelection()
      try { sel?.removeAllRanges() } catch {}
      terminalRef.current?.clearSelection()
      forceA11yRepaint()
      setIsSelectingText(false)
    }

    clearIOSSelectionRef.current = clearIOSSelection

    const onSelectionChange = () => {
      const sel = window.getSelection()
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        if (lastSelectionInsideRef.current) {
          clearIOSSelection()
        } else {
          // Only update if currently true to avoid unnecessary re-renders
          setIsSelectingText((prev) => prev ? false : prev)
        }
        return
      }

      const selectionInside = isSelectionInside(sel)
      if (!selectionInside && lastSelectionInsideRef.current) {
        clearIOSSelection()
        return
      }

      lastSelectionInsideRef.current = selectionInside
      const newValue = selectionInside
      // Only update if value changed
      setIsSelectingText((prev) => prev !== newValue ? newValue : prev)
    }

    const onCopy = () => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed) return
      if (!isSelectionInside(sel)) return

      setTimeout(clearIOSSelection, 0)
    }

    // Track touch movement to distinguish taps from drags
    const TAP_MOVE_THRESHOLD = 10
    let selectionTouchStart: { x: number; y: number } | null = null
    let selectionTouchMoved = false

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length === 1) {
        const touch = event.touches[0]
        selectionTouchStart = { x: touch.clientX, y: touch.clientY }
        selectionTouchMoved = false
      }
    }

    const onTouchMove = (event: TouchEvent) => {
      if (selectionTouchMoved || !selectionTouchStart || event.touches.length !== 1) return
      const touch = event.touches[0]
      const dx = Math.abs(touch.clientX - selectionTouchStart.x)
      const dy = Math.abs(touch.clientY - selectionTouchStart.y)
      if (dx > TAP_MOVE_THRESHOLD || dy > TAP_MOVE_THRESHOLD) {
        selectionTouchMoved = true
      }
    }

    const onTouchEnd = (event: TouchEvent) => {
      const wasDrag = selectionTouchMoved
      selectionTouchStart = null
      selectionTouchMoved = false

      const sel = window.getSelection()
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        setIsSelectingText(false)
        return
      }

      const a11yTree = container.querySelector('.xterm-accessibility-tree')
      if (!a11yTree) return

      if (!isSelectionInside(sel)) {
        setIsSelectingText(false)
        return
      }

      // If user was dragging (extending selection), don't clear - they're still selecting
      if (wasDrag) {
        return
      }

      // Only clear on taps outside the selection (to dismiss it)
      const target = event.target as Node | null
      const targetInTree = target ? a11yTree.contains(target) : false

      let targetInSelection = false
      if (targetInTree && target) {
        try {
          targetInSelection = sel.containsNode(target, true)
        } catch {
          targetInSelection = false
        }
      }

      if (!targetInTree || !targetInSelection) {
        setTimeout(clearIOSSelection, 0)
      }
    }

    document.addEventListener('selectionchange', onSelectionChange)
    document.addEventListener('copy', onCopy)
    document.addEventListener('touchstart', onTouchStart, { passive: true })
    document.addEventListener('touchmove', onTouchMove, { passive: true })
    document.addEventListener('touchend', onTouchEnd, { passive: true })

    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      document.removeEventListener('copy', onCopy)
      document.removeEventListener('touchstart', onTouchStart)
      document.removeEventListener('touchmove', onTouchMove)
      document.removeEventListener('touchend', onTouchEnd)
      clearIOSSelectionRef.current = null
      lastSelectionInsideRef.current = false
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- use session?.id to avoid re-running on session data changes
  }, [containerRef, isiOS, session?.id])

  useEffect(() => {
    if (!isiOS) return
    const container = containerRef.current
    if (!container) return

    let disposeRowStability: (() => void) | null = null

    const syncA11yOverlay = () => {
      const terminal = terminalRef.current
      const root = container.querySelector('.xterm') as HTMLElement | null
      if (!terminal || !root) return

      const screen = root.querySelector('.xterm-screen') as HTMLElement | null
      const a11yRoot = root.querySelector('.xterm-accessibility') as HTMLElement | null
      const a11yTree = root.querySelector('.xterm-accessibility-tree') as HTMLElement | null
      if (!screen || !a11yRoot || !a11yTree) return

      // Armed here rather than on mount because xterm builds the tree lazily;
      // this runs again on rAF, a timeout and viewport resizes until it exists.
      if (!disposeRowStability) disposeRowStability = keepA11yRowsStable(a11yTree)

      // 1) Position a11y overlay to match the screen rect (handles padding without transforms)
      const rootRect = root.getBoundingClientRect()
      const screenRect = screen.getBoundingClientRect()

      const left = screenRect.left - rootRect.left
      const top = screenRect.top - rootRect.top

      Object.assign(a11yRoot.style, {
        left: `${left}px`,
        top: `${top}px`,
        right: 'auto',
        bottom: 'auto',
        width: `${screenRect.width}px`,
        height: `${screenRect.height}px`,
      })

      // 2) Compute canvas grid cell size
      const cellW = screenRect.width / terminal.cols
      const cellH = screenRect.height / terminal.rows

      // 3) Measure DOM character width inside the a11y tree context
      const probe = document.createElement('span')
      probe.textContent = '0'.repeat(200)
      probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;pointer-events:none;letter-spacing:0px'
      a11yTree.appendChild(probe)
      const domCharW = probe.getBoundingClientRect().width / 200
      probe.remove()

      // 4) Compute letter-spacing so DOM advances match the canvas grid
      const letterSpacing = Math.max(-2, Math.min(2, cellW - domCharW))

      container.style.setProperty('--xterm-font-size', `${terminal.options.fontSize}px`)
      container.style.setProperty('--xterm-cell-height', `${cellH}px`)
      container.style.setProperty('--xterm-a11y-letter-spacing', `${letterSpacing}px`)
    }

    const a11yStart = performance.now()
    syncA11yOverlay()
    const a11yMs = Math.round(performance.now() - a11yStart)
    if (a11yMs > 10) {
      clientLog('switch_a11y_overlay', { sessionId: session?.id, a11yMs })
    }
    const rafId = window.requestAnimationFrame(syncA11yOverlay)
    const retryId = window.setTimeout(syncA11yOverlay, 100)

    // Re-sync on resize/orientation changes
    const scheduleSync = () => window.requestAnimationFrame(syncA11yOverlay)
    window.visualViewport?.addEventListener('resize', scheduleSync)
    window.addEventListener('orientationchange', scheduleSync)

    return () => {
      window.cancelAnimationFrame(rafId)
      window.clearTimeout(retryId)
      window.visualViewport?.removeEventListener('resize', scheduleSync)
      window.removeEventListener('orientationchange', scheduleSync)
      disposeRowStability?.()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- use session?.id to avoid re-running on session data changes
  }, [containerRef, fontSize, isiOS, session?.id, terminalRef])

  // Track isSelectingText in a ref to avoid re-running effect
  const isSelectingTextRef = useRef(isSelectingText)
  useEffect(() => {
    isSelectingTextRef.current = isSelectingText
  }, [isSelectingText])

  // Track session ID in a ref for use in handlers without causing effect re-runs
  const sessionIdRef = useRef(session?.id)
  useEffect(() => {
    sessionIdRef.current = session?.id
  }, [session?.id])

  // Track sendMessage in a ref to avoid effect re-runs
  const sendMessageRef = useRef(sendMessage)
  useEffect(() => {
    sendMessageRef.current = sendMessage
  }, [sendMessage])

  // Flag to swallow next mouse event (after iOS selection dismissal)
  const swallowNextMouseRef = useRef(false)
  const iosResumeInputStateRef = useRef<IOSResumeInputState>('idle')

  // iOS PWA resume can dismiss the software keyboard and then ignore a focus()
  // delayed until touchend. Remember interrupted terminal focus and perform one
  // refocus on the next trusted touchstart instead of opening the keyboard on resume.
  useEffect(() => {
    if (!isiOS) return
    const container = containerRef.current
    if (!container) return

    let focusOutTimer: number | null = null
    const getTextarea = () =>
      container.querySelector('.xterm-helper-textarea') as HTMLTextAreaElement | null

    const handleFocusIn = (event: FocusEvent) => {
      if (event.target !== getTextarea()) return
      iosResumeInputStateRef.current = 'focused'
    }

    const handleFocusOut = (event: FocusEvent) => {
      if (event.target !== getTextarea()) return
      if (focusOutTimer !== null) window.clearTimeout(focusOutTimer)
      focusOutTimer = window.setTimeout(() => {
        focusOutTimer = null
        const textarea = getTextarea()
        const documentStillFocused =
          typeof document.hasFocus !== 'function' || document.hasFocus()
        if (
          document.activeElement !== textarea &&
          document.visibilityState !== 'hidden' &&
          documentStillFocused
        ) {
          iosResumeInputStateRef.current = 'idle'
        }
      }, 0)
    }

    const rememberInterruptedFocus = () => {
      const textarea = getTextarea()
      if (
        document.activeElement === textarea ||
        iosResumeInputStateRef.current === 'focused'
      ) {
        iosResumeInputStateRef.current = 'interrupted'
      }
    }

    const armResumeRefocus = () => {
      if (iosResumeInputStateRef.current === 'interrupted') {
        iosResumeInputStateRef.current = 'armed'
      }
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        rememberInterruptedFocus()
      } else {
        armResumeRefocus()
      }
    }
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) armResumeRefocus()
    }

    document.addEventListener('focusin', handleFocusIn)
    document.addEventListener('focusout', handleFocusOut)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('blur', rememberInterruptedFocus)
    window.addEventListener('focus', armResumeRefocus)
    window.addEventListener('pageshow', handlePageShow)

    return () => {
      document.removeEventListener('focusin', handleFocusIn)
      document.removeEventListener('focusout', handleFocusOut)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('blur', rememberInterruptedFocus)
      window.removeEventListener('focus', armResumeRefocus)
      window.removeEventListener('pageshow', handlePageShow)
      if (focusOutTimer !== null) window.clearTimeout(focusOutTimer)
      iosResumeInputStateRef.current = 'idle'
    }
  }, [containerRef, isiOS, session?.id])

  // Touch scroll with native long-press selection
  // Single tap focuses terminal for keyboard input
  useEffect(() => {
    const container = containerRef.current
    if (!container || !session?.id) return

    // Check if mobile or iOS (iOS needs touch scroll even in landscape where width > 767px)
    if (!isMobileLayout && !isiOS) return
    const TAP_MOVE_THRESHOLD = 6 // pixels - allows small jitter without canceling taps
    const LONG_PRESS_MS = 350

    let touchStartPos = { x: 0, y: 0 }
    let touchStartTime = 0
    let hasMoved = false
    let lastTouchY: number | null = null
    let lastTouchTime = 0
    let velocity = 0
    let accumulatedDelta = 0
    let lineHeightPx = Math.round(fontSize * lineHeight)
    let momentumAnimationId: number | null = null
    let longPressTimer: ReturnType<typeof setTimeout> | null = null
    let remoteSelectionActive = false
    let remoteSelectionLastCell: { col: number; row: number } | null = null
    let lastTouchCell: { col: number; row: number } | null = null

    const resolveLineHeight = () => {
      const computed = window.getComputedStyle(container)
      const cssValue = computed.getPropertyValue('--xterm-cell-height').trim()
      const parsed = Number.parseFloat(cssValue)
      if (!Number.isNaN(parsed) && parsed > 0) {
        return parsed
      }
      return Math.round(fontSize * lineHeight)
    }

    const getTextarea = () =>
      container.querySelector('.xterm-helper-textarea') as HTMLTextAreaElement | null

    const getTouchCell = (touch: Pick<Touch, 'clientX' | 'clientY'>): { col: number; row: number } | null => {
      const terminal = terminalRef.current
      if (!terminal) return null

      const root = container.querySelector('.xterm') as HTMLElement | null
      const screen = root?.querySelector('.xterm-screen') as HTMLElement | null
      const screenRect = screen?.getBoundingClientRect()
      if (!screenRect || screenRect.width <= 0 || screenRect.height <= 0) return null

      const cellW = screenRect.width / terminal.cols
      const cellH = screenRect.height / terminal.rows
      if (cellW <= 0 || cellH <= 0) return null

      const col = Math.min(
        terminal.cols,
        Math.max(1, Math.floor((touch.clientX - screenRect.left) / cellW) + 1)
      )
      const row = Math.min(
        terminal.rows,
        Math.max(1, Math.floor((touch.clientY - screenRect.top) / cellH) + 1)
      )

      return { col, row }
    }

    const disableTextareaIfIdle = () => {
      const current = getTextarea()
      if (!current) return
      if (document.activeElement !== current) {
        current.disabled = true
      }
    }

    // Keep textarea disabled to prevent auto-focus, but don't break active input sessions.
    disableTextareaIfIdle()

    const focusTerminalInput = () => {
      // Don't focus if in tmux copy-mode (scrolled back) - user should use scroll-to-bottom button
      if (inTmuxCopyModeRef.current) {
        return
      }

      // Enable and focus - don't re-disable on blur to prevent keyboard dismissal
      // The textarea will be re-disabled when session changes (effect cleanup)
      const current = getTextarea()
      if (!current) return
      current.disabled = false
      current.focus()
    }

    const stopMomentum = () => {
      if (momentumAnimationId !== null) {
        cancelAnimationFrame(momentumAnimationId)
        momentumAnimationId = null
      }
      velocity = 0
    }

    const clearLongPressTimer = () => {
      if (longPressTimer !== null) {
        clearTimeout(longPressTimer)
        longPressTimer = null
      }
    }

    const sendMouseToApp = (
      button: number,
      cell: { col: number; row: number },
      final: 'M' | 'm'
    ): boolean => {
      const currentSessionId = sessionIdRef.current
      if (!currentSessionId) return false

      sendMessageRef.current({
        type: 'terminal-input',
        sessionId: currentSessionId,
        data: `\x1b[<${button};${cell.col};${cell.row}${final}`,
      })
      return true
    }

    // Send scroll events to tmux as SGR mouse sequences (like desktop wheel handler)
    // Returns true if scrolled up (into history), false otherwise
    const sendScrollToTmux = (lines: number): boolean => {
      const currentSessionId = sessionIdRef.current
      if (!currentSessionId || lines === 0) return false

      const terminal = terminalRef.current
      const cols = terminal?.cols ?? 80
      const rows = terminal?.rows ?? 24
      // Report the finger's actual position, not the terminal center - apps
      // that own the mouse (e.g. Claude Code's fullscreen renderer) may only
      // scroll the widget under that point.
      const { col, row } = lastTouchCell ?? { col: Math.floor(cols / 2), row: Math.floor(rows / 2) }

      // SGR mouse wheel: button 64 = scroll up, 65 = scroll down
      const button = lines > 0 ? 65 : 64
      const count = Math.abs(lines)
      const scrolledUp = lines < 0

      for (let i = 0; i < count; i++) {
        sendMessageRef.current({
          type: 'terminal-input',
          sessionId: currentSessionId,
          data: `\x1b[<${button};${col};${row}M`
        })
      }

      // Only enter copy-mode when scrolling UP (into history), not when scrolling down
      if (scrolledUp && !appMouseRef.current) {
        setTmuxCopyMode(true)
      }

      return scrolledUp
    }

    const sendTapClickToApp = (touch: Touch): boolean => {
      const currentSessionId = sessionIdRef.current
      const cell = getTouchCell(touch)
      if (!currentSessionId || !cell) return false

      sendMessageRef.current({
        type: 'terminal-input',
        sessionId: currentSessionId,
        data: `\x1b[<0;${cell.col};${cell.row}M\x1b[<0;${cell.col};${cell.row}m`,
      })
      return true
    }

    const startRemoteSelection = (point: Pick<Touch, 'clientX' | 'clientY'>): boolean => {
      if (!isiOS || !appMouseRef.current) return false
      const cell = getTouchCell(point)
      if (!cell) return false

      remoteSelectionActive = true
      remoteSelectionLastCell = cell
      disableTextareaIfIdle()
      triggerHaptic()
      return sendMouseToApp(0, cell, 'M')
    }

    const dragRemoteSelection = (touch: Touch): boolean => {
      const cell = getTouchCell(touch)
      if (!cell) return false
      if (
        remoteSelectionLastCell &&
        remoteSelectionLastCell.col === cell.col &&
        remoteSelectionLastCell.row === cell.row
      ) {
        return true
      }

      remoteSelectionLastCell = cell
      return sendMouseToApp(32, cell, 'M')
    }

    const endRemoteSelection = (touch: Touch | undefined): boolean => {
      const cell = touch ? getTouchCell(touch) : remoteSelectionLastCell
      remoteSelectionActive = false
      remoteSelectionLastCell = null
      if (!cell) return false
      return sendMouseToApp(0, cell, 'm')
    }

    const resetTouchState = () => {
      clearLongPressTimer()
      remoteSelectionActive = false
      remoteSelectionLastCell = null
      lastTouchY = null
      velocity = 0
      accumulatedDelta = 0
    }

    const hasActiveSelection = () => {
      if (!isiOS) return false
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed) return false
      const a11yTree = container.querySelector('.xterm-accessibility-tree')
      if (!a11yTree) return false
      const anchor = selection.anchorNode
      const focus = selection.focusNode
      return (!!anchor && a11yTree.contains(anchor)) || (!!focus && a11yTree.contains(focus))
    }

    const maybeClearStaleSelection = () => {
      if (!isiOS || !lastSelectionInsideRef.current) return
      if (!hasActiveSelection()) {
        clearIOSSelectionRef.current?.()
      }
    }

    const handleTouchStart = (e: TouchEvent) => {
      stopMomentum()
      maybeClearStaleSelection()

      // Skip if edge swiping (opening drawer) or drawer is open
      if (isEdgeSwipingRef.current || isDrawerOpen) {
        resetTouchState()
        return
      }

      if (isSelectingTextRef.current) {
        resetTouchState()
        return
      }

      if (
        iosResumeInputStateRef.current === 'armed' &&
        !inTmuxCopyModeRef.current
      ) {
        iosResumeInputStateRef.current = 'idle'
        focusTerminalInput()
      }

      if (e.touches.length === 1) {
        const touch = e.touches[0]
        touchStartPos = { x: touch.clientX, y: touch.clientY }
        touchStartTime = performance.now()
        hasMoved = false
        lastTouchY = touch.clientY
        lastTouchTime = touchStartTime
        velocity = 0
        accumulatedDelta = 0
        lineHeightPx = resolveLineHeight()

        if (isiOS && appMouseRef.current) {
          const startPoint = { clientX: touch.clientX, clientY: touch.clientY }
          longPressTimer = setTimeout(() => {
            longPressTimer = null
            if (hasMoved || isEdgeSwipingRef.current || isDrawerOpen) return
            if (isSelectingTextRef.current || hasActiveSelection()) return
            startRemoteSelection(startPoint)
          }, LONG_PRESS_MS)
        }
      }
    }

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1 || lastTouchY === null) return
      maybeClearStaleSelection()

      // Skip if edge swiping (opening drawer) or drawer is open
      if (isEdgeSwipingRef.current || isDrawerOpen) {
        resetTouchState()
        return
      }

      const now = performance.now()
      const touch = e.touches[0]
      const x = touch.clientX
      const y = touch.clientY

      if (remoteSelectionActive) {
        e.preventDefault()
        e.stopPropagation()
        dragRemoteSelection(touch)
        lastTouchY = y
        lastTouchTime = now
        return
      }

      if (isSelectingTextRef.current || hasActiveSelection()) {
        resetTouchState()
        return
      }

      e.preventDefault()
      e.stopPropagation()

      lastTouchCell = getTouchCell(touch) ?? lastTouchCell

      const dx = Math.abs(x - touchStartPos.x)
      const dy = Math.abs(y - touchStartPos.y)
      if (!hasMoved && (dx > TAP_MOVE_THRESHOLD || dy > TAP_MOVE_THRESHOLD)) {
        hasMoved = true
        clearLongPressTimer()
        disableTextareaIfIdle()
      }

      const deltaY = lastTouchY - y
      const deltaTime = now - lastTouchTime
      lastTouchY = y
      lastTouchTime = now

      if (deltaTime > 0) {
        const instantVelocity = deltaY / deltaTime
        velocity = velocity * 0.7 + instantVelocity * 0.3
      }

      const scrollDelta = consumeTouchScrollDelta(
        accumulatedDelta,
        deltaY,
        lineHeightPx,
      )
      accumulatedDelta = scrollDelta.remainder
      if (scrollDelta.lines !== 0) {
        sendScrollToTmux(scrollDelta.lines)
      }
    }

    const handleTouchEnd = (e: TouchEvent) => {
      const endVelocity = velocity
      const touchDuration = performance.now() - touchStartTime
      clearLongPressTimer()

      if (remoteSelectionActive) {
        endRemoteSelection(e.changedTouches[0])
        resetTouchState()
        e.preventDefault()
        e.stopPropagation()
        return
      }

      resetTouchState()

      // Skip if edge swiping (opening drawer) or drawer is open - let document handler process
      if (isEdgeSwipingRef.current || isDrawerOpen) {
        return
      }

      const activeSelection = hasActiveSelection()
      if (isSelectingTextRef.current && !activeSelection) {
        clearIOSSelectionRef.current?.()
      }

      // If selecting text, let iOS handle the tap naturally to dismiss selection
      // Don't preventDefault - that breaks iOS selection dismissal
      // We'll swallow the synthetic mouse event instead to protect tmux
      if (isSelectingTextRef.current || activeSelection) {
        if (inTmuxCopyModeRef.current) {
          swallowNextMouseRef.current = true
        }
        return
      }

      if (!hasMoved) {
        if (isiOS && touchDuration >= LONG_PRESS_MS) return
        if (appMouseRef.current) {
          const touch = e.changedTouches[0]
          if (touch && sendTapClickToApp(touch)) {
            focusTerminalInput()
            e.preventDefault()
            e.stopPropagation()
            return
          }
        }
        // If in copy-mode, prevent tap from reaching xterm.js (which would send click to tmux and exit copy-mode)
        if (inTmuxCopyModeRef.current) {
          e.preventDefault()
          e.stopPropagation()
          swallowNextMouseRef.current = true
          return
        }
        focusTerminalInput()
        return
      }

      const initialMomentumVelocity = normalizeTouchMomentumVelocity(endVelocity)
      if (initialMomentumVelocity !== 0) {
        let currentVelocity = initialMomentumVelocity
        let lastFrameTime = performance.now()

        const animateMomentum = () => {
          const now = performance.now()
          const deltaTime = now - lastFrameTime
          lastFrameTime = now

          const distance = currentVelocity * deltaTime
          const scrollDelta = consumeTouchScrollDelta(
            accumulatedDelta,
            distance,
            lineHeightPx,
            TOUCH_SCROLL_MAX_LINES_PER_FRAME,
          )
          accumulatedDelta = scrollDelta.remainder
          if (scrollDelta.lines !== 0) {
            sendScrollToTmux(scrollDelta.lines)
          }

          currentVelocity *= Math.pow(TOUCH_SCROLL_MOMENTUM_DECAY, deltaTime / 16.67)

          if (Math.abs(currentVelocity) > 0.04) {
            momentumAnimationId = requestAnimationFrame(animateMomentum)
          } else {
            momentumAnimationId = null
          }
        }

        momentumAnimationId = requestAnimationFrame(animateMomentum)
      }
    }

    // Swallow synthetic mouse events after iOS selection dismissal to protect tmux
    const handleMouseDown = (e: MouseEvent) => {
      if (swallowNextMouseRef.current) {
        e.preventDefault()
        e.stopPropagation()
        swallowNextMouseRef.current = false
      }
    }

    const startOptions: AddEventListenerOptions = { passive: true, capture: true }
    const moveOptions: AddEventListenerOptions = { passive: false, capture: true }
    const endOptions: AddEventListenerOptions = { passive: false, capture: true } // Need passive: false to preventDefault in copy-mode
    const mouseOptions: AddEventListenerOptions = { capture: true }
    container.addEventListener('touchstart', handleTouchStart, startOptions)
    container.addEventListener('touchmove', handleTouchMove, moveOptions)
    container.addEventListener('touchend', handleTouchEnd, endOptions)
    container.addEventListener('mousedown', handleMouseDown, mouseOptions)

    return () => {
      container.removeEventListener('touchstart', handleTouchStart, startOptions)
      container.removeEventListener('touchmove', handleTouchMove, moveOptions)
      container.removeEventListener('touchend', handleTouchEnd, endOptions)
      container.removeEventListener('mousedown', handleMouseDown, mouseOptions)
      clearLongPressTimer()
      // Re-enable textarea on cleanup
      const cleanupTextarea = getTextarea()
      if (cleanupTextarea) {
        cleanupTextarea.disabled = false
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- use session?.id and refs to avoid re-running on unrelated changes
  }, [session?.id, containerRef, terminalRef, isiOS, isMobileLayout, isDrawerOpen, fontSize, lineHeight])

  const handleSendKey = useCallback(
    (key: string) => {
      if (!session || isReadOnly || connectionStatus !== 'connected') return
      if (inTmuxCopyModeRef.current) {
        setTmuxCopyMode(false)
        sendMessage({
          type: 'terminal-input',
          sessionId: session.id,
          data: key,
          exitCopyMode: true,
        })
        return
      }
      sendMessage({ type: 'terminal-input', sessionId: session.id, data: key })
    },
    [
      session,
      isReadOnly,
      connectionStatus,
      sendMessage,
      inTmuxCopyModeRef,
      setTmuxCopyMode,
    ]
  )

  // The on-screen Enter key sends the message too, which ends voice input.
  const [submitSignal, setSubmitSignal] = useState(0)
  const handleControlKey = useCallback(
    (key: string) => {
      if (isSubmitKey(key)) setSubmitSignal((value) => value + 1)
      handleSendKey(key)
    },
    [handleSendKey]
  )

  // Deliver pasted text as a single bracketed paste (server routes it through
  // tmux paste-buffer -p) so multi-line content isn't auto-submitted line-by-line.
  const handlePasteText = useCallback(
    (text: string) => {
      if (!session || isReadOnly || !isInputReady) return
      // Exit tmux copy-mode first: a paste-buffer into a pane still in copy-mode
      // is swallowed by the copy-mode key table instead of reaching the program.
      if (inTmuxCopyModeRef.current) {
        sendMessage({ type: 'tmux-cancel-copy-mode', sessionId: session.id })
        setTmuxCopyMode(false)
      }
      sendMessage({ type: 'terminal-paste', sessionId: session.id, data: text })
    },
    [session, isReadOnly, isInputReady, sendMessage, inTmuxCopyModeRef, setTmuxCopyMode]
  )

  const handleRefocus = useCallback(() => {
    const container = containerRef.current
    if (!container) return
    const textarea = container.querySelector('.xterm-helper-textarea') as HTMLTextAreaElement | null
    if (textarea) {
      textarea.removeAttribute('disabled')
      textarea.focus()
    }
  }, [containerRef])

  // Enter text mode: exit copy-mode and focus input (for keyboard button)
  const handleEnterTextMode = useCallback(() => {
    if (!session || isReadOnly || !isInputReady) return
    if (inTmuxCopyModeRef.current) {
      sendMessage({ type: 'tmux-cancel-copy-mode', sessionId: session.id })
      setTmuxCopyMode(false)
    }
    const container = containerRef.current
    if (!container) return
    const textarea = container.querySelector('.xterm-helper-textarea') as HTMLTextAreaElement | null
    if (textarea) {
      textarea.removeAttribute('disabled')
      textarea.focus()
    }
  }, [session, isReadOnly, isInputReady, sendMessage, containerRef, inTmuxCopyModeRef, setTmuxCopyMode])

  // Touch devices can't drag-select the xterm canvas, so snapshot the buffer
  // into a sheet where native long-press selection works. The on-screen text
  // shows immediately; tmux scrollback replaces it once the server replies.
  const handleOpenTextSheet = useCallback(() => {
    const terminal = terminalRef.current
    if (!terminal || !session) return
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
    setTerminalTextSnapshot(readTerminalText(terminal))
    sendMessage({ type: 'tmux-capture-text', sessionId: session.id })
  }, [terminalRef, session, sendMessage])

  const handleCloseTextSheet = useCallback(() => setTerminalTextSnapshot(null), [])

  const isTextSheetOpen = terminalTextSnapshot !== null
  useEffect(() => {
    if (!isTextSheetOpen || !session) return
    const sessionId = session.id
    return subscribe((message) => {
      if (message.type !== 'terminal-text' || message.sessionId !== sessionId) return
      if (!message.ok || !message.text?.trim()) return
      const text = normalizeCapturedText(message.text)
      setTerminalTextSnapshot((current) => (current === null ? current : text))
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps -- use session?.id to avoid re-subscribing on session data changes
  }, [isTextSheetOpen, session?.id, subscribe])

  // A snapshot belongs to the session it was taken from.
  useEffect(() => {
    setTerminalTextSnapshot(null)
  }, [session?.id])

  const isKeyboardVisible = useCallback(() => {
    if (typeof document === 'undefined') return false
    const container = containerRef.current
    if (!container) return false
    const textarea = container.querySelector('.xterm-helper-textarea') as HTMLTextAreaElement | null
    if (textarea && document.activeElement === textarea) {
      return true
    }

    const activeElement = document.activeElement
    const inputActive =
      typeof HTMLInputElement !== 'undefined' && activeElement instanceof HTMLInputElement
    const textareaActive =
      typeof HTMLTextAreaElement !== 'undefined' && activeElement instanceof HTMLTextAreaElement
    if (inputActive || textareaActive) {
      return false
    }
    if (activeElement && (activeElement as HTMLElement).isContentEditable) {
      return false
    }

    return !!document.documentElement?.classList?.contains('keyboard-visible')
  }, [containerRef])

  useEffect(() => {
    if (!isiOS) return
    const container = containerRef.current
    if (!container) return

    const a11yRoot = container.querySelector('.xterm-accessibility') as HTMLElement | null
    const a11yTree = container.querySelector('.xterm-accessibility-tree') as HTMLElement | null
    if (!a11yRoot || !a11yTree) return

    const updatePointerEvents = () => {
      const textarea = container.querySelector('.xterm-helper-textarea') as HTMLTextAreaElement | null
      const keyboardVisible = textarea ? document.activeElement === textarea : false
      if (keyboardVisible && !isSelectingTextRef.current) {
        a11yRoot.style.pointerEvents = 'none'
        a11yTree.style.pointerEvents = 'none'
      } else {
        a11yRoot.style.removeProperty('pointer-events')
        a11yTree.style.removeProperty('pointer-events')
      }
    }

    updatePointerEvents()

    document.addEventListener('focusin', updatePointerEvents)
    document.addEventListener('focusout', updatePointerEvents)
    return () => {
      document.removeEventListener('focusin', updatePointerEvents)
      document.removeEventListener('focusout', updatePointerEvents)
    }
  }, [containerRef, isiOS, isSelectingText])

  // While the hibernation overlay is up, mark the terminal underneath as `inert`
  // rather than just `aria-hidden`: inert also drops its xterm helper textarea out
  // of the tab order, so focus can't land on a hidden, unreachable element.
  useEffect(() => {
    const container = containerRef.current
    if (container) {
      container.inert = !!hibernatingSession
    }
  }, [containerRef, hibernatingSession])

  return (
    <section
      className={`flex min-w-0 flex-1 flex-col bg-base terminal-mobile-overlay md:relative md:inset-auto ${isiOS ? 'ios-native-term-selection' : ''}`}
      data-testid="terminal-panel"
    >
      {/* Mobile header - always show on mobile for drawer access */}
      <div className="flex w-full min-w-0 min-h-[52px] shrink-0 items-center justify-between border-b border-border bg-elevated px-[6px] md:h-10 md:min-h-0 md:px-3">
        <div className="flex min-w-0 items-center gap-[7px] md:gap-3">
          <button
            onClick={() => setIsDrawerOpen(true)}
            className="flex size-[44px] shrink-0 items-center justify-center rounded-full text-secondary transition-all hover:bg-hover hover:text-primary active:scale-95 md:hidden"
            aria-label={t('terminal.openMenu')}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              className="h-5 w-5"
              aria-hidden="true"
            >
              <path d="M4 9h16M4 15h16" />
            </svg>
          </button>
          {session ? (
            <div className="flex min-w-[72px] flex-col items-start gap-px leading-none md:min-w-0 md:flex-row md:items-baseline md:gap-3 md:leading-normal">
              {isRenaming ? (
                <input
                  ref={renameInputRef}
                  type="text"
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onBlur={handleRenameSubmit}
                  onKeyDown={handleRenameKeyDown}
                  className="w-full max-w-[112px] rounded border border-border bg-surface px-2 py-0.5 text-sm font-medium text-primary outline-none focus:border-accent md:max-w-[200px]"
                />
              ) : (
                <span className="max-w-[112px] truncate text-sm font-medium text-primary md:max-w-none">
                  {session.agentSessionName || session.name}
                </span>
              )}
              <span className={`shrink-0 text-[10px] md:hidden ${connectionStatus !== 'connected' ? 'text-approval' : statusClass[session.status]}`}>
                {connectionStatus !== 'connected' ? connectionText[connectionStatus] : statusText[session.status]}
              </span>
              <span className={`hidden shrink-0 text-xs md:inline ${statusClass[session.status]}`}>
                {statusText[session.status]}
              </span>
            </div>
          ) : hibernatingSession ? (
            <div className="flex min-w-0 flex-col items-start gap-px leading-none md:flex-row md:items-baseline md:gap-2 md:leading-normal">
              <span className="max-w-[112px] truncate text-sm font-medium text-primary md:max-w-none">
                {hibernatingDisplayName}
              </span>
              <span className="text-[10px] font-medium text-blue-400 md:rounded-full md:bg-blue-500/15 md:px-1.5 md:py-0.5 md:uppercase md:tracking-wide">
                {t('session.hibernating')}
              </span>
            </div>
          ) : (
            <span className="text-sm font-medium text-primary md:hidden">
              {t('terminal.sessions')}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-[4px] md:gap-1.5">
          {connectionStatus !== 'connected' && (
            <span className="hidden text-xs text-approval md:inline">
              {connectionText[connectionStatus]}
            </span>
          )}

          {/* New session button - mobile only (desktop has it in header) */}
          <button
            onClick={onNewSession}
            className="flex size-[44px] items-center justify-center rounded bg-accent text-accent-foreground transition-all hover:bg-accent/90 active:scale-95 md:hidden"
            title={`${t('terminal.newSession')} (${modDisplay}N)`}
            aria-label={t('terminal.newSession')}
          >
            <PlusIcon width={16} height={16} />
          </button>

          {hibernatingSession && (
            <button
              onClick={() => onResumeSession(hibernatingSession.sessionId)}
              className="btn btn-primary h-[44px] px-3 text-xs md:hidden"
            >
              {t('common.wake')}
            </button>
          )}

          {onOpenPorts && (
            <button
              type="button"
              onClick={onOpenPorts}
              className="flex size-[44px] items-center justify-center rounded border border-border bg-surface text-secondary transition-all hover:bg-hover hover:text-primary active:scale-95 md:size-7"
              title={t('ports.title')}
              aria-label={t('ports.title')}
              data-testid="mobile-open-ports"
            >
              <Globe01Icon width={16} height={16} />
            </button>
          )}

          {session && (
            <button
              type="button"
              onClick={() => {
                fileViewer.openManager()
              }}
              className="flex size-[44px] items-center justify-center rounded border border-border bg-surface text-secondary transition-all hover:bg-hover hover:text-primary active:scale-95 md:size-7"
              title={t('files.title')}
              aria-label={t('files.title')}
              data-testid="open-file-manager"
            >
              <FolderIcon width={16} height={16} />
            </button>
          )}

          <button
            type="button"
            onClick={toggleTheme}
            className="flex size-[44px] items-center justify-center rounded border border-border bg-surface text-secondary transition-all hover:bg-hover hover:text-primary active:scale-95 md:size-7"
            title={theme === 'dark' ? t('theme.switchToLight') : t('theme.switchToDark')}
            aria-label={theme === 'dark' ? t('theme.switchToLight') : t('theme.switchToDark')}
            data-testid="theme-toggle"
          >
            {theme === 'dark' ? <SunIcon width={16} height={16} /> : <Moon01Icon width={16} height={16} />}
          </button>

          {/* Session actions menu */}
          {(session || onSignOut || onSwitchSlot) && (
            <div className="relative" ref={moreMenuRef}>
              <button
                onClick={() => setShowMoreMenu(!showMoreMenu)}
                className="flex size-[44px] items-center justify-center rounded border border-border bg-surface text-secondary transition-all hover:bg-hover hover:text-primary active:scale-95 md:size-7"
                title={t('terminal.more')}
                aria-label={t('terminal.more')}
              >
                <DotsVerticalIcon width={16} height={16} />
              </button>

              {showMoreMenu && (
                <div className="absolute right-0 top-full mt-1 z-20 min-w-[140px] rounded-md border border-border bg-elevated shadow-lg py-1">
                  {session && canControl && (
                    <button
                      onClick={handleStartRename}
                      className="flex min-h-[44px] w-full items-center gap-2 px-3 py-2 text-left text-sm text-secondary hover:bg-hover hover:text-primary"
                    >
                      <Edit05Icon width={14} height={14} />
                      {t('session.rename')}
                    </button>
                  )}
                  {canHibernate && (
                    <button
                      onClick={handleHibernateSession}
                      className="flex min-h-[44px] w-full items-center gap-2 px-3 py-2 text-left text-sm text-secondary hover:bg-hover hover:text-primary"
                    >
                      <ArchiveIcon width={14} height={14} />
                      {t('session.hibernate')}
                    </button>
                  )}
                  {session?.agentType && canControl && onSwitchToAcp && (
                    <button
                      type="button"
                      disabled={isSwitching}
                      data-testid="terminal-switch-to-acp"
                      onClick={() => {
                        setShowMoreMenu(false)
                        onSwitchToAcp(session.id)
                      }}
                      className="flex min-h-[44px] w-full items-center gap-2 whitespace-nowrap px-3 py-2 text-left text-sm text-secondary hover:bg-hover hover:text-primary disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <MessageSquare01Icon width={14} height={14} />
                      切为 ACP 聊天
                    </button>
                  )}
                  <button
                    onClick={() => {
                      onOpenSettings()
                      setShowMoreMenu(false)
                    }}
                    className="flex min-h-[44px] w-full items-center gap-2 px-3 py-2 text-left text-sm text-secondary hover:bg-hover hover:text-primary"
                  >
                    <Settings01Icon width={14} height={14} />
                    {t('terminal.settings')}
                  </button>
                  {session && canControl && (
                    <button
                      type="button"
                      disabled={isSwitching}
                      onClick={handleRequestEndSession}
                      className="flex min-h-[44px] w-full items-center gap-2 border-t border-border px-3 py-2 text-left text-sm text-danger hover:bg-danger/10 disabled:cursor-not-allowed disabled:opacity-40"
                      title={`${t('terminal.kill')} (${modDisplay}X)`}
                    >
                      <XCloseIcon width={14} height={14} />
                      {t('terminal.killConfirmTitle')}
                    </button>
                  )}
                  {onSwitchSlot && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowMoreMenu(false)
                        onSwitchSlot()
                      }}
                      className="flex min-h-[44px] w-full items-center justify-between gap-2 border-t border-border px-3 py-2 text-left text-sm text-secondary hover:bg-hover hover:text-primary"
                    >
                      <span className="flex items-center gap-2 whitespace-nowrap">
                        <SwitchHorizontal01Icon width={14} height={14} />
                        {t('settings.switchSlot')}
                      </span>
                      {slotName && <span className="max-w-[80px] truncate text-[10px] text-muted">{slotName}</span>}
                    </button>
                  )}
                  {onSignOut && (
                    <button
                      onClick={() => {
                        setShowMoreMenu(false)
                        onSignOut()
                      }}
                      className="flex min-h-[44px] w-full items-center justify-between gap-2 border-t border-border px-3 py-2 text-left text-sm text-danger hover:bg-danger/10"
                      title={authUsername ? t('terminal.signedInAs', { username: authUsername }) : t('terminal.signOut')}
                    >
                      <span>{t('terminal.signOut')}</span>
                      {authUsername && <span className="max-w-[80px] truncate text-[10px] text-muted">{authUsername}</span>}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {fileViewer.viewer}

      {/* Terminal content - always rendered so ref is attached */}
      <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden" {...pathDropProps}>
        {isPathOver && <PathDropHint mode={dropKind ?? 'path'} />}
        {/* Theme background on the container so the .xterm padding ring
            matches the terminal — xterm.js 6.0 no longer paints the viewport
            with the theme background (black-border regression on mobile). */}
        <div
          ref={containerRef}
          id="active-terminal-screen"
          className="agentboard-terminal absolute inset-0"
          style={{ backgroundColor: terminalTheme.background, right: session ? 14 : 0 }}
        />
        {session && !isReadOnly && speechEnabled && (
          <VoiceFloatingButton
            key={session.id}
            terminalRef={terminalRef}
            containerRef={containerRef}
            onInput={handleSendKey}
            submitSignal={submitSignal}
            disabled={connectionStatus !== 'connected' || !isInputReady}
          />
        )}
        {session && !isReadOnly && (
          <TerminalScrollbar
            key={`${session.id}:${connectionEpoch}`}
            sessionId={session.id}
            enabled={connectionStatus === 'connected' && isInputReady}
            sendMessage={sendMessage}
            metrics={scrollback}
          />
        )}
        {isSwitching && session && (
          <div
            role="status"
            aria-live="polite"
            className="absolute top-2 left-2 z-50 flex items-center gap-1.5 rounded-lg bg-black/60 px-2.5 py-1.5 text-xs text-white/90 shadow-lg backdrop-blur-md"
          >
            <svg className="h-3 w-3 animate-spin" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
            </svg>
            {t('common.loading')}
          </div>
        )}
        {pendingClipboardOffer && session && (
          <div className={`absolute ${showScrollButton && !isSelectingText ? 'bottom-20' : 'bottom-8'} left-1/2 z-30 flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-2 rounded-lg border border-border bg-elevated/95 px-2 py-2 shadow-lg backdrop-blur-sm md:left-auto md:right-4 md:translate-x-0`}>
            <span className="max-w-[12rem] truncate text-xs text-secondary md:max-w-[18rem]">
              {t('terminal.selectionReady')}
            </span>
            <button
              type="button"
              onClick={copyPendingClipboardOffer}
              className="flex h-8 shrink-0 items-center justify-center gap-1.5 rounded bg-accent px-2.5 text-xs font-medium text-accent-foreground hover:bg-accent/90 active:scale-95 transition-all"
              title={t('terminal.copySelection')}
              aria-label={t('terminal.copySelection')}
            >
              <Copy01Icon width={14} height={14} />
              {t('terminal.copy')}
            </button>
            <button
              type="button"
              onClick={dismissPendingClipboardOffer}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded border border-border text-secondary hover:bg-hover hover:text-primary active:scale-95 transition-all"
              title={t('terminal.dismiss')}
              aria-label={t('terminal.dismiss')}
            >
              <XCloseIcon width={14} height={14} />
            </button>
          </div>
        )}
        {!session && (
          <div className="absolute inset-0 flex items-center justify-center text-sm text-muted">
            {hibernatingSession ? null : t('terminal.selectSession')}
          </div>
        )}
        {session && isReadOnly && (
          <div className="absolute inset-0 flex items-center justify-center text-center text-sm text-muted">
            {t('terminal.remoteReadOnly')}
          </div>
        )}
        {hibernatingSession && (
          <HibernatingSessionView session={hibernatingSession} onResume={onResumeSession} onMoveToHistory={onMoveToHistory} />
        )}
        {/* Scroll to bottom button */}
        {showScrollButton && session && !isSelectingText ? (
          <button
            type="button"
            onClick={scrollToBottom}
            className="absolute bottom-8 left-1/2 z-20 flex h-10 px-4 items-center justify-center gap-1.5 rounded-full bg-blue-600/90 text-white shadow-lg hover:bg-blue-600 active:scale-95 transition-all"
            style={{ transform: 'translateX(-50%)' }}
            title={t('terminal.scrollBottom')}
            aria-label={t('terminal.scrollBottom')}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 5v14M5 12l7 7 7-7" />
            </svg>
            <span className="text-sm font-medium">{t('terminal.jumpBottom')}</span>
          </button>
        ) : null}

      </div>

      {/* Mobile terminal control strip. */}
      {session && (
        <TerminalControls
          onSendKey={handleControlKey}
          onPasteText={handlePasteText}
          disabled={connectionStatus !== 'connected' || isReadOnly || !isInputReady}
          sessions={sessions.map(s => ({ id: s.id, name: s.name, status: s.status }))}
          currentSessionId={session.id}
          agentType={session.agentType}
          onSelectSession={onSelectSession}
          hideSessionSwitcher
          onRefocus={handleRefocus}
          isKeyboardVisible={isKeyboardVisible}
          onEnterTextMode={handleEnterTextMode}
          onSelectText={handleOpenTextSheet}
          onUploadFiles={terminalUploadTarget ? handleMobileUploadFiles : undefined}
        />
      )}

      {terminalTextSnapshot !== null && (
        <TerminalTextSheet
          text={terminalTextSnapshot}
          fontFamily={fontFamily}
          onClose={handleCloseTextSheet}
        />
      )}

      {/* Mobile session drawer */}
      {(isMobileLayout || isiOS) && (
        <SessionDrawer
          isOpen={isDrawerOpen}
          onClose={() => setIsDrawerOpen(false)}
          sessions={sessions}
          activeAgentSessions={activeAgentSessions}
          hibernatingSessions={hibernatingSessions}
          historySessions={historySessions}
          selectedSessionId={session?.id ?? null}
          selectedHibernatingSessionId={hibernatingSession?.sessionId ?? null}
          onSelect={onSelectSession}
          onSelectHibernating={onSelectHibernatingSession}
          onRename={onRenameSession}
          onResume={onResumeSession}
          onHibernate={onHibernateSession}
          onMoveToHistory={onMoveToHistory}
          onNewSession={onNewSession}
          onOpenSettings={onOpenSettings}
          onOpenPorts={onOpenPorts}
          slotName={slotName}
          onSwitchSlot={onSwitchSlot}
          onMoveToSlot={onMoveToSlot}
          loading={loading}
          error={error}
        />
      )}

      {/* Kill session confirmation modal */}
      {showEndConfirm && session && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="mx-4 w-full max-w-sm rounded-lg border border-border bg-elevated p-4 shadow-xl">
            <h3 className="text-base font-medium text-primary mb-2 text-balance">
              {t('terminal.killConfirmTitle')}
            </h3>
            <p className="text-sm text-secondary mb-4 text-pretty">
              {t('terminal.killConfirmBody', { name: session.agentSessionName || session.name })}
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowEndConfirm(false)}
                className="btn py-1.5 px-3 text-sm"
              >
                {t('common.cancel')}
              </button>
              <button
                ref={endSessionButtonRef}
                onClick={handleEndSession}
                className="btn btn-danger py-1.5 px-3 text-sm"
              >
                {t('terminal.killConfirmTitle')}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
