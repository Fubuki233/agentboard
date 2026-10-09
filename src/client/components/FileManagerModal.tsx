import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Uppy from '@uppy/core'
import XHRUpload from '@uppy/xhr-upload'
import Dashboard from '@uppy/react/dashboard'
import enUS from '@uppy/locales/lib/en_US'
import zhCN from '@uppy/locales/lib/zh_CN'
import {
  ArrowLeftIcon,
  FolderIcon,
  FolderPlusIcon,
  RefreshIcon,
  UploadIcon,
  XCloseIcon,
} from './LocalIcons'
import type { ManagedFileEntry, ManagedFileListing, Session } from '@shared/types'
import { useThemeStore } from '../stores/themeStore'
import { useAppTranslation } from '../i18n/useAppTranslation'
import FileManagerEntries from './FileManagerEntries'
import FilePreviewModal, { fileUrl, type FilePreviewTarget, type ResolvedFileReference } from './FilePreviewModal'
import FilePathInput from './FilePathInput'
import { parseFileReference } from '../lib/filePathDetection'
import { appPath } from '../lib/basePath'

export { formatFileSize } from '../lib/fileManagerFormat'

interface UploadMeta extends Record<string, unknown> {
  sessionId: string
  systemUser: string
  path: string
}

interface UploadResponse extends Record<string, unknown> {
  ok?: boolean
  name?: string
  error?: string
  message?: string
}

interface FileManagerModalProps {
  session: Session
  systemUser: string
  initialPreview?: FilePreviewTarget | null
  onClose: () => void
}

type FileDialog =
  | { type: 'folder'; value: string }
  | { type: 'rename'; entry: ManagedFileEntry; value: string }
  | { type: 'delete'; entry: ManagedFileEntry }
  | null

function apiQuery(sessionId: string, systemUser: string, path?: string): string {
  const params = new URLSearchParams({ sessionId, systemUser })
  if (path) params.set('path', path)
  return params.toString()
}

async function responseError(response: Response, fallback: string): Promise<Error> {
  try {
    const payload = await response.json() as { message?: string; error?: string }
    return new Error(payload.message || payload.error || fallback)
  } catch {
    return new Error(fallback)
  }
}

