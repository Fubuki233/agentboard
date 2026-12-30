/**
 * useExplorerTree.ts - Tree state and file operations behind the docked explorer.
 * Headless Tree owns focus, selection, expansion, keyboard and in-tree drag;
 * this hook feeds it folder listings and runs the file API calls.
 */
import { useEffect, useRef, useState } from 'react'
import { useTree } from '@headless-tree/react'
import {
  dragAndDropFeature,
  expandAllFeature,
  hotkeysCoreFeature,
  selectionFeature,
  syncDataLoaderFeature,
  type ItemInstance,
  type TreeInstance,
} from '@headless-tree/core'
import type { ManagedFileEntry, ManagedFileKind } from '@shared/types'
import {
  copyEntries,
  createFolder,
  deleteEntry,
  listDirectory,
  moveEntries,
  renameEntry,
  type FileApiContext,
} from '../../lib/fileManagerApi'
import { startUpload, subscribeFolderChanged, subscribeUploadSettled } from '../../stores/uploadStore'
import { startDownload } from '../../stores/downloadStore'
import {
  resolveCapturedDrop,
  uploadNodesFromFiles,
  uploadTreeNodes,
  type CapturedDrop,
} from '../../lib/uploadEntries'
import { copyText } from '../../utils/copyText'
import { consumePendingRevealInExplorer, REVEAL_IN_EXPLORER_EVENT } from '../../lib/chatPromptInsert'
import { useAppTranslation } from '../../i18n/useAppTranslation'
import { ExplorerCache } from './explorerCache'
import {
  copyablePaths,
  isSameOrInside,
  joinPath,
  movablePaths,
  parentPath,
  rebasePath,
  relativePath,
  topLevelPaths,
} from './explorerPaths'

export const ROW_HEIGHT = 22
/** Rows a finger can hit. */
export const TOUCH_ROW_HEIGHT = 44
export const INDENT = 12

export type ExplorerItem = ItemInstance<ManagedFileEntry>
export type ExplorerEdit =
  | { mode: 'rename'; path: string }
  | { mode: 'create'; parent: string; kind: ManagedFileKind }
export interface ExplorerClipboard {
  mode: 'copy' | 'move'
  paths: string[]
}

const FEATURES = [syncDataLoaderFeature, selectionFeature, hotkeysCoreFeature, dragAndDropFeature, expandAllFeature]

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

const ids = (items: ExplorerItem[]) => items.map((item) => item.getId())

