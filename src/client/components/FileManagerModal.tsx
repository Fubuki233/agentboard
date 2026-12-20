// Session file manager: SVAR file explorer wired to the /api/files routes, with
// lazy directory loading from "/" and Agentboard's own preview and path input.
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type DragEvent } from 'react'
import { Filemanager, Willow, WillowDark } from '@svar-ui/react-filemanager'
import type { IApi, IEntity, IParsedEntity } from '@svar-ui/react-filemanager'
import { Locale } from '@svar-ui/react-core'
import { cn as coreZh } from '@svar-ui/core-locales'
import '@svar-ui/react-filemanager/all.css'
import '../vendor/wx-icons/wx-icons.css'
import '../styles/svarFileManager.css'
import { FolderIcon, XCloseIcon } from './LocalIcons'
import type { Session } from '@shared/types'
import { useThemeStore } from '../stores/themeStore'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { useModalFocusRestore } from '../hooks/useModalFocusRestore'
import FilePreviewModal, { fileUrl, type FilePreviewTarget, type ResolvedFileReference } from './FilePreviewModal'
import FilePathInput from './FilePathInput'
import FileManagerActions, { type FileClipboard } from './FileManagerActions'
import FileUploadProgress from './FileUploadProgress'
import { startUpload, subscribeFolderChanged, subscribeUploadSettled, useUploadStore } from '../stores/uploadStore'
import { startDownload } from '../stores/downloadStore'
import {
  captureDataTransfer,
  hasOsFiles,
  osFileDropEffect,
  resolveCapturedDrop,
  uploadNodesFromFiles,
  uploadTreeNodes,
} from '../lib/uploadEntries'
import { resolveTypedFileReference } from '../lib/typedFileReference'
import { ancestorPaths, listingsToEntities, withFolderChain } from '../lib/svarFileTree'
import { fileManagerWords, fileMenuOptions } from '../lib/svarFileManagerLocale'
import {
  copyEntries,
  createFolder,
  deleteEntry,
  listDirectory,
  moveEntries,
  renameEntry,
  type FileApiContext,
} from '../lib/fileManagerApi'

export { formatFileSize } from '../lib/fileManagerFormat'

interface FileManagerModalProps {
  session: Session
  systemUser: string
  initialPreview?: FilePreviewTarget | null
  /** Folder to open instead of the project; may be outside it. */
  initialDirectory?: string | null
  /** File to open the folder of and select. */
  revealPath?: string | null
  onClose: () => void
}

interface InitialTree {
  data: IEntity[]
  panels: NonNullable<ComponentProps<typeof Filemanager>['panels']>
}

