/**
 * FileExplorerPanel.tsx - Docked project tree beside the terminals.
 * Folders expand in place, files preview, and any row drags its path into a terminal.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronDownIcon, ChevronRightIcon, RefreshCw01Icon, XCloseIcon } from '@untitledui-icons/react/line'
import type { ManagedFileEntry, Session } from '@shared/types'
import { listDirectory, type FileApiContext } from '../lib/fileManagerApi'
import { startPathDrag } from '../lib/sessionDrag'
import { getPathLeaf } from '../utils/sessionLabel'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { FolderIcon } from './LocalIcons'
import { useFileViewer } from '../hooks/useFileViewer'
import { subscribeUploadSettled } from '../stores/uploadStore'

interface FileExplorerPanelProps {
  session: Session
  systemUser: string
  onClose: () => void
}

export default function FileExplorerPanel({ session, systemUser, onClose }: FileExplorerPanelProps) {
  const { t } = useAppTranslation()
  const context = useMemo<FileApiContext>(() => ({ sessionId: session.id, systemUser }), [session.id, systemUser])
  const [children, setChildren] = useState<Record<string, ManagedFileEntry[]>>({})
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const fileViewer = useFileViewer(session, systemUser)
  const root = session.projectPath

  const load = useCallback(
    async (path: string) => {
      try {
        const listing = await listDirectory(context, path)
        setChildren((current) => ({ ...current, [path]: listing.entries.filter((entry) => !entry.hidden) }))
        setError(null)
      } catch (loadError) {
        setError(loadError instanceof Error ? loadError.message : String(loadError))
      }
    },
    [context]
  )

  // A different project is a different tree.
  useEffect(() => {
    setChildren({})
    setExpanded(new Set())
    void load(root)
  }, [root, load])

  // Show files uploaded from the file manager in folders this tree has open.
  useEffect(() => subscribeUploadSettled((item, uploadError) => {
    if (uploadError || item.sessionId !== session.id) return
    if (item.parent === root || expanded.has(item.parent)) void load(item.parent)
  }), [expanded, load, root, session.id])

  const refresh = () => {
    void load(root)
    expanded.forEach((path) => void load(path))
  }

  const toggleFolder = (path: string) => {
    const opening = !expanded.has(path)
    setExpanded((current) => {
      const next = new Set(current)
      if (opening) next.add(path)
      else next.delete(path)
      return next
    })
    if (opening && !children[path]) void load(path)
  }

  const renderEntries = (path: string, depth: number) =>
    children[path]?.map((entry) => {
      const isFolder = entry.kind === 'directory'
      const isOpen = expanded.has(entry.path)
      return (
        <div key={entry.path}>
          <button
            type="button"
            draggable
            data-testid="file-tree-row"
            data-path={entry.path}
            onDragStart={(event) => startPathDrag(event, entry.path)}
            onClick={() =>
              isFolder ? toggleFolder(entry.path) : fileViewer.openPreview(entry.path)
            }
            className="flex w-full items-center gap-1 rounded py-1 pr-2 text-left text-xs text-primary hover:bg-hover"
            style={{ paddingLeft: 8 + depth * 12 }}
            title={entry.path}
          >
            {isFolder ? (
              isOpen ? <ChevronDownIcon className="h-3 w-3 shrink-0 text-muted" /> : <ChevronRightIcon className="h-3 w-3 shrink-0 text-muted" />
            ) : (
              <span className="w-3 shrink-0" />
            )}
            {isFolder && <FolderIcon width={13} height={13} className="shrink-0 text-muted" />}
            <span className="truncate">{entry.name}</span>
          </button>
          {isFolder && isOpen && renderEntries(entry.path, depth + 1)}
        </div>
      )
    })

  return (
    <aside className="flex w-72 shrink-0 flex-col border-l border-border bg-sidebar" data-testid="file-explorer-panel">
      <header className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-2">
        <h2 className="min-w-0 flex-1 truncate text-xs font-medium text-primary" title={root}>
          {getPathLeaf(root) ?? root}
        </h2>
        <button type="button" onClick={fileViewer.openManager} className="rounded px-1.5 py-0.5 text-[11px] text-secondary hover:bg-hover hover:text-primary">
          {t('workspace.manageFiles')}
        </button>
        <button type="button" onClick={refresh} aria-label={t('workspace.refreshFiles')} title={t('workspace.refreshFiles')} className="rounded p-1 text-muted hover:bg-hover hover:text-primary">
          <RefreshCw01Icon width={13} height={13} />
        </button>
        <button type="button" onClick={onClose} aria-label={t('workspace.closeFiles')} title={t('workspace.closeFiles')} className="rounded p-1 text-muted hover:bg-hover hover:text-primary">
          <XCloseIcon width={13} height={13} />
        </button>
      </header>
      {error && <p className="shrink-0 px-3 py-2 text-xs text-danger">{error}</p>}
      <div className="min-h-0 flex-1 overflow-y-auto p-1">{renderEntries(root, 0)}</div>
      <p className="shrink-0 border-t border-border px-3 py-1.5 text-[11px] text-muted">{t('workspace.fileHint')}</p>
      {fileViewer.viewer}
    </aside>
  )
}