export default function FileManagerModal({
  session,
  systemUser,
  initialPreview = null,
  onClose,
}: FileManagerModalProps) {
  const { t, i18n } = useAppTranslation()
  const theme = useThemeStore((state) => state.theme)
  const [listing, setListing] = useState<ManagedFileListing | null>(null)
  const [currentPath, setCurrentPath] = useState(session.projectPath)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [dialog, setDialog] = useState<FileDialog>(null)
  const [showUploader, setShowUploader] = useState(false)
  const [previewFile, setPreviewFile] = useState<FilePreviewTarget | null>(initialPreview)
  const [mutating, setMutating] = useState(false)
  const dialogInputRef = useRef<HTMLInputElement>(null)

  const [uppy] = useState(() => new Uppy<UploadMeta, UploadResponse>({
    autoProceed: false,
    allowMultipleUploadBatches: true,
    restrictions: { maxFileSize: 200 * 1024 * 1024 },
    meta: { sessionId: session.id, systemUser, path: session.projectPath },
  }).use(XHRUpload, {
    endpoint: appPath('/api/files/upload'),
    fieldName: 'file',
    formData: true,
    allowedMetaFields: ['sessionId', 'systemUser', 'path'],
  }))

  const loadFiles = useCallback(async (path?: string) => {
    const requestedPath = path || session.projectPath
    setLoading(true)
    setError(null)
    try {
      const response = await fetch(`/api/files?${apiQuery(session.id, systemUser, requestedPath)}`)
      if (!response.ok) throw await responseError(response, t('files.loadFailed'))
      const data = await response.json() as ManagedFileListing
      setListing(data)
      setCurrentPath(data.path)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : t('files.loadFailed'))
    } finally {
      setLoading(false)
    }
  }, [session.id, session.projectPath, systemUser, t])

  useEffect(() => {
    void loadFiles(session.projectPath)
  }, [loadFiles, session.projectPath])

  const resolveReference = useCallback(async (requestedPath: string): Promise<ResolvedFileReference> => {
    const response = await fetch(fileUrl('resolve', session.id, systemUser, requestedPath))
    if (!response.ok) throw await responseError(response, t('files.resolveFailed'))
    return await response.json() as ResolvedFileReference
  }, [session.id, systemUser, t])

  // Typed paths are relative to the folder being browsed; when nothing exists
  // there, the server resolves them against the session root and project tree.
  const openTypedPath = useCallback(async (value: string) => {
    const reference = parseFileReference(value)
    if (!reference.path) return
    const relative = !/^(?:\/|~(?:\/|$))/.test(reference.path)
    setError(null)
    try {
      let resolved: ResolvedFileReference
      try {
        resolved = await resolveReference(
          relative ? `${currentPath.replace(/\/+$/, '')}/${reference.path}` : reference.path
        )
      } catch (firstError) {
        if (!relative) throw firstError
        resolved = await resolveReference(reference.path)
      }
      if (resolved.type === 'directory') {
        setPreviewFile(null)
        await loadFiles(resolved.path)
      } else {
        setPreviewFile({ path: resolved.path, name: resolved.name, line: reference.line, column: reference.column })
      }
    } catch (openError) {
      setError(openError instanceof Error ? openError.message : t('files.resolveFailed'))
    }
  }, [currentPath, loadFiles, resolveReference, t])

  useEffect(() => {
    uppy.setMeta({ sessionId: session.id, systemUser, path: currentPath })
  }, [currentPath, session.id, systemUser, uppy])

  useEffect(() => {
    uppy.setOptions({ locale: i18n.language.startsWith('zh') ? zhCN : enUS })
  }, [i18n.language, uppy])

  useEffect(() => {
    const handleComplete = () => { void loadFiles(currentPath) }
    uppy.on('complete', handleComplete)
    return () => { uppy.off('complete', handleComplete) }
  }, [currentPath, loadFiles, uppy])

  useEffect(() => () => { uppy.destroy() }, [uppy])

  useEffect(() => {
    const textarea = document.querySelector('.xterm-helper-textarea') as HTMLTextAreaElement | null
    textarea?.blur()
    textarea?.setAttribute('disabled', 'true')
    return () => {
      textarea?.removeAttribute('disabled')
      textarea?.focus()
    }
  }, [])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      if (previewFile) setPreviewFile(null)
      else if (showUploader) setShowUploader(false)
      else if (dialog) setDialog(null)
      else onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [dialog, onClose, previewFile, showUploader])

  useEffect(() => {
    if (dialog?.type === 'folder' || dialog?.type === 'rename') {
      requestAnimationFrame(() => dialogInputRef.current?.focus())
    }
  }, [dialog])

  const breadcrumbs = useMemo(() => {
    if (!listing) return []
    const relative = listing.path.slice(listing.root.length).replace(/^\/+/, '')
    const names = relative ? relative.split('/').filter(Boolean) : []
    let nextPath = listing.root
    return [
      { name: session.projectPath.split('/').filter(Boolean).at(-1) || listing.root, path: listing.root },
      ...names.map((name) => {
        nextPath = `${nextPath.replace(/\/$/, '')}/${name}`
        return { name, path: nextPath }
      }),
    ]
  }, [listing, session.projectPath])

  const mutate = async (request: RequestInfo | URL, init: RequestInit, fallback: string) => {
    setMutating(true)
    setError(null)
    try {
      const response = await fetch(request, init)
      if (!response.ok) throw await responseError(response, fallback)
      setDialog(null)
      await loadFiles(currentPath)
    } catch (mutationError) {
      setError(mutationError instanceof Error ? mutationError.message : fallback)
    } finally {
      setMutating(false)
    }
  }

  const submitDialog = (event: React.FormEvent) => {
    event.preventDefault()
    if (!dialog) return
    if (dialog.type === 'folder') {
      const name = dialog.value.trim()
      if (!name) return
      void mutate('/api/files/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: session.id, systemUser, path: currentPath, name }),
      }, t('files.createFailed'))
      return
    }
    if (dialog.type === 'rename') {
      const name = dialog.value.trim()
      if (!name) return
      void mutate('/api/files', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: session.id, systemUser, path: dialog.entry.path, name }),
      }, t('files.renameFailed'))
      return
    }
    void mutate(`/api/files?${apiQuery(session.id, systemUser, dialog.entry.path)}`, {
      method: 'DELETE',
    }, t('files.deleteFailed'))
  }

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
      <div className="flex h-[100dvh] w-full max-w-5xl flex-col overflow-hidden border-0 bg-elevated shadow-2xl sm:h-[min(92dvh,860px)] sm:rounded-lg sm:border">
        <div className="flex shrink-0 items-center gap-3 border-b border-border px-3 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] md:px-4 md:py-3">
          <FolderIcon width={18} height={18} className="shrink-0 text-accent" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <h2 id="file-manager-title" className="text-sm font-semibold text-primary">
              {t('files.title')}
            </h2>
            <FilePathInput
              className="-ml-1"
              value={currentPath}
              onSubmit={(value) => void openTypedPath(value)}
              ariaLabel={t('files.pathInput')}
              testId="file-manager-path-input"
            />
          </div>
          <button type="button" className="btn h-9 w-9 p-0" onClick={onClose} aria-label={t('common.close')}>
            <XCloseIcon width={16} height={16} />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
            <button
              type="button"
              className="btn flex h-9 items-center gap-1.5 px-2"
              onClick={() => listing?.parent && void loadFiles(listing.parent)}
              disabled={!listing?.parent || loading}
              title={t('files.up')}
            >
              <ArrowLeftIcon width={14} height={14} />
              <span className="hidden sm:inline">{t('files.up')}</span>
            </button>
            <div className="mobile-scroll-x order-last flex min-w-0 basis-full items-center gap-1 overflow-x-auto whitespace-nowrap text-xs text-secondary sm:order-none sm:min-w-[8rem] sm:flex-1 sm:basis-auto">
              {breadcrumbs.map((crumb, index) => (
                <span key={crumb.path} className="flex items-center gap-1">
                  {index > 0 && <span className="text-muted">/</span>}
                  <button
                    type="button"
                    className="max-w-[10rem] truncate rounded px-1.5 py-1 hover:bg-hover hover:text-primary"
                    onClick={() => void loadFiles(crumb.path)}
                    title={crumb.path}
                  >
                    {crumb.name}
                  </button>
                </span>
              ))}
            </div>
            <button
              type="button"
              className="btn btn-primary flex h-9 items-center gap-1.5 px-2.5"
              onClick={() => setShowUploader(true)}
              disabled={loading || mutating}
            >
              <UploadIcon width={14} height={14} />
              <span>{t('files.upload')}</span>
            </button>
            <button
              type="button"
              className="btn flex h-9 items-center gap-1.5 px-2"
              onClick={() => setDialog({ type: 'folder', value: '' })}
              disabled={loading || mutating}
            >
              <FolderPlusIcon width={14} height={14} />
              <span className="hidden sm:inline">{t('files.newFolder')}</span>
            </button>
            <button
              type="button"
              className="btn h-9 w-9 p-0"
              onClick={() => void loadFiles(currentPath)}
              disabled={loading}
              title={t('files.refresh')}
              aria-label={t('files.refresh')}
            >
              <RefreshIcon width={14} height={14} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>

          {error && (
            <div className="mx-3 mt-3 flex shrink-0 items-center justify-between gap-3 rounded border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger" role="alert">
              <span>{error}</span>
              <button type="button" className="underline" onClick={() => setError(null)}>{t('common.close')}</button>
            </div>
          )}

          <div className="mobile-scroll-y min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
            {loading && !listing ? (
              <div className="flex h-full items-center justify-center text-sm text-muted">{t('files.loading')}</div>
            ) : listing?.entries.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted">
                <FolderIcon width={28} height={28} aria-hidden="true" />
                {t('files.empty')}
              </div>
            ) : (
              <FileManagerEntries
                entries={listing?.entries ?? []}
                sessionId={session.id}
                systemUser={systemUser}
                onOpenDirectory={(path) => void loadFiles(path)}
                onPreview={(entry) => setPreviewFile({ path: entry.path, name: entry.name })}
                onRename={(entry) => setDialog({ type: 'rename', entry, value: entry.name })}
                onDelete={(entry) => setDialog({ type: 'delete', entry })}
              />
            )}
          </div>
          {listing?.truncated && (
            <p className="shrink-0 border-t border-border px-3 py-2 text-[10px] text-muted">{t('files.truncated')}</p>
          )}
        </div>
      </div>

      {showUploader && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/55 p-3"
          role="dialog"
          aria-modal="true"
          aria-labelledby="file-upload-title"
          data-testid="file-upload-modal"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setShowUploader(false)
          }}
        >
          <div className="w-full max-w-2xl overflow-hidden rounded-lg border border-border bg-elevated shadow-2xl">
            <div className="flex items-center gap-3 border-b border-border px-4 py-3">
              <UploadIcon width={17} height={17} className="text-accent" />
              <h3 id="file-upload-title" className="flex-1 text-sm font-semibold text-primary">
                {t('files.uploadTitle')}
              </h3>
              <button
                type="button"
                className="btn h-9 w-9 p-0"
                onClick={() => setShowUploader(false)}
                aria-label={t('common.close')}
              >
                <XCloseIcon width={16} height={16} />
              </button>
            </div>
            <div className="bg-surface/50 p-2 md:p-3">
              <Dashboard
                uppy={uppy}
                height={300}
                width="100%"
                theme={theme}
                hidePauseResumeButton
                proudlyDisplayPoweredByUppy
                note={t('files.uploadNote')}
              />
            </div>
          </div>
        </div>
      )}

      {dialog && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4" role="presentation">
          <form
            className="w-full max-w-sm rounded-lg border border-border bg-elevated p-5 shadow-2xl"
            onSubmit={submitDialog}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <h3 className="text-sm font-semibold text-primary">
              {dialog.type === 'folder' ? t('files.newFolder') : dialog.type === 'rename' ? t('files.rename') : t('files.deleteTitle')}
            </h3>
            {dialog.type === 'delete' ? (
              <p className="mt-3 text-sm text-secondary">{t('files.deleteConfirm', { name: dialog.entry.name })}</p>
            ) : (
              <input
                ref={dialogInputRef}
                className="mt-3 w-full rounded border border-border bg-surface px-3 py-2 text-sm text-primary outline-none focus:border-accent"
                value={dialog.value}
                onChange={(event) => setDialog({ ...dialog, value: event.target.value })}
                aria-label={t('files.name')}
                maxLength={255}
              />
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="btn" onClick={() => setDialog(null)} disabled={mutating}>{t('common.cancel')}</button>
              <button
                type="submit"
                className={dialog.type === 'delete' ? 'btn border-danger/40 bg-danger/10 text-danger hover:bg-danger/20' : 'btn btn-primary'}
                disabled={mutating || (dialog.type !== 'delete' && !dialog.value.trim())}
              >
                {mutating ? t('common.loading') : dialog.type === 'delete' ? t('files.delete') : t('common.save')}
              </button>
            </div>
          </form>
        </div>
      )}

      {previewFile && (
        <FilePreviewModal
          sessionId={session.id}
          systemUser={systemUser}
          path={previewFile.path}
          name={previewFile.name}
          line={previewFile.line}
          column={previewFile.column}
          onClose={() => setPreviewFile(null)}
          onOpenPath={(value) => void openTypedPath(value)}
          onOpenDirectory={(directory) => {
            setPreviewFile(null)
            void loadFiles(directory)
          }}
        />
      )}
    </div>
  )
}
