/**
 * FilePanel.tsx - Body of a file editor/preview tab. Tracks dirty state on the
 * Dockview panel params and registers a per-panel save trigger for FileTab's
 * unsaved-close prompt.
 */
import { useCallback, useEffect } from 'react'
import type { IDockviewPanelProps } from 'dockview-react'
import { useSessionStore } from '../stores/sessionStore'
import { useFileViewer } from '../hooks/useFileViewer'
import { useFileActionsSlot } from './FileActionsSlot'
import FilePreviewContent from './FilePreviewContent'
import PaneDim from './PaneDim'
import { fileTabTitle, registerFileTabSaveHandler } from './FileTab'
import type { FileTabParams } from './workspaceContext'

export default function FilePanel({ params, api }: IDockviewPanelProps<FileTabParams>) {
  const session = useSessionStore((state) => state.sessions.find((item) => item.id === params.sessionId)) ?? null
  const fileViewer = useFileViewer(session, params.systemUser)
  const actionsSlot = useFileActionsSlot(api)

  const handleDirtyChange = useCallback(
    (dirty: boolean) => {
      if (Boolean(params.dirty) === dirty && (!dirty || !params.preview)) return
      api.updateParameters({
        dirty,
        ...(dirty && params.preview ? { preview: false } : {}),
      })
    },
    [api, params.dirty, params.preview]
  )

  const handleRegisterSave = useCallback(
    (save: (() => Promise<boolean>) | null) => {
      registerFileTabSaveHandler(api.id, save)
    },
    [api.id]
  )

  useEffect(() => {
    return () => registerFileTabSaveHandler(api.id, null)
  }, [api.id])

  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-base" data-testid="file-panel" data-path={params.path}>
      <FilePreviewContent
        variant="tab"
        actionsSlot={actionsSlot}
        sessionId={params.sessionId}
        systemUser={params.systemUser}
        path={params.path}
        name={fileTabTitle(params.path)}
        line={params.line}
        column={params.column}
        // The manager lives in this panel, so the panel stays open under it.
        onOpenDirectory={fileViewer.openDirectory}
        onShowInFileManager={session ? fileViewer.revealInManager : undefined}
        onDirtyChange={handleDirtyChange}
        onRegisterSave={handleRegisterSave}
      />
      {fileViewer.viewer}
      <PaneDim api={api} />
    </div>
  )
}
