/**
 * FileExplorerPanel.tsx - Docked VS Code-style explorer beside the terminals.
 * Folders load as they expand; files preview on click; rows drag their path
 * into a terminal or move within the tree; desktop files dropped here upload.
 */
import { useMemo, type DragEvent } from 'react'
import {
  FilePlus02Icon,
  FolderPlusIcon,
  MinusSquareIcon,
  RefreshCw01Icon,
  XCloseIcon,
} from '@untitledui-icons/react/line'
import type { Session } from '@shared/types'
import type { FileApiContext } from '../lib/fileManagerApi'
import { getPathLeaf } from '../utils/sessionLabel'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { useFileViewer } from '../hooks/useFileViewer'
import { captureDataTransfer } from '../lib/uploadEntries'
import { DeleteConfirmDialog } from './explorer/DeleteConfirmDialog'
import { hasOsFiles, osFileDropEffect } from './explorer/ExplorerRow'
import { ExplorerTreeView } from './explorer/ExplorerTreeView'
import { useExplorerTree } from './explorer/useExplorerTree'

interface FileExplorerPanelProps {
  session: Session
  systemUser: string
  /** Shown as a close button; the docked panel closes from its tab instead. */
  onClose?: () => void
}

function HeaderButton({ icon: Icon, label, onClick }: {
  icon: typeof XCloseIcon
  label: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="rounded p-1 text-muted hover:bg-hover hover:text-primary"
    >
      <Icon width={14} height={14} />
    </button>
  )
}

function droppedHere(event: DragEvent): boolean {
  return hasOsFiles(event) && event.currentTarget.contains(event.target as Node)
}

function Explorer({ session, systemUser, onClose }: FileExplorerPanelProps) {
  const { t } = useAppTranslation()
  const context = useMemo<FileApiContext>(() => ({ sessionId: session.id, systemUser }), [session.id, systemUser])
  const fileViewer = useFileViewer(session, systemUser)
  const root = session.projectPath
  const explorer = useExplorerTree(context, root, fileViewer.openPreview)
  const pendingDelete = explorer.pendingDelete

  return (
    <aside
      className="flex h-full w-full flex-col bg-sidebar"
      data-testid="file-explorer-panel"
      // The tree takes drops on itself; the rest of the panel uploads to the project root.
      // Dialogs rendered from here are portaled elsewhere and handle their own drops.
      onDragOver={(event: DragEvent) => {
        if (!droppedHere(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = osFileDropEffect(event.dataTransfer.effectAllowed)
      }}
      onDrop={(event: DragEvent) => {
        if (!droppedHere(event)) return
        event.preventDefault()
        explorer.uploadDrop(captureDataTransfer(event.dataTransfer), root)
      }}
    >
      <header className="flex h-10 shrink-0 items-center gap-0.5 border-b border-border py-1.5 pl-3 pr-1.5">
        <h2 className="min-w-0 flex-1 truncate text-xs font-medium text-primary" title={root}>
          {getPathLeaf(root) ?? root}
        </h2>
        <HeaderButton icon={FilePlus02Icon} label={t('workspace.explorer.newFile')} onClick={() => explorer.startCreate('file')} />
        <HeaderButton icon={FolderPlusIcon} label={t('workspace.explorer.newFolder')} onClick={() => explorer.startCreate('directory')} />
        <HeaderButton icon={RefreshCw01Icon} label={t('workspace.refreshFiles')} onClick={explorer.refresh} />
        <HeaderButton icon={MinusSquareIcon} label={t('workspace.explorer.collapseAll')} onClick={explorer.collapseAll} />
        <button
          type="button"
          onClick={fileViewer.openManager}
          className="rounded px-1.5 py-0.5 text-[11px] text-secondary hover:bg-hover hover:text-primary"
        >
          {t('workspace.manageFiles')}
        </button>
        {onClose && <HeaderButton icon={XCloseIcon} label={t('workspace.closeFiles')} onClick={onClose} />}
      </header>
      {explorer.error && <p className="shrink-0 px-3 py-2 text-xs text-danger" role="alert">{explorer.error}</p>}
      <ExplorerTreeView explorer={explorer} />
      {pendingDelete && (
        <DeleteConfirmDialog
          names={pendingDelete.map((path) => explorer.cache.entry(path).name)}
          onConfirm={() => void explorer.confirmDelete()}
          onCancel={explorer.cancelDelete}
        />
      )}
      {fileViewer.viewer}
    </aside>
  )
}

export default function FileExplorerPanel(props: FileExplorerPanelProps) {
  // A different project or user is a different tree.
  return <Explorer key={`${props.session.id}:${props.session.projectPath}:${props.systemUser}`} {...props} />
}