function message(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

// Lists `target` and every ancestor so the tree is connected from "/" down.
// Unreadable ancestors are bridged with folder stubs instead of failing.
async function loadChain(ctx: FileApiContext, target: string) {
  const listing = await listDirectory(ctx, target)
  const ancestors = ancestorPaths(listing.path).slice(0, -1)
  const parents = await Promise.all(ancestors.map((path) => listDirectory(ctx, path).catch(() => null)))
  const listings = [...parents.filter((entry) => entry !== null), listing]
  return {
    path: listing.path,
    truncated: listing.truncated,
    entities: withFolderChain(listingsToEntities(listings), ancestorPaths(listing.path)),
  }
}

export default function FileManagerModal({
  session,
  systemUser,
  initialPreview = null,
  initialDirectory = null,
  revealPath = null,
  onClose,
}: FileManagerModalProps) {
  const { t, i18n } = useAppTranslation()
  const theme = useThemeStore((state) => state.theme)
  const ctx = useMemo<FileApiContext>(() => ({ sessionId: session.id, systemUser }), [session.id, systemUser])
  const [initialTree, setInitialTree] = useState<InitialTree | null>(null)
  const [currentPath, setCurrentPath] = useState(session.projectPath)
  const [truncatedPaths, setTruncatedPaths] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [previewFile, setPreviewFile] = useState<FilePreviewTarget | null>(initialPreview)
  const [selection, setSelection] = useState<IParsedEntity[]>([])
  const [clipboard, setClipboard] = useState<FileClipboard | null>(null)
  const uploads = useUploadStore((state) => state.uploads)
  const apiRef = useRef<IApi | null>(null)
  const ctxRef = useRef(ctx)
  ctxRef.current = ctx

  const markTruncated = useCallback((path: string, truncated: boolean) => {
    setTruncatedPaths((previous) => {
      if (previous.has(path) === truncated) return previous
      const next = new Set(previous)
      if (truncated) next.add(path)
      else next.delete(path)
      return next
    })
  }, [])

  useEffect(() => {
    let cancelled = false
    setInitialTree(null)
    const parent = revealPath ? revealPath.slice(0, revealPath.lastIndexOf('/')) || '/' : null
    const start = initialDirectory ?? parent ?? session.projectPath
    // A requested folder can vanish or be unreadable; the project still opens.
    loadChain(ctx, start).catch((startError: unknown) => {
      if (start === session.projectPath) throw startError
      return loadChain(ctx, session.projectPath)
    }).then((chain) => {
      if (cancelled) return
      markTruncated(chain.path, chain.truncated)
      setCurrentPath(chain.path)
      setInitialTree({ data: chain.entities, panels: [{ path: chain.path }] })
    }).catch((loadError: unknown) => {
      if (!cancelled) setError(message(loadError, t('files.loadFailed')))
    })
    return () => { cancelled = true }
  }, [ctx, initialDirectory, markTruncated, revealPath, session.projectPath, t])

  const provideListing = useCallback(async (path: string) => {
    const api = apiRef.current
    if (!api) return
    const listing = await listDirectory(ctxRef.current, path)
    markTruncated(listing.path, listing.truncated)
    await api.exec('provide-data', { id: path, data: listingsToEntities([listing]) })
  }, [markTruncated])

  const navigateTo = useCallback(async (path: string) => {
    const api = apiRef.current
    if (!api) return
    setError(null)
    try {
      // Load lazy ancestors top-down until the target appears in the tree.
      const parents = ancestorPaths(path).slice(0, -1)
      for (const parent of parents) {
        const node = api.getFile(parent)
        if (!node) break
        if (node.lazy) await provideListing(parent)
      }
      const parent = parents.at(-1)
      if (!api.getFile(path) && parent && api.getFile(parent)) await provideListing(parent)
      if (!api.getFile(path)) throw new Error(t('files.loadFailed'))
      await api.exec('set-path', { id: path })
    } catch (navigateError) {
      setError(message(navigateError, t('files.loadFailed')))
    }
  }, [provideListing, t])

  const init = useCallback((api: IApi) => {
    apiRef.current = api
    const fail = (fallback: string) => (actionError: unknown) => {
      setError(message(actionError, fallback))
      return false
    }

    api.on('set-path', ({ id }) => setCurrentPath(id))
    if (revealPath) window.setTimeout(() => void api.exec('select-file', { id: revealPath }), 0)
    api.getReactiveState().panels?.subscribe((panels) => {
      const { activePanel } = api.getState()
      setSelection(panels?.[activePanel ?? 0]?._selected ?? [])
    })
    api.on('request-data', ({ id }) => {
      provideListing(id).catch(fail(t('files.loadFailed')))
    })
    api.intercept('open-file', ({ id }) => {
      const file = api.getFile(id)
      if (file?.type === 'file') setPreviewFile({ path: id, name: file.name })
      return false
    })
    api.intercept('download-file', ({ id }) => {
      void startDownload(ctxRef.current, id, api.getFile(id)?.name ?? '').catch(() => {})
      return false
    })
    api.intercept('create-file', async ({ file, parent }) => {
      setError(null)
      // Uploads belong to the page, not this dialog: closing it keeps them going,
      // and a failure stays on its progress row instead of this dialog's banner.
      if (file.file) return startUpload(ctxRef.current, parent, file.file).then(() => true, () => false)
      try {
        if (file.type !== 'folder') return false
        await createFolder(ctxRef.current, parent, file.name)
        return true
      } catch (createError) {
        return fail(t('files.createFailed'))(createError)
      }
    })
    api.intercept('rename-file', async ({ id, name }) => {
      setError(null)
      try {
        await renameEntry(ctxRef.current, id, name)
        return true
      } catch (renameError) {
        return fail(t('files.renameFailed'))(renameError)
      }
    })
    api.intercept('delete-files', async ({ ids }) => {
      setError(null)
      try {
        for (const id of ids) await deleteEntry(ctxRef.current, id)
        return true
      } catch (deleteError) {
        // Some items may already be gone; resync the folder instead of applying a partial delete.
        const folder = api.getFile(ids[0])?.parent
        if (typeof folder === 'string') void provideListing(folder).catch(() => {})
        return fail(t('files.deleteFailed'))(deleteError)
      }
    })
    // The server picks copy names ("x copy 2"), so instead of letting SVAR apply
    // its own guess, cancel the local change and reload the affected folders.
    const transfer = async (mode: 'copy' | 'move', ids: string[], target: string) => {
      setError(null)
      const folders = new Set([target, ...(mode === 'move' ? ids.map((id) => api.getFile(id)?.parent) : [])])
      try {
        await (mode === 'copy' ? copyEntries : moveEntries)(ctxRef.current, ids, target)
      } catch (transferError) {
        setError(message(transferError, t('files.transferFailed')))
      }
      for (const folder of folders) {
        const node = typeof folder === 'string' ? api.getFile(folder) : null
        if (node && !node.lazy) await provideListing(node.id).catch(() => {})
      }
      return false
    }
    api.intercept('copy-files', ({ ids, target }) => transfer('copy', ids, target))
    api.intercept('move-files', ({ ids, target }) => transfer('move', ids, target))
  }, [provideListing, t])

  useEffect(() => useUploadStore.getState().addManagerView(), [])

  // An upload or folder creation started outside SVAR may land in a folder it already shows.
  useEffect(() => {
    const offUpload = subscribeUploadSettled((item, uploadError) => {
      const api = apiRef.current
      if (uploadError || !api || item.sessionId !== session.id) return
      const folder = api.getFile(item.parent)
      const child = `${item.parent.replace(/\/+$/, '')}/${item.name}`
      if (folder && !folder.lazy && !api.getFile(child)) void provideListing(item.parent).catch(() => {})
    })
    const offFolder = subscribeFolderChanged((sessionId, parent) => {
      const api = apiRef.current
      if (!api || sessionId !== session.id) return
      const folder = api.getFile(parent)
      if (folder && !folder.lazy) void provideListing(parent).catch(() => {})
    })
    return () => {
      offUpload()
      offFolder()
    }
  }, [provideListing, session.id])

  // api.exec resolves to undefined when an intercept rejected the action.
  const run = useCallback(async (action: string, params: object) => {
    const api = apiRef.current
    return api ? (await api.exec(action, params)) !== undefined : false
  }, [])

  const actionHandlers = useMemo(() => ({
    onUpload: (files: File[]) => {
      for (const file of files) {
        void run('create-file', {
          file: { name: file.name, size: file.size, date: new Date(), file },
          parent: currentPath,
        })
      }
    },
    onUploadFolder: (files: File[]) => {
      const nodes = uploadNodesFromFiles(files)
      if (nodes.length) void uploadTreeNodes(ctxRef.current, currentPath, nodes, { mode: 'merge' })
    },
    onCreateFolder: (name: string) => run('create-file', {
      file: { name, type: 'folder', date: new Date() },
      parent: currentPath,
    }),
    onRename: (entity: IParsedEntity, name: string) => run('rename-file', { id: entity.id, name }),
    onDelete: (entities: IParsedEntity[]) => run('delete-files', { ids: entities.map((entity) => entity.id) }),
    onDownload: (entity: IParsedEntity) => { void run('download-file', { id: entity.id }) },
    onClipboard: setClipboard,
    onPaste: () => {
      if (!clipboard) return
      void run(clipboard.mode === 'copy' ? 'copy-files' : 'move-files', { ids: clipboard.ids, target: currentPath })
      // Moved items no longer exist at their old paths; copies can be pasted again.
      if (clipboard.mode === 'move') setClipboard(null)
    },
  }), [clipboard, currentPath, run])

  const resolveReference = useCallback(async (requestedPath: string): Promise<ResolvedFileReference> => {
    const response = await fetch(fileUrl('resolve', session.id, systemUser, requestedPath))
    if (!response.ok) {
      const payload = await response.json().catch(() => ({})) as { message?: string }
      throw new Error(payload.message || t('files.resolveFailed'))
    }
    return await response.json() as ResolvedFileReference
  }, [session.id, systemUser, t])

  const openTypedPath = useCallback(async (value: string): Promise<string | null> => {
    try {
      const typed = await resolveTypedFileReference(value, currentPath, resolveReference)
      if (!typed) return null
      if (typed.resolved.type === 'directory') {
        setPreviewFile(null)
        await navigateTo(typed.resolved.path)
      } else {
        setPreviewFile({
          path: typed.resolved.path,
          name: typed.resolved.name,
          line: typed.line,
          column: typed.column,
        })
      }
      return null
    } catch (openError) {
      return message(openError, t('files.resolveFailed'))
    }
  }, [currentPath, navigateTo, resolveReference, t])

  // Mounted only while open, so the restore runs on unmount.
  useModalFocusRestore(true)

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // SVAR's own dialogs and menus handle Escape themselves.
      if (document.querySelector('.wx-modal, .wx-menu, [data-file-action-dialog]')) return
      event.preventDefault()
      if (previewFile) setPreviewFile(null)
      else onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose, previewFile])

  const words = useMemo(() => {
    const fileManager = fileManagerWords(i18n.language)
    return i18n.language.startsWith('zh') ? { ...coreZh, ...fileManager } : fileManager
  }, [i18n.language])
  const Theme = theme === 'dark' ? WillowDark : Willow

  return (
    <div
      className="fixed inset-0 z-[70] flex items-stretch justify-center bg-black/65 p-0 backdrop-blur-sm sm:items-center sm:p-2 md:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="file-manager-title"
      data-testid="file-manager-modal"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="flex h-[100dvh] w-full max-w-[1600px] flex-col overflow-hidden border-0 bg-elevated shadow-2xl sm:h-[94dvh] sm:rounded-xl sm:border sm:border-border">
        <div className="flex shrink-0 items-center gap-3 border-b border-border px-3 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] md:px-4 md:py-3">
          <FolderIcon width={18} height={18} className="shrink-0 text-accent" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <h2 id="file-manager-title" className="text-sm font-semibold text-primary">
              {t('files.title')}
            </h2>
            <FilePathInput
              className="-ml-1"
              value={currentPath}
              onSubmit={openTypedPath}
              ariaLabel={t('files.pathInput')}
              testId="file-manager-path-input"
            />
          </div>
          <button type="button" className="btn size-[44px] p-0 md:size-9" onClick={onClose} aria-label={t('common.close')}>
            <XCloseIcon width={16} height={16} />
          </button>
        </div>

        {error && (
          <div className="mx-3 mt-3 flex shrink-0 items-center justify-between gap-3 rounded border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger" role="alert">
            <span>{error}</span>
            <button type="button" className="underline" onClick={() => setError(null)}>{t('common.close')}</button>
          </div>
        )}

        <div
          className="agentboard-svar min-h-0 min-w-0 flex-1"
          data-testid="svar-file-manager"
          onDragOver={(event: DragEvent) => {
            if (!hasOsFiles(event)) return
            event.preventDefault()
            event.dataTransfer.dropEffect = osFileDropEffect(event.dataTransfer.effectAllowed)
          }}
          onDrop={(event: DragEvent) => {
            if (!hasOsFiles(event)) return
            event.preventDefault()
            const captured = captureDataTransfer(event.dataTransfer)
            const target = currentPath
            void resolveCapturedDrop(captured).then((nodes) => {
              if (nodes.length) return uploadTreeNodes(ctxRef.current, target, nodes, { mode: 'merge' })
            })
          }}
        >
          {initialTree ? (
            <Theme fonts={false}>
              <Locale words={words}>
                <Filemanager
                  data={initialTree.data}
                  panels={initialTree.panels}
                  mode="table"
                  icons="simple"
                  menuOptions={fileMenuOptions}
                  init={init}
                />
              </Locale>
            </Theme>
          ) : !error && (
            <div className="flex h-full items-center justify-center text-sm text-muted">{t('files.loading')}</div>
          )}
        </div>
        {uploads.length > 0 && <FileUploadProgress uploads={uploads} />}
        {initialTree && <FileManagerActions selection={selection} clipboard={clipboard} {...actionHandlers} />}
        {truncatedPaths.has(currentPath) && (
          <p className="shrink-0 border-t border-border px-3 py-2 text-[10px] text-muted">{t('files.truncated')}</p>
        )}
      </div>

      {previewFile && (
        <FilePreviewModal
          sessionId={session.id}
          systemUser={systemUser}
          path={previewFile.path}
          name={previewFile.name}
          line={previewFile.line}
          column={previewFile.column}
          onClose={() => setPreviewFile(null)}
          onOpenPath={openTypedPath}
          onOpenDirectory={(directory) => {
            setPreviewFile(null)
            void navigateTo(directory)
          }}
        />
      )}
    </div>
  )
}
