/**
 * DesktopSidebar.tsx - The activity bar and the panel it opens: sessions, files,
 * ports or the resource monitor. The panel is resized by its right edge.
 */
import { Suspense, lazy, useEffect, useRef, type ReactNode } from 'react'
import type { Session } from '@shared/types'
import { useBoardSummary } from '../hooks/useBoardSummary'
import { BOARD_COLUMNS, type BoardColumn } from '../lib/sessionBoard'
import { SIDE_PANEL_MAX_WIDTH, SIDE_PANEL_MIN_WIDTH, useSettingsStore } from '../stores/settingsStore'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { useAppTranslation } from '../i18n/useAppTranslation'
import type { AccountMenuProps } from './AccountMenu'
import ActivityBar from './ActivityBar'
import { PanelHeader } from './PanelHeader'
import { PortsPanelContent } from './PortsPanel'
import StatusGlyph from './StatusGlyph'

// The tree library, file icons and chart library load when their panel first opens.
const FileExplorerPanel = lazy(() => import('./FileExplorerPanel'))
const MonitorPanel = lazy(() => import('./monitor/MonitorPanel'))

export const ACTIVITY_BAR_WIDTH = 48

function StatusCounts({ counts }: { counts: Record<BoardColumn, number> }) {
  const { t } = useAppTranslation()
  return (
    <div className="flex items-center gap-[10px] pr-[6px]" data-testid="session-counts">
      {BOARD_COLUMNS.map((column) => (
        <span
          key={column}
          title={t(`workspace.column.${column}`)}
          className={`flex items-center gap-[4px] text-[12px] tabular-nums ${
            column === 'attention' && counts.attention > 0 ? 'font-medium text-approval' : 'text-secondary'
          }`}
        >
          <StatusGlyph column={column} className="!h-[14px] !w-[14px]" />
          <span className="sr-only">{t(`workspace.column.${column}`)}</span>
          {counts[column]}
        </span>
      ))}
    </div>
  )
}

function FilesPanel({ session, systemUser, visible }: { session: Session | null; systemUser: string; visible: boolean }) {
  const { t } = useAppTranslation()
  // Behind another panel the tree stays as it was, instead of loading every project the user passes by.
  const shown = useRef(session)
  if (visible) shown.current = session
  if (!shown.current) {
    return (
      <>
        <PanelHeader title={t('workspace.activity.files')} />
        <p className="px-[16px] py-[12px] text-[12px] text-muted">{t('workspace.explorer.noSession')}</p>
      </>
    )
  }
  return (
    <Suspense fallback={<PanelHeader title={t('workspace.activity.files')} />}>
      <FileExplorerPanel session={shown.current} systemUser={shown.current.systemUser || systemUser} />
    </Suspense>
  )
}

/** Drags the panel's right edge. */
function ResizeHandle() {
  const setSidePanelWidth = useSettingsStore((state) => state.setSidePanelWidth)
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => () => stop.current?.(), [])

  const start = (event: React.MouseEvent) => {
    event.preventDefault()
    const move = (moved: MouseEvent) =>
      setSidePanelWidth(Math.max(SIDE_PANEL_MIN_WIDTH, Math.min(SIDE_PANEL_MAX_WIDTH, moved.clientX - ACTIVITY_BAR_WIDTH)))
    stop.current = () => {
      stop.current = null
      document.removeEventListener('mousemove', move)
      document.removeEventListener('mouseup', end)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    const end = () => stop.current?.()
    document.addEventListener('mousemove', move)
    document.addEventListener('mouseup', end)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }

  return (
    <div
      data-testid="sidebar-resize"
      className="absolute inset-y-0 -right-[4px] z-10 w-[6px] cursor-col-resize bg-transparent transition-colors hover:bg-border active:bg-border"
      onMouseDown={start}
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
  const { t } = useAppTranslation()
  const { counts } = useBoardSummary(sessions, selectedSessionId)
  const width = useSettingsStore((state) => state.sidePanelWidth)
  const collapsed = useWorkspaceStore((state) => state.sidebarCollapsed)
  const sidebarView = useWorkspaceStore((state) => state.sidebarView)
  const view = collapsed ? null : sidebarView
  const filesOpened = useRef(false)
  if (view === 'files') filesOpened.current = true
  // Sessions and files keep their scroll position and open folders behind the other panels.
  const layer = (visible: boolean) => `${visible ? 'flex' : 'hidden'} h-full min-h-0 flex-col`

  return (
    <div className="flex h-full shrink-0">
      <ActivityBar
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
        <div className={layer(view === 'sessions')}>
          <PanelHeader title={t('workspace.activity.sessions')}>
            <StatusCounts counts={counts} />
          </PanelHeader>
          {sessionList}
        </div>
        {filesOpened.current && (
          <div className={layer(view === 'files')}>
            <FilesPanel session={explorerSession} systemUser={systemUser} visible={view === 'files'} />
          </div>
        )}
        {view === 'ports' && (
          <PortsPanelContent withHeader canEmbedPreview={canEmbedPreview} onSelectSession={onSelectSession} />
        )}
        {view === 'monitor' && (
          <Suspense fallback={<PanelHeader title={t('workspace.activity.monitor')} />}>
            <MonitorPanel />
          </Suspense>
        )}
        <ResizeHandle />
      </div>
    </div>
  )
}
