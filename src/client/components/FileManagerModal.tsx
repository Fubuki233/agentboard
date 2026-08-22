import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Uppy from '@uppy/core'
import XHRUpload from '@uppy/xhr-upload'
import Dashboard from '@uppy/react/dashboard'
import enUS from '@uppy/locales/lib/en_US'
import zhCN from '@uppy/locales/lib/zh_CN'
import {
  ArrowLeftIcon,
  DownloadIcon,
  EditIcon,
  FileIcon,
  FolderIcon,
  FolderPlusIcon,
  RefreshIcon,
  TrashIcon,
  UploadIcon,
  XCloseIcon,
} from './LocalIcons'
import type { ManagedFileEntry, ManagedFileListing, Session } from '@shared/types'
import { useThemeStore } from '../stores/themeStore'
import { useAppTranslation } from '../i18n/useAppTranslation'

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
  onClose: () => void
}

type FileDialog =
  | { type: 'folder'; value: string }
  | { type: 'rename'; entry: ManagedFileEntry; value: string }
  | { type: 'delete'; entry: ManagedFileEntry }
  | null

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const unitIndex = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const value = bytes / 1024 ** unitIndex
  return `${value >= 10 || unitIndex === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`
}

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

export default function FileManagerModal({ session, systemUser, onClose }: FileManagerModalProps) {
  const { t, i18n } = useAppTranslation()
  const theme = useThemeStore((state) => state.theme)
  const [listing, setListing] = useState<ManagedFileListing | null>(null)
  const [currentPath, setCurrentPath] = useState(session.projectPath)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [dialog, setDialog] = useState<FileDialog>(null)
  const [showUploader, setShowUploader] = useState(false)
  const [mutating, setMutating] = useState(false)
  const dialogInputRef = useRef<HTMLInputElement>(null)

  const [uppy] = useState(() => new Uppy<UploadMeta, UploadResponse>({
    autoProceed: false,
    allowMultipleUploadBatches: true,
    restrictions: { maxFileSize: 200 * 1024 * 1024 },
    meta: { sessionId: session.id, systemUser, path: session.projectPath },
  }).use(XHRUpload, {
    endpoint: '/api/files/upload',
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
      if (showUploader) setShowUploader(false)
      else if (dialog) setDialog(null)
      else onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [dialog, onClose, showUploader])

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
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/65 p-2 backdrop-blur-sm md:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="file-manager-title"
      data-testid="file-manager-modal"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="flex h-[min(92dvh,860px)] w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-border bg-elevated shadow-2xl">
        <div className="flex shrink-0 items-center gap-3 border-b border-border px-3 py-3 md:px-4">
          <FolderIcon width={18} height={18} className="shrink-0 text-accent" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <h2 id="file-manager-title" className="text-sm font-semibold text-primary">
              {t('files.title')}
            </h2>
            <p className="truncate font-mono text-[10px] text-muted" title={listing?.root || session.projectPath}>
              {listing?.root || session.projectPath}
            </p>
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
            <div className="flex min-w-[8rem] flex-1 items-center gap-1 overflow-x-auto whitespace-nowrap text-xs text-secondary">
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

          <div className="min-h-0 flex-1 overflow-auto">
            {loading && !listing ? (
              <div className="flex h-full items-center justify-center text-sm text-muted">{t('files.loading')}</div>
            ) : listing?.entries.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted">
                <FolderIcon width={28} height={28} aria-hidden="true" />
                {t('files.empty')}
              </div>
            ) : (
              <table className="w-full min-w-[620px] text-left text-xs">
                <thead className="sticky top-0 z-10 bg-elevated text-[10px] uppercase tracking-wider text-muted">
                  <tr className="border-b border-border">
                    <th className="px-4 py-2 font-medium">{t('files.name')}</th>
                    <th className="w-24 px-3 py-2 font-medium">{t('files.size')}</th>
                    <th className="w-40 px-3 py-2 font-medium">{t('files.modified')}</th>
                    <th className="w-36 px-3 py-2 text-right font-medium">{t('files.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {listing?.entries.map((entry) => (
                    <tr key={entry.path} className="border-b border-border/60 text-secondary hover:bg-hover/70">
                      <td className="px-4 py-2">
                        <button
                          type="button"
                          className={`flex max-w-full items-center gap-2 text-left ${entry.kind === 'directory' ? 'hover:text-accent' : 'cursor-default'}`}
                          onClick={() => entry.kind === 'directory' && void loadFiles(entry.path)}
                          title={entry.path}
                        >
                          {entry.kind === 'directory'
                            ? <FolderIcon width={16} height={16} className="shrink-0 text-accent" />
                            : <FileIcon width={16} height={16} className="shrink-0 text-muted" />}
                          <span className="truncate text-primary">{entry.name}</span>
                        </button>
                      </td>
                      <td className="px-3 py-2 tabular-nums text-muted">
                        {entry.kind === 'directory' ? '—' : formatFileSize(entry.size)}
                      </td>
                      <td className="px-3 py-2 tabular-nums text-muted">
                        {new Date(entry.modifiedAt).toLocaleString(i18n.language, { dateStyle: 'short', timeStyle: 'short' })}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center justify-end gap-1">
                          {entry.kind === 'file' && (
                            <a
                              className="btn flex h-8 w-8 items-center justify-center p-0"
                              href={`/api/files/download?${apiQuery(session.id, systemUser, entry.path)}`}
                              title={t('files.download')}
                              aria-label={`${t('files.download')} ${entry.name}`}
                            >
                              <DownloadIcon width={13} height={13} />
                            </a>
                          )}
                          <button
                            type="button"
                            className="btn h-8 w-8 p-0"
                            onClick={() => setDialog({ type: 'rename', entry, value: entry.name })}
                            title={t('files.rename')}
                            aria-label={`${t('files.rename')} ${entry.name}`}
                          >
                            <EditIcon width={13} height={13} />
                          </button>
                          <button
                            type="button"
                            className="flex h-8 w-8 items-center justify-center rounded border border-danger/30 text-danger hover:bg-danger/10"
                            onClick={() => setDialog({ type: 'delete', entry })}
                            title={t('files.delete')}
                            aria-label={`${t('files.delete')} ${entry.name}`}
                          >
                            <TrashIcon width={13} height={13} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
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
    </div>
  )
}
