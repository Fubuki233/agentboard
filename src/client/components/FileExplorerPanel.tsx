/**
 * FileExplorerPanel.tsx - The sidebar's file panel: the selected session's project as a tree.
 * Folders load as they expand; files preview on click; rows drag their path
 * into a terminal or move within the tree; desktop files dropped here upload.
 */
import { useMemo, useState, type DragEvent } from 'react'
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FilePlus02Icon,
  FolderPlusIcon,
  MinusSquareIcon,
  RefreshCw01Icon,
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
import { PanelHeader, PanelIconButton } from './PanelHeader'

interface FileExplorerPanelProps {
  session: Session
  systemUser: string
}

function droppedHere(event: DragEvent): boolean {
  return hasOsFiles(event) && event.currentTarget.contains(event.target as Node)
}

function Explorer({ session, systemUser }: FileExplorerPanelProps) {
  const { t } = useAppTranslation()
  const [folded, setFolded] = useState(false)
  const context = useMemo<FileApiContext>(() => ({ sessionId: session.id, systemUser }), [session.id, systemUser])
  const fileViewer = useFileViewer(session, systemUser)
  const root = session.projectPath
  const explorer = useExplorerTree(context, root, fileViewer.openPreview)
  const pendingDelete = explorer.pendingDelete
  const Chevron = folded ? ChevronRightIcon : ChevronDownIcon
  const create = (kind: 'file' | 'directory') => {
    setFolded(false)
    explorer.startCreate(kind)
  }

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
      <PanelHeader title={t('workspace.activity.files')}>
        <PanelIconButton icon={FilePlus02Icon} label={t('workspace.explorer.newFile')} onClick={() => create('file')} />
        <PanelIconButton icon={FolderPlusIcon} label={t('workspace.explorer.newFolder')} onClick={() => create('directory')} />
        <PanelIconButton icon={RefreshCw01Icon} label={t('workspace.refreshFiles')} onClick={explorer.refresh} />
        <PanelIconButton icon={MinusSquareIcon} label={t('workspace.explorer.collapseAll')} onClick={explorer.collapseAll} />
        <button
          type="button"
          onClick={fileViewer.openManager}
          className="h-[44px] shrink-0 rounded-[6px] px-[8px] text-[14px] text-secondary md:h-[26px] md:text-[12px] transition-colors hover:bg-hover hover:text-primary"
        >
          {t('workspace.manageFiles')}
        </button>
      </PanelHeader>
      <button
        type="button"
        aria-expanded={!folded}
        onClick={() => setFolded((value) => !value)}
        title={root}
        className="flex h-[44px] shrink-0 items-center gap-[6px] pl-[10px] md:h-[30px] pr-[12px] text-left"
      >
        <Chevron width={13} height={13} className="shrink-0 text-muted" />
        <span className="truncate text-[14px] font-medium text-primary md:text-[12px]">{getPathLeaf(root) ?? root}</span>
      </button>
      {explorer.error && <p className="shrink-0 px-[12px] py-[8px] text-[13px] text-danger md:text-[12px]" role="alert">{explorer.error}</p>}
      {!folded && <ExplorerTreeView explorer={explorer} />}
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