export function useExplorerTree(ctx: FileApiContext, root: string, openPreview: (path: string) => void) {
  const { t } = useAppTranslation()
  const [, setVersion] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [edit, setEdit] = useState<ExplorerEdit | null>(null)
  const [clipboard, setClipboard] = useState<ExplorerClipboard | null>(null)
  const [pendingDelete, setPendingDelete] = useState<string[] | null>(null)
  const treeRef = useRef<TreeInstance<ManagedFileEntry> | null>(null)
  const scrollToRef = useRef<((path: string) => void) | null>(null)
  const [cache] = useState(() => new ExplorerCache(
    root,
    async (path) => (await listDirectory(ctx, path)).entries.filter((entry) => !entry.hidden),
    () => {
      treeRef.current?.rebuildTree()
      setVersion((version) => version + 1)
    },
    (loadError) => setError(messageOf(loadError, t('files.loadFailed')))
  ))

  const tree = useTree<ManagedFileEntry>({
    rootItemId: root,
    features: FEATURES,
    getItemName: (item) => item.getItemData().name,
    isItemFolder: (item) => item.getItemData().kind === 'directory',
    dataLoader: {
      getItem: (path) => cache.entry(path),
      getChildren: (path) => {
        const children = cache.childPaths(path)
        // Listing happens outside the render that asked for it.
        if (!children) window.setTimeout(() => cache.ensure(path), 0)
        return children ?? []
      },
    },
    indent: INDENT,
    canReorder: false,
    openOnDropDelay: 600,
    canDrop: (items, target) => target.item.isFolder() && movablePaths(ids(items), target.item.getId()).length > 0,
    onDrop: (items, target) => moveInto(ids(items), target.item.getId()),
    scrollToItem: (item) => scrollToRef.current?.(item.getId()),
    hotkeys: {
      customOpen: { hotkey: 'Enter', preventDefault: true, handler: () => openItem(tree.getFocusedItem()) },
      customRename: { hotkey: 'F2', preventDefault: true, handler: () => startRename(tree.getFocusedItem().getId()) },
      customDelete: { hotkey: 'Delete', preventDefault: true, handler: () => requestDelete(targets()) },
      customDeleteMac: { hotkey: 'Meta+Backspace', preventDefault: true, handler: () => requestDelete(targets()) },
      customCut: { hotkey: 'metaorcontrol+KeyX', preventDefault: true, handler: () => cut(targets()) },
      customCopy: { hotkey: 'metaorcontrol+KeyC', preventDefault: true, handler: () => copy(targets()) },
      customPaste: { hotkey: 'metaorcontrol+KeyV', preventDefault: true, handler: () => void paste(targetFolder()) },
    },
  })
  treeRef.current = tree

  // Show uploads (including new empty files and created folders) in folders this tree has listed.
  useEffect(() => {
    const offUpload = subscribeUploadSettled((item, uploadError) => {
      if (uploadError || item.sessionId !== ctx.sessionId) return
      // Dropping on a folder expands it, so its first listing can still be in flight here.
      cache.refreshIfListed(item.parent)
    })
    const offFolder = subscribeFolderChanged((sessionId, parent) => {
      if (sessionId !== ctx.sessionId) return
      cache.refreshIfListed(parent)
    })
    return () => {
      offUpload()
      offFolder()
    }
  }, [cache, ctx.sessionId])

  useEffect(() => {
    let cancelled = false
    const reveal = async (targetPath: string) => {
      if (!targetPath || !isSameOrInside(targetPath, root)) return
      const ancestors: string[] = []
      let current = parentPath(targetPath)
      while (isSameOrInside(current, root) && current !== root) {
        ancestors.unshift(current)
        const next = parentPath(current)
        if (next === current) break
        current = next
      }
      await cache.load(root)
      for (const dir of ancestors) {
        if (cancelled) return
        const item = treeRef.current?.getItemInstance(dir)
        if (item && !item.isExpanded()) item.expand()
        await cache.load(dir)
      }
      if (cancelled) return
      const instance = treeRef.current
      if (!instance) return
      instance.setSelectedItems([targetPath])
      instance.getItemInstance(targetPath).setFocused()
      instance.updateDomFocus()
      scrollToRef.current?.(targetPath)
    }

    const pending = consumePendingRevealInExplorer()
    if (pending) void reveal(pending)

    const onReveal = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string }>).detail
      const targetPath = consumePendingRevealInExplorer() || detail?.path
      if (targetPath) void reveal(targetPath)
    }
    window.addEventListener(REVEAL_IN_EXPLORER_EVENT, onReveal)
    return () => {
      cancelled = true
      window.removeEventListener(REVEAL_IN_EXPLORER_EVENT, onReveal)
    }
  }, [cache, root])

  const entry = (path: string) => cache.entry(path)
  const isFolder = (path: string) => entry(path).kind === 'directory'
  const folderOf = (path: string) => (isFolder(path) ? path : parentPath(path))

  /** Selection when there is one, otherwise the focused row. */
  function targets(): string[] {
    const selected = tree.getState().selectedItems
    if (selected.length) return selected
    const focused = tree.getState().focusedItem
    return focused ? [focused] : []
  }

  /** Folder new items and pastes go to: the focused selected row's folder, else the root. */
  function targetFolder(): string {
    const { focusedItem, selectedItems } = tree.getState()
    return focusedItem && selectedItems.includes(focusedItem) ? folderOf(focusedItem) : root
  }

  function select(paths: string[]) {
    if (!paths.length) return
    tree.setSelectedItems(paths)
    tree.getItemInstance(paths[0]!).setFocused()
    tree.updateDomFocus()
  }

  function expand(path: string) {
    if (path === root) return
    const item = tree.getItemInstance(path)
    if (!item.isExpanded()) item.expand()
    cache.ensure(path)
  }

  async function reload(paths: string[]) {
    await Promise.all([...new Set(paths)].filter((path) => cache.has(path)).map((path) => cache.load(path)))
  }

  function openItem(item: ExplorerItem) {
    if (!item.isFolder()) openPreview(item.getId())
    else if (item.isExpanded()) item.collapse()
    else item.expand()
  }

  function startCreate(kind: ManagedFileKind, at?: string) {
    const parent = at === undefined ? targetFolder() : folderOf(at)
    expand(parent)
    setEdit({ mode: 'create', parent, kind })
  }

  function startRename(path: string | undefined) {
    if (path && path !== root && cache.knows(path)) setEdit({ mode: 'rename', path })
  }

  function cancelEdit() {
    setEdit(null)
    tree.updateDomFocus()
  }

  async function commitEdit(value: string) {
    const current = edit
    const name = value.trim()
    setEdit(null)
    if (!current) return
    setError(null)
    if (current.mode === 'create') {
      try {
        if (current.kind === 'directory') await createFolder(ctx, current.parent, name)
        // An empty upload makes the file; uploads never overwrite an existing name.
        else await startUpload(ctx, current.parent, new File([], name))
        await cache.load(current.parent)
        select([joinPath(current.parent, name)])
      } catch (createError) {
        setError(messageOf(createError, t('files.createFailed')))
        tree.updateDomFocus()
      }
      return
    }
    const parent = parentPath(current.path)
    const next = joinPath(parent, name)
    if (next === current.path) {
      tree.updateDomFocus()
      return
    }
    try {
      await renameEntry(ctx, current.path, name)
      tree.applySubStateUpdate('expandedItems', (expanded) =>
        expanded.map((path) => rebasePath(path, current.path, next) ?? path))
      setClipboard((clip) => clip && {
        ...clip,
        paths: clip.paths.map((path) => rebasePath(path, current.path, next) ?? path),
      })
      await cache.load(parent)
      select([next])
    } catch (renameError) {
      setError(messageOf(renameError, t('files.renameFailed')))
      tree.updateDomFocus()
    }
  }

  function requestDelete(paths: string[]) {
    const top = topLevelPaths(paths).filter((path) => path !== root)
    if (top.length) setPendingDelete(top)
  }

  async function confirmDelete() {
    const paths = pendingDelete
    setPendingDelete(null)
    if (!paths) return
    setError(null)
    // Focus moves to the nearest row that survives, as in VS Code.
    const items = tree.getItems().map((item) => item.getId())
    const gone = (path: string) => paths.some((deleted) => isSameOrInside(path, deleted))
    const firstGone = items.findIndex(gone)
    const neighbour = items.slice(firstGone + 1).find((path) => !gone(path))
      ?? items.slice(0, Math.max(0, firstGone)).reverse().find((path) => !gone(path))
    try {
      for (const path of paths) await deleteEntry(ctx, path)
    } catch (deleteError) {
      setError(messageOf(deleteError, t('files.deleteFailed')))
    }
    setClipboard((current) => current && { ...current, paths: current.paths.filter((path) => !gone(path)) })
    await reload(paths.map(parentPath))
    tree.setSelectedItems([])
    if (neighbour) select([neighbour])
    else tree.updateDomFocus()
  }

  function cut(paths: string[]) {
    const top = topLevelPaths(paths).filter((path) => path !== root)
    if (top.length) setClipboard({ mode: 'move', paths: top })
  }

  function copy(paths: string[]) {
    const top = topLevelPaths(paths).filter((path) => path !== root)
    if (top.length) setClipboard({ mode: 'copy', paths: top })
  }

  async function transfer(mode: 'copy' | 'move', paths: string[], target: string) {
    if (!paths.length) return
    setError(null)
    try {
      const created = await (mode === 'copy' ? copyEntries : moveEntries)(ctx, paths, target)
      if (mode === 'move') setClipboard(null)
      expand(target)
      await reload([target, ...(mode === 'move' ? paths.map(parentPath) : [])])
      select(created)
    } catch (transferError) {
      setError(messageOf(transferError, t('files.transferFailed')))
      await reload([target, ...paths.map(parentPath)])
    }
  }

  async function paste(target: string) {
    if (!clipboard) return
    const paths = clipboard.mode === 'move'
      ? movablePaths(clipboard.paths, target)
      : copyablePaths(clipboard.paths, target)
    await transfer(clipboard.mode, paths, target)
  }

  function moveInto(paths: string[], target: string) {
    return transfer('move', movablePaths(paths, target), target)
  }

  function uploadInto(files: File[], target: string) {
    const nodes = uploadNodesFromFiles(files)
    if (!nodes.length) return
    expand(target)
    // Progress and failures show in the page's upload tray.
    void uploadTreeNodes(ctx, target, nodes, { mode: 'merge' })
  }

  function uploadDrop(captured: CapturedDrop, target: string) {
    if (!captured.entries.length && !captured.files.length) return
    expand(target)
    void resolveCapturedDrop(captured).then((nodes) => {
      if (nodes.length) return uploadTreeNodes(ctx, target, nodes, { mode: 'merge' })
    })
  }

  function copyPaths(paths: string[], relative: boolean) {
    copyText(paths.map((path) => (relative ? relativePath(path, root) : path)).join('\n'))
  }

  function download(paths: string[]) {
    for (const path of paths.filter((item) => !isFolder(item))) {
      void startDownload(ctx, path, entry(path).name).catch(() => {})
    }
  }

  function refresh() {
    setError(null)
    void reload([root, ...cache.loadedFolders()])
  }

  return {
    tree,
    cache,
    root,
    error,
    edit,
    clipboard,
    pendingDelete,
    scrollToRef,
    targetFolder,
    openItem,
    startCreate,
    startRename,
    cancelEdit,
    commitEdit,
    requestDelete,
    confirmDelete,
    cancelDelete: () => {
      setPendingDelete(null)
      tree.updateDomFocus()
    },
    cut,
    copy,
    paste,
    uploadInto,
    uploadDrop,
    copyPaths,
    download,
    refresh,
    collapseAll: () => tree.collapseAll(),
  }
}

export type Explorer = ReturnType<typeof useExplorerTree>
