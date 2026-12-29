/**
 * ExplorerTreeView.tsx - Virtualized row list for the docked explorer.
 * Only rows in view (plus overscan) mount. Also hosts the context menu,
 * the new-entry row and drops of desktop files.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent, type InputHTMLAttributes, type MouseEvent } from 'react'
import { useIsMobileLayout } from '../../hooks/useMobileLayout'
import { useAppTranslation } from '../../i18n/useAppTranslation'
import { isMacOS } from '../../utils/device'
import { captureDataTransfer } from '../../lib/uploadEntries'
import { ExplorerContextMenu, type MenuEntry } from './ExplorerContextMenu'
import { ExplorerRow, RowFrame, hasOsFiles, osFileDropEffect, rowStyle } from './ExplorerRow'
import { InlineNameInput } from './InlineNameInput'
import { isSameOrInside, parentPath, scrollTopFor, visibleRange } from './explorerPaths'
import { ROW_HEIGHT, TOUCH_ROW_HEIGHT, type Explorer, type ExplorerItem } from './useExplorerTree'

type Row =
  | { type: 'item'; item: ExplorerItem }
  | { type: 'create'; level: number }

interface MenuState {
  x: number
  y: number
  // Entries the menu acts on; empty when opened on blank space (the root).
  paths: string[]
}

export function ExplorerTreeView({ explorer }: { explorer: Explorer }) {
  const { t } = useAppTranslation()
  const rowHeight = useIsMobileLayout() ? TOUCH_ROW_HEIGHT : ROW_HEIGHT
  const { tree, cache, root, edit, clipboard } = explorer
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const fileUploadInputRef = useRef<HTMLInputElement | null>(null)
  const folderUploadInputRef = useRef<HTMLInputElement | null>(null)
  const uploadTargetRef = useRef<string>(root)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewport, setViewport] = useState(0)
  const [osDropFolder, setOsDropFolder] = useState<string | null>(null)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [draftName, setDraftName] = useState('')

  const items = tree.getItems()
  const rows: Row[] = items.map((item) => ({ type: 'item', item }))
  if (edit?.mode === 'create') {
    const parentIndex = edit.parent === root ? -1 : items.findIndex((item) => item.getId() === edit.parent)
    const level = parentIndex < 0 ? 0 : items[parentIndex]!.getItemMeta().level + 1
    rows.splice(parentIndex + 1, 0, { type: 'create', level })
  }
  const rowsRef = useRef(rows)
  rowsRef.current = rows

  // Stable, so Headless Tree does not re-bind its listeners on every render.
  const setContainer = useCallback((element: HTMLDivElement | null) => {
    scrollRef.current = element
    tree.registerElement(element)
  }, [tree])

  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element) return
    setViewport(element.clientHeight)
    const observer = new ResizeObserver(() => setViewport(element.clientHeight))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // Keyboard focus may land on a row outside the rendered window.
  useEffect(() => {
    explorer.scrollToRef.current = (path) => {
      const element = scrollRef.current
      const index = rowsRef.current.findIndex((row) => row.type === 'item' && row.item.getId() === path)
      if (!element || index < 0) return
      const next = scrollTopFor(index, rowHeight, element.scrollTop, element.clientHeight)
      if (next !== null) {
        element.scrollTop = next
        setScrollTop(next)
      }
    }
  }, [explorer.scrollToRef, rowHeight])

  // Bring the new-entry row into view when it opens.
  useEffect(() => {
    if (edit?.mode !== 'create') return
    setDraftName('')
    const element = scrollRef.current
    const index = rowsRef.current.findIndex((row) => row.type === 'create')
    const next = element && index >= 0 ? scrollTopFor(index, rowHeight, element.scrollTop, element.clientHeight) : null
    if (element && next !== null) element.scrollTop = next
  }, [edit, rowHeight])

  const { start, end } = visibleRange(scrollTop, viewport, rowHeight, rows.length)
  const dnd = tree.getState().dnd
  const dragFolder = dnd?.draggedItems ? dnd.dragTarget?.item.getId() ?? null : null
  const dropFolder = osDropFolder ?? dragFolder
  const cutPaths = clipboard?.mode === 'move' ? clipboard.paths : []
  const selected = new Set(tree.getState().selectedItems)
  const mac = isMacOS()
  const key = (letter: string) => (mac ? `⌘${letter}` : `Ctrl+${letter}`)

  const folderFor = (item: ExplorerItem) => (item.isFolder() ? item.getId() : parentPath(item.getId()))

  const dragOverFolder = (event: DragEvent, folder: string) => {
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = osFileDropEffect(event.dataTransfer.effectAllowed)
    if (osDropFolder !== folder) setOsDropFolder(folder)
  }

  const dropFiles = (event: DragEvent, folder: string) => {
    event.preventDefault()
    event.stopPropagation()
    setOsDropFolder(null)
    explorer.uploadDrop(captureDataTransfer(event.dataTransfer), folder)
  }

  const triggerUpload = (folder: string, mode: 'files' | 'folder') => {
    uploadTargetRef.current = folder
    if (mode === 'folder') folderUploadInputRef.current?.click()
    else fileUploadInputRef.current?.click()
  }

  const openMenu = (event: MouseEvent, item: ExplorerItem | null) => {
    event.preventDefault()
    event.stopPropagation()
    let paths: string[] = []
    if (item) {
      // Right-clicking outside the selection retargets it, as in VS Code.
      if (!selected.has(item.getId())) tree.setSelectedItems([item.getId()])
      item.setFocused()
      paths = selected.has(item.getId()) ? [...selected] : [item.getId()]
    } else {
      tree.setSelectedItems([])
    }
    setMenu({ x: event.clientX, y: event.clientY, paths })
  }

  const closeMenu = () => {
    setMenu(null)
    // Give focus back to the tree unless the chosen action took it (rename, new entry, dialog).
    window.setTimeout(() => {
      if (!document.activeElement || document.activeElement === document.body) tree.updateDomFocus()
    }, 0)
  }

  const menuEntries = (paths: string[]): MenuEntry[] => {
    const anchor = paths[0] ?? root
    const folder = anchor === root ? root : cache.entry(anchor).kind === 'directory' ? anchor : parentPath(anchor)
    const create: MenuEntry[] = [
      { label: t('workspace.explorer.newFile'), onSelect: () => explorer.startCreate('file', folder) },
      { label: t('workspace.explorer.newFolder'), onSelect: () => explorer.startCreate('directory', folder) },
      { label: t('workspace.explorer.uploadFiles'), onSelect: () => triggerUpload(folder, 'files') },
      { label: t('workspace.explorer.uploadFolder'), onSelect: () => triggerUpload(folder, 'folder') },
    ]
    const paste: MenuEntry = {
      label: t('workspace.explorer.paste'),
      shortcut: key('V'),
      disabled: !clipboard?.paths.length,
      onSelect: () => void explorer.paste(folder),
    }
    if (!paths.length) {
      return [...create, 'separator', paste, 'separator',
        { label: t('workspace.explorer.copyPath'), onSelect: () => explorer.copyPaths([root], false) }]
    }
    const hasFile = paths.some((path) => cache.entry(path).kind === 'file')
    return [
      ...create,
      'separator',
      { label: t('workspace.explorer.cut'), shortcut: key('X'), onSelect: () => explorer.cut(paths) },
      { label: t('workspace.explorer.copy'), shortcut: key('C'), onSelect: () => explorer.copy(paths) },
      paste,
      'separator',
      { label: t('workspace.explorer.copyPath'), onSelect: () => explorer.copyPaths(paths, false) },
      { label: t('workspace.explorer.copyRelativePath'), onSelect: () => explorer.copyPaths(paths, true) },
      'separator',
      {
        label: t('workspace.explorer.rename'),
        shortcut: 'F2',
        disabled: paths.length !== 1,
        onSelect: () => explorer.startRename(anchor),
      },
      {
        label: t('workspace.explorer.delete'),
        shortcut: mac ? '⌘⌫' : 'Delete',
        danger: true,
        onSelect: () => explorer.requestDelete(paths),
      },
      'separator',
      { label: t('workspace.explorer.download'), disabled: !hasFile, onSelect: () => explorer.download(paths) },
    ]
  }

  const container = tree.getContainerProps(t('workspace.explorer.tree'))

  return (
    <>
    <div
      {...container}
      ref={setContainer}
      data-testid="file-tree"
      className={`group min-h-0 flex-1 overflow-y-auto overflow-x-hidden py-0.5 outline-none ${
        dropFolder === root ? 'bg-accent/10' : ''
      }`}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      onClick={(event) => {
        if (event.target === event.currentTarget) tree.setSelectedItems([])
      }}
      onContextMenu={(event) => openMenu(event, null)}
      onDragOver={(event: DragEvent) => {
        if (hasOsFiles(event)) dragOverFolder(event, root)
        else container.onDragOver?.(event)
      }}
      onDragLeave={(event: DragEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOsDropFolder(null)
      }}
      onDrop={(event: DragEvent) => {
        if (hasOsFiles(event)) dropFiles(event, root)
        else void container.onDrop?.(event)
      }}
    >
      <div aria-hidden="true" style={{ height: start * rowHeight }} />
      {rows.slice(start, end).map((row) => {
        if (row.type === 'create' && edit?.mode === 'create') {
          return (
            <div key="create" className="relative flex items-center gap-[6px] pr-[8px]" style={rowStyle(row.level, rowHeight)}>
              <RowFrame level={row.level} height={rowHeight} kind={edit.kind} open={false} name={draftName || 'file'}>
                <InlineNameInput
                  initial=""
                  kind={edit.kind}
                  siblings={cache.childNames(edit.parent)}
                  onChange={setDraftName}
                  onCommit={(name) => void explorer.commitEdit(name)}
                  onCancel={explorer.cancelEdit}
                />
              </RowFrame>
            </div>
          )
        }
        if (row.type !== 'item') return null
        const { item } = row
        const path = item.getId()
        const renaming = edit?.mode === 'rename' && edit.path === path
        return (
          <ExplorerRow
            key={path}
            item={item}
            height={rowHeight}
            selected={selected.has(path)}
            dropTarget={dropFolder !== null && dropFolder !== root && isSameOrInside(path, dropFolder)}
            cut={cutPaths.some((cutPath) => isSameOrInside(path, cutPath))}
            renameInput={renaming ? (
              <InlineNameInput
                initial={item.getItemData().name}
                kind={item.getItemData().kind}
                siblings={cache.childNames(parentPath(path))}
                onCommit={(name) => void explorer.commitEdit(name)}
                onCancel={explorer.cancelEdit}
              />
            ) : null}
            onOpenFile={(file) => explorer.openItem(file)}
            onContextMenu={openMenu}
            onFileDragOver={(event, target) => dragOverFolder(event, folderFor(target))}
            onFileDrop={(event, target) => dropFiles(event, folderFor(target))}
          />
        )
      })}
      <div aria-hidden="true" style={{ height: Math.max(0, rows.length - end) * rowHeight }} />
    </div>
    {menu && <ExplorerContextMenu x={menu.x} y={menu.y} entries={menuEntries(menu.paths)} onClose={closeMenu} />}
    <input
      ref={fileUploadInputRef}
      type="file"
      multiple
      hidden
      data-testid="explorer-upload-files-input"
      onChange={(event) => {
        const files = Array.from(event.target.files ?? [])
        event.target.value = ''
        if (files.length) explorer.uploadInto(files, uploadTargetRef.current)
      }}
    />
    <input
      ref={folderUploadInputRef}
      type="file"
      multiple
      hidden
      data-testid="explorer-upload-folder-input"
      {...({ webkitdirectory: '', directory: '' } as InputHTMLAttributes<HTMLInputElement>)}
      onChange={(event) => {
        const files = Array.from(event.target.files ?? [])
        event.target.value = ''
        if (files.length) explorer.uploadInto(files, uploadTargetRef.current)
      }}
    />
    </>
  )
}
