/**
 * DesktopSidebar.tsx - The activity bar and the panel it opens. The panel is resized
 * by its right edge.
 */
import { useEffect, useRef, type ReactNode } from 'react'
import type { Session } from '@shared/types'
import { useBoardSummary } from '../hooks/useBoardSummary'
import { SIDE_PANEL_MAX_WIDTH, SIDE_PANEL_MIN_WIDTH, useSettingsStore } from '../stores/settingsStore'
import { useWorkspaceStore } from '../stores/workspaceStore'
import type { AccountMenuProps } from './AccountMenu'
import ActivityBar from './ActivityBar'
import SidebarPanels from './SidebarPanels'

/**
 * Drags the right edge of the panel it sits in. The panel follows the pointer directly and
 * the setting is saved once, on release: saving on every move renders the open panel again
 * and writes to storage each time. The pointer stays captured, because a page preview
 * under it would otherwise swallow the moves and the release.
 */
function ResizeHandle() {
  const setSidePanelWidth = useSettingsStore((state) => state.setSidePanelWidth)
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => () => stop.current?.(), [])

  const start = (event: React.PointerEvent<HTMLDivElement>) => {
    const handle = event.currentTarget
    const panel = handle.parentElement
    if (event.button !== 0 || !panel) return
    stop.current?.()
    const startX = event.clientX
    const startWidth = panel.offsetWidth
    let width = startWidth
    let frame = 0
    const show = () => {
      frame = 0
      panel.style.width = `${width}px`
    }
    const move = (moved: PointerEvent) => {
      const next = startWidth + moved.clientX - startX
      width = Math.max(SIDE_PANEL_MIN_WIDTH, Math.min(SIDE_PANEL_MAX_WIDTH, next))
      // Several moves can arrive within one frame, and each new width lays the whole page out.
      frame ||= requestAnimationFrame(show)
    }
    const end = () => {
      stop.current = null
      cancelAnimationFrame(frame)
      show()
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('lostpointercapture', end)
      if (width !== startWidth) setSidePanelWidth(width)
    }
    stop.current = end
    handle.addEventListener('pointermove', move)
    // Comes after a release and after a cancelled pointer.
    handle.addEventListener('lostpointercapture', end)
    handle.setPointerCapture(event.pointerId)
  }

  return (
    <div
      data-testid="sidebar-resize"
      className="absolute inset-y-0 -right-[4px] z-10 w-[6px] cursor-col-resize touch-none select-none bg-transparent transition-colors hover:bg-border active:bg-border"
      onPointerDown={start}
    />
  )
}

interface DesktopSidebarProps {
  sessions: Session[]
  selectedSessionId: string | null
  /** The session list, which the app shell connects. */
  sessionList: ReactNode
  /** Session whose project the file panel shows. */
  explorerSession: Session | null
  systemUser: string
  /** The workspace can show a port's page as a tab. */
  canEmbedPreview: boolean
  onSelectSession: (sessionId: string) => void
  onToggleTerminal?: () => void
  onOpenSettings: () => void
  account: AccountMenuProps
}

export default function DesktopSidebar({
  sessions,
  selectedSessionId,
  sessionList,
  explorerSession,
  systemUser,
  canEmbedPreview,
  onSelectSession,
  onToggleTerminal,
  onOpenSettings,
  account,
}: DesktopSidebarProps) {
  const { counts } = useBoardSummary(sessions, selectedSessionId)
  const width = useSettingsStore((state) => state.sidePanelWidth)
  const collapsed = useWorkspaceStore((state) => state.sidebarCollapsed)
  const sidebarView = useWorkspaceStore((state) => state.sidebarView)
  const selectView = useWorkspaceStore((state) => state.selectSidebarView)
  const terminalOpen = useWorkspaceStore((state) => state.bottomTerminalOpen)
  const view = collapsed ? null : sidebarView

  return (
    <div className="flex h-full shrink-0">
      <ActivityBar
        openView={view}
        onSelectView={selectView}
        terminalOpen={terminalOpen}
        attentionCount={counts.attention}
        onToggleTerminal={onToggleTerminal}
        onOpenSettings={onOpenSettings}
        account={account}
      />
      <div
        data-testid="side-panel"
        className={`${collapsed ? 'hidden' : 'block'} relative h-full border-r border-border bg-sidebar`}
        style={{ width }}
      >
        <SidebarPanels
          view={view}
          counts={counts}
          sessionList={sessionList}
          explorerSession={explorerSession}
          systemUser={systemUser}
          canEmbedPreview={canEmbedPreview}
          onSelectSession={onSelectSession}
        />
        <ResizeHandle />
      </div>
    </div>
  )
}
