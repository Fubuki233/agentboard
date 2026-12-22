/**
 * ExplorerPanel.tsx - The file explorer as a workspace panel, so it can be
 * dragged to either edge, resized by its sash, or stacked as a tab. It shows
 * the selected session's project; its tab closes it like the top-bar toggle.
 */
import { Suspense, lazy, useEffect } from 'react'
import type { IDockviewPanelHeaderProps, IDockviewPanelProps } from 'dockview-react'
import { XCloseIcon } from '@untitledui-icons/react/line'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { FolderIcon } from './LocalIcons'
import { useWorkspaceActions } from './workspaceContext'

// The tree library and file icons load the first time the explorer opens.
const FileExplorerPanel = lazy(() => import('./FileExplorerPanel'))

export function ExplorerPanel({ api }: IDockviewPanelProps) {
  const { explorerSession, systemUser } = useWorkspaceActions()
  useEffect(() => {
    const { setFilePanelCovered } = useWorkspaceStore.getState()
    setFilePanelCovered(!api.isVisible)
    const subscription = api.onDidVisibilityChange(({ isVisible }) => setFilePanelCovered(!isVisible))
    return () => {
      subscription.dispose()
      setFilePanelCovered(false)
    }
  }, [api])
  return (
    <div className="h-full bg-sidebar">
      {explorerSession && (
        <Suspense fallback={null}>
          <FileExplorerPanel session={explorerSession} systemUser={explorerSession.systemUser || systemUser} />
        </Suspense>
      )}
    </div>
  )
}

export function ExplorerTab({ api, containerApi }: IDockviewPanelHeaderProps) {
  const { t } = useAppTranslation()
  return (
    <div className="ab-tab flex h-full items-center gap-1.5 pl-2.5 pr-1" data-testid="explorer-tab">
      <FolderIcon width={13} height={13} className="shrink-0 text-muted" aria-hidden="true" />
      <span className="truncate font-medium">{t('workspace.explorer.title')}</span>
      <button
        type="button"
        data-testid="explorer-tab-close"
        aria-label={t('workspace.closeFiles')}
        title={t('workspace.closeFiles')}
        onClick={(event) => {
          event.stopPropagation()
          if (containerApi.getPanel(api.id)) api.close()
        }}
        className="ab-tab-close flex h-[22px] w-[22px] items-center justify-center rounded"
      >
        <XCloseIcon width={16} height={16} />
      </button>
    </div>
  )
}
