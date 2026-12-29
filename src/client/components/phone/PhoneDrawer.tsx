/**
 * PhoneDrawer.tsx - The desktop's activity bar and side panel, sliding in from the left on
 * phones. Tapping the open view's icon, the backdrop, Escape or a left swipe closes it.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Session } from '@shared/types'
import { useBoardSummary } from '../../hooks/useBoardSummary'
import { useAppTranslation } from '../../i18n/useAppTranslation'
import { useWorkspaceStore, type SidebarView } from '../../stores/workspaceStore'
import type { AccountMenuProps } from '../AccountMenu'
import ActivityBar from '../ActivityBar'
import SidebarPanels from '../SidebarPanels'
import PhoneSessionFooter from './PhoneSessionFooter'

const SWIPE_DISTANCE = 50
const SWIPE_RATIO = 1.5
/** A little longer than the slide in index.css, so the panel is not emptied on its way out. */
const SLIDE_OUT_MS = 300

interface PhoneDrawerProps {
  isOpen: boolean
  onClose: () => void
  sessions: Session[]
  /** The terminal on screen, if it is one. */
  selectedSession: Session | null
  /** The session list, which the app shell connects. */
  sessionList: ReactNode
  /** Session whose project the file panel shows. */
  explorerSession: Session | null
  systemUser: string
  onSelectSession: (sessionId: string) => void
  onNewChat: () => void
  terminalOpen: boolean
  onToggleTerminal: () => void
  onOpenSettings: () => void
  account: AccountMenuProps
}

export default function PhoneDrawer({
  isOpen,
  onClose,
  sessions,
  selectedSession,
  sessionList,
  explorerSession,
  systemUser,
  onSelectSession,
  onNewChat,
  terminalOpen,
  onToggleTerminal,
  onOpenSettings,
  account,
}: PhoneDrawerProps) {
  const { t } = useAppTranslation()
  const drawerRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const { counts } = useBoardSummary(sessions, selectedSession?.id ?? null)
  const sidebarView = useWorkspaceStore((state) => state.sidebarView)
  const showSidebarView = useWorkspaceStore((state) => state.showSidebarView)

  // Out of sight, the ports and monitor panels stop updating.
  const [shown, setShown] = useState(isOpen)
  if (isOpen && !shown) setShown(true)
  useEffect(() => {
    if (isOpen) return
    const timer = setTimeout(() => setShown(false), SLIDE_OUT_MS)
    return () => clearTimeout(timer)
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // Whatever was opened over the drawer, such as a file, closes first.
      if (document.querySelectorAll('[aria-modal="true"]').length > 1) return
      event.preventDefault()
      onClose()
    }
    // On the window, menus inside the drawer have had their turn before it.
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [isOpen, onClose])

  useEffect(() => {
    if (isOpen) {
      previousFocusRef.current = document.activeElement as HTMLElement
      drawerRef.current?.focus()
    } else if (previousFocusRef.current) {
      previousFocusRef.current.focus()
      previousFocusRef.current = null
    }
  }, [isOpen])

  useEffect(() => {
    const drawer = drawerRef.current
    if (!isOpen || !drawer) return
    let startX = 0
    let startY = 0
    const onStart = (event: TouchEvent) => {
      startX = event.touches[0]!.clientX
      startY = event.touches[0]!.clientY
    }
    const onEnd = (event: TouchEvent) => {
      const left = startX - event.changedTouches[0]!.clientX
      const down = Math.abs(event.changedTouches[0]!.clientY - startY)
      if (left < SWIPE_DISTANCE || left <= down * SWIPE_RATIO) return
      if ('vibrate' in navigator) navigator.vibrate(10)
      onClose()
    }
    drawer.addEventListener('touchstart', onStart, { passive: true })
    drawer.addEventListener('touchend', onEnd, { passive: true })
    return () => {
      drawer.removeEventListener('touchstart', onStart)
      drawer.removeEventListener('touchend', onEnd)
    }
  }, [isOpen, onClose])

  const closeThen = (action: () => void) => () => {
    onClose()
    action()
  }
  const selectView = (view: SidebarView) => (view === sidebarView ? onClose() : showSidebarView(view))

  return (
    <>
      <div
        className={`phone-drawer-backdrop ${isOpen ? 'open' : ''}`}
        onClick={onClose}
        aria-hidden="true"
        data-testid="phone-drawer-backdrop"
      />
      <div
        ref={drawerRef}
        className={`phone-drawer ${isOpen ? 'open' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={t('workspace.activity.label')}
        tabIndex={-1}
        data-testid="phone-drawer"
      >
        <ActivityBar
          openView={sidebarView}
          onSelectView={selectView}
          terminalOpen={terminalOpen}
          attentionCount={counts.attention}
          onToggleTerminal={closeThen(onToggleTerminal)}
          onOpenSettings={closeThen(onOpenSettings)}
          account={account}
        />
        <div className="h-full min-w-0 flex-1">
          <SidebarPanels
            view={shown ? sidebarView : null}
            counts={counts}
            sessionList={sessionList}
            sessionsFooter={<PhoneSessionFooter selectedSession={selectedSession} onNewChat={closeThen(onNewChat)} />}
            explorerSession={explorerSession}
            systemUser={systemUser}
            canEmbedPreview={false}
            onSelectSession={(id) => {
              onClose()
              onSelectSession(id)
            }}
          />
        </div>
      </div>
    </>
  )
}
