/**
 * SidebarPanels.tsx - The panel the activity bar has chosen: sessions, files, ports or
 * the resource monitor. The desktop sidebar and the phone drawer both hold it.
 */
import { Suspense, lazy, useRef, type ReactNode } from 'react'
import type { Session } from '@shared/types'
import { BOARD_COLUMNS, type BoardColumn } from '../lib/sessionBoard'
import type { SidebarView } from '../stores/workspaceStore'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { PanelHeader } from './PanelHeader'
import { PortsPanelContent } from './PortsPanel'
import StatusGlyph from './StatusGlyph'

// The tree library, file icons and chart library load when their panel first opens.
const FileExplorerPanel = lazy(() => import('./FileExplorerPanel'))
const MonitorPanel = lazy(() => import('./monitor/MonitorPanel'))
const AutomationsPanel = lazy(() => import('./AutomationsPanel'))

function StatusCounts({ counts }: { counts: Record<BoardColumn, number> }) {
  const { t } = useAppTranslation()
  return (
    <div className="flex items-center gap-[12px] pr-[12px] md:gap-[10px] md:pr-[6px]" data-testid="session-counts">
      {BOARD_COLUMNS.map((column) => (
        <span
          key={column}
          title={t(`workspace.column.${column}`)}
          className={`flex items-center gap-[5px] text-[13px] tabular-nums md:gap-[4px] md:text-[12px] ${
            column === 'attention' && counts.attention > 0 ? 'font-medium text-approval' : 'text-secondary'
          }`}
        >
          <StatusGlyph column={column} className="!h-[15px] !w-[15px] md:!h-[14px] md:!w-[14px]" />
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
        <p className="px-[16px] py-[12px] text-[14px] text-muted md:text-[12px]">{t('workspace.explorer.noSession')}</p>
      </>
    )
  }
  return (
    <Suspense fallback={<PanelHeader title={t('workspace.activity.files')} />}>
      <FileExplorerPanel session={shown.current} systemUser={shown.current.systemUser || systemUser} />
    </Suspense>
  )
}

export interface SidebarPanelsProps {
  /** Null while no panel is on show. */
  view: SidebarView | null
  counts: Record<BoardColumn, number>
  /** The session list, which the app shell connects. */
  sessionList: ReactNode
  /** Stays below the scrolling session list. */
  sessionsFooter?: ReactNode
  /** Session whose project the file panel shows. */
  explorerSession: Session | null
  systemUser: string
  /** The workspace can show a port's page as a tab. */
  canEmbedPreview: boolean
  onSelectSession: (sessionId: string) => void
}

export default function SidebarPanels({
  view,
  counts,
  sessionList,
  sessionsFooter,
  explorerSession,
  systemUser,
  canEmbedPreview,
  onSelectSession,
}: SidebarPanelsProps) {
  const { t } = useAppTranslation()
  const filesOpened = useRef(false)
  if (view === 'files') filesOpened.current = true
  // Sessions and files keep their scroll position and open folders behind the other panels.
  const layer = (visible: boolean) => `${visible ? 'flex' : 'hidden'} h-full min-h-0 flex-col`

  return (
    <>
      <div className={layer(view === 'sessions')}>
        <PanelHeader title={t('workspace.activity.sessions')}>
          <StatusCounts counts={counts} />
        </PanelHeader>
        {sessionList}
        {sessionsFooter}
      </div>
      {filesOpened.current && (
        <div className={layer(view === 'files')}>
          <FilesPanel session={explorerSession} systemUser={systemUser} visible={view === 'files'} />
        </div>
      )}
      {view === 'ports' && <PortsPanelContent canEmbedPreview={canEmbedPreview} onSelectSession={onSelectSession} />}
      {view === 'monitor' && (
        <Suspense fallback={<PanelHeader title={t('workspace.activity.monitor')} />}>
          <MonitorPanel systemUser={systemUser} />
        </Suspense>
      )}
      {view === 'automations' && (
        <Suspense fallback={<PanelHeader title={t('workspace.activity.automations')} />}>
          <AutomationsPanel
            systemUser={systemUser}
            defaultCwd={explorerSession?.projectPath}
          />
        </Suspense>
      )}
    </>
  )
}
