/**
 * FilePanel.tsx - Body of a file preview tab. The file manager it can open
 * stays a floating dialog, as do previews opened from inside that manager.
 */
import type { IDockviewPanelProps } from 'dockview-react'
import { useSessionStore } from '../stores/sessionStore'
import { useFileViewer } from '../hooks/useFileViewer'
import { useFileActionsSlot } from './FileActionsSlot'
import FilePreviewContent from './FilePreviewContent'
import PaneDim from './PaneDim'
import { fileTabTitle } from './FileTab'
import type { FileTabParams } from './workspaceContext'

export default function FilePanel({ params, api }: IDockviewPanelProps<FileTabParams>) {
  const session = useSessionStore((state) => state.sessions.find((item) => item.id === params.sessionId)) ?? null
  const fileViewer = useFileViewer(session, params.systemUser)
  const actionsSlot = useFileActionsSlot(api)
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
      />
      {fileViewer.viewer}
      <PaneDim api={api} />
    </div>
  )
}
