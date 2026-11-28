// FilePreviewContent.tsx - A file's preview with its header: text in Monaco, Markdown,
// images, PDF. Shown in a floating dialog (FilePreviewModal) or a workspace tab.
import { createPortal } from 'react-dom'
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type HTMLAttributes } from 'react'
import { describeFilePreview, isMarkdownFileName } from '@shared/filePreview'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { DownloadIcon, FileIcon, FolderIcon, XCloseIcon } from './LocalIcons'
import MarkdownDocumentContent from './MarkdownDocumentContent'
import FilePathInput from './FilePathInput'
import { appPath } from '../lib/basePath'

const MonacoFilePreview = lazy(() => import('./MonacoFilePreview'))

export interface FilePreviewTarget {
  path: string
  name?: string
  line?: number
  column?: number
}

export interface FilePreviewContentProps {
  sessionId: string
  systemUser: string
  path: string
  name?: string
  line?: number
  column?: number
  /** Shows a close button in the header; a tab closes from its own tab instead. */
  onClose?: () => void
  /** Pointer handlers that let a floating dialog be dragged by this header. */
  headerProps?: HTMLAttributes<HTMLDivElement>
  dragging?: boolean
  /** In a tab the header sits under the tab row, so it skips the mobile safe-area inset. */
  variant?: 'dialog' | 'tab'
  /** Called with a path the user typed into the header path field. */
  onOpenPath?: (value: string) => Promise<string | null> | void
  /** Called when the requested path resolves to a folder instead of a file. */
  onOpenDirectory?: (path: string) => void
  /** Offers a button that reveals the resolved file in the file manager. */
  onShowInFileManager?: (path: string) => void
}

export interface ResolvedFileReference {
  path: string
  name: string
  type: 'file' | 'directory'
}

export function fileUrl(
  action: 'resolve' | 'preview' | 'download',
  sessionId: string,
  systemUser: string,
  path: string
): string {
  const params = new URLSearchParams({ sessionId, systemUser, path })
  return appPath(`/api/files/${action}?${params.toString()}`)
}

function pathName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path
}

export function resolveMarkdownAssetPath(documentPath: string, source: string): string | null {
  const trimmed = source.trim()
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return null
  if (/^[a-z][a-z\d+.-]*:/i.test(trimmed)) return null

  const withoutSuffix = trimmed.split(/[?#]/, 1)[0] ?? ''
  let decoded = withoutSuffix
  try {
    decoded = decodeURIComponent(withoutSuffix)
  } catch {
    // Keep the literal path when it contains an invalid percent escape.
  }
  decoded = decoded.replace(/\\/g, '/')

  const normalizedDocumentPath = documentPath.replace(/\\/g, '/')
  const absolute = decoded.startsWith('/')
  const segments = absolute
    ? []
    : normalizedDocumentPath.split('/').slice(0, -1).filter(Boolean)
  for (const segment of decoded.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') segments.pop()
    else segments.push(segment)
  }
  if (segments.length === 0) return null
  const leadingSlash = absolute || normalizedDocumentPath.startsWith('/') ? '/' : ''
  return `${leadingSlash}${segments.join('/')}`
}

export default function FilePreviewContent({
  sessionId,
  systemUser,
  path,
  name = pathName(path),
  line,
  column,
  onClose,
  headerProps,
  dragging = false,
  variant = 'dialog',
  onOpenPath,
  onOpenDirectory,
  onShowInFileManager,
}: FilePreviewContentProps) {
  const { t } = useAppTranslation()
  const onOpenDirectoryRef = useRef(onOpenDirectory)
  onOpenDirectoryRef.current = onOpenDirectory
  const [resolvedPath, setResolvedPath] = useState<string | null>(path.startsWith('/') ? path : null)
  const [resolvedName, setResolvedName] = useState(name)
  const descriptor = useMemo(() => describeFilePreview(resolvedName), [resolvedName])
  const markdown = useMemo(() => isMarkdownFileName(resolvedName), [resolvedName])
  const resolveUrl = useMemo(
    () => fileUrl('resolve', sessionId, systemUser, path),
    [path, sessionId, systemUser]
  )
  const previewUrl = useMemo(
    () => resolvedPath ? fileUrl('preview', sessionId, systemUser, resolvedPath) : '',
    [resolvedPath, sessionId, systemUser]
  )
  const downloadUrl = useMemo(
    () => fileUrl('download', sessionId, systemUser, resolvedPath ?? path),
    [path, resolvedPath, sessionId, systemUser]
  )
  const resolveMarkdownImageUrl = useMemo(
    () => (source: string) => {
      const assetPath = resolveMarkdownAssetPath(resolvedPath ?? path, source)
      return assetPath ? fileUrl('preview', sessionId, systemUser, assetPath) : null
    },
    [path, resolvedPath, sessionId, systemUser]
  )
  const [textContent, setTextContent] = useState('')
  const [loading, setLoading] = useState(descriptor.kind !== 'unsupported')
  const [truncated, setTruncated] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [markdownView, setMarkdownView] = useState<'reader' | 'source'>('reader')
  const [enlargedImage, setEnlargedImage] = useState<{ src: string; alt: string } | null>(null)
  const sourceEditorVisible = descriptor.kind === 'text' && (!markdown || markdownView === 'source')

  useEffect(() => {
    setMarkdownView('reader')
    setEnlargedImage(null)
  }, [path])

  useEffect(() => {
    if (!enlargedImage) return
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      setEnlargedImage(null)
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [enlargedImage])

  useEffect(() => {
    const controller = new AbortController()
    setResolvedPath(null)
    setResolvedName(name)
    setLoading(true)
    setError(null)
    setTextContent('')
    setTruncated(false)
    void fetch(resolveUrl, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          let message: string = t('files.resolveFailed')
          try {
            const payload = await response.json() as { message?: string }
            if (payload.message) message = payload.message
          } catch {
            // Keep the localized fallback for non-JSON proxy errors.
          }
          throw new Error(message)
        }
        const payload = await response.json() as { path?: unknown; name?: unknown; type?: unknown }
        if (typeof payload.path !== 'string' || !payload.path) {
          throw new Error(t('files.resolveFailed'))
        }
        if (payload.type === 'directory') {
          if (!onOpenDirectoryRef.current) throw new Error(t('files.notAFile'))
          onOpenDirectoryRef.current(payload.path)
          return
        }
        setResolvedPath(payload.path)
        if (typeof payload.name === 'string' && payload.name) setResolvedName(payload.name)
      })
      .catch((resolveError: unknown) => {
        if (controller.signal.aborted) return
        setError(resolveError instanceof Error ? resolveError.message : t('files.resolveFailed'))
        setLoading(false)
      })
    return () => controller.abort()
  }, [name, resolveUrl, t])

  useEffect(() => {
    if (!resolvedPath) return
    if (descriptor.kind !== 'text') {
      setLoading(descriptor.kind !== 'unsupported')
      setError(null)
      setTextContent('')
      setTruncated(false)
      return
    }

    const controller = new AbortController()
    setLoading(true)
    setError(null)
    setTextContent('')
    setTruncated(false)
    void fetch(previewUrl, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          let message: string = t('files.previewFailed')
          try {
            const payload = await response.json() as { message?: string }
            if (payload.message) message = payload.message
          } catch {
            // Keep the localized fallback for non-JSON proxy errors.
          }
          throw new Error(message)
        }
        setTruncated(response.headers.get('x-agentboard-preview-truncated') === 'true')
        setTextContent(await response.text())
      })
      .catch((previewError: unknown) => {
        if (controller.signal.aborted) return
        setError(previewError instanceof Error ? previewError.message : t('files.previewFailed'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [descriptor.kind, previewUrl, resolvedPath, t])

  const finishMediaLoad = () => {
    setLoading(false)
    setError(null)
  }

  const failMediaLoad = () => {
    setLoading(false)
    setError(t('files.previewFailed'))
  }

  return (
    <>
        <div
          className={variant === 'tab'
            ? 'flex shrink-0 items-center gap-2 border-b border-border px-3 py-2'
            : `flex shrink-0 items-center gap-2 border-b border-border px-3 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:cursor-grab sm:touch-none sm:gap-3 md:px-4 md:py-3 ${dragging ? 'select-none sm:cursor-grabbing' : ''}`}
          data-testid="file-preview-drag-handle"
          {...headerProps}
        >
          <FileIcon width={17} height={17} className="text-accent" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <h2 id="file-preview-title" className="truncate text-sm font-semibold text-primary" title={resolvedName}>
              {resolvedName}
            </h2>
            <FilePathInput
              className="-ml-1"
              value={`${resolvedPath ?? path}${line ? `:${line}${column ? `:${column}` : ''}` : ''}`}
              onSubmit={onOpenPath}
              ariaLabel={t('files.pathInput')}
              title={resolvedPath ?? path}
              testId="resolved-file-path"
            />
          </div>
          {onShowInFileManager && (
            <button
              type="button"
              className="btn flex h-9 items-center gap-1.5 px-2.5"
              data-testid="show-in-file-manager"
              onClick={() => onShowInFileManager(resolvedPath ?? path)}
            >
              <FolderIcon width={14} height={14} />
              <span className="hidden sm:inline">{t('files.showInManager')}</span>
            </button>
          )}
          <a
            className="btn btn-primary flex h-9 items-center gap-1.5 px-2.5"
            href={downloadUrl}
            download={resolvedName}
            aria-label={`${t('files.download')} ${resolvedName}`}
          >
            <DownloadIcon width={14} height={14} />
            <span>{t('files.download')}</span>
          </a>
          {onClose && (
            <button type="button" className="btn h-9 w-9 p-0" onClick={onClose} aria-label={t('common.close')}>
              <XCloseIcon width={16} height={16} />
            </button>
          )}
        </div>

        {markdown && (
          <div
            className="flex shrink-0 items-center justify-end border-b border-border bg-surface/40 px-3 py-2 md:px-4"
            role="toolbar"
            aria-label={t('files.markdownView')}
          >
            <div className="flex rounded-md border border-border bg-base p-0.5">
              <button
                type="button"
                className={`rounded px-3 py-1 text-xs transition-colors ${markdownView === 'reader' ? 'bg-accent text-accent-foreground' : 'text-muted hover:text-primary'}`}
                onClick={() => setMarkdownView('reader')}
                aria-pressed={markdownView === 'reader'}
              >
                {t('files.reader')}
              </button>
              <button
                type="button"
                className={`rounded px-3 py-1 text-xs transition-colors ${markdownView === 'source' ? 'bg-accent text-accent-foreground' : 'text-muted hover:text-primary'}`}
                onClick={() => setMarkdownView('source')}
                aria-pressed={markdownView === 'source'}
              >
                {t('files.source')}
              </button>
            </div>
          </div>
        )}

        <div className={`relative min-h-0 min-w-0 flex-1 bg-base/70 ${sourceEditorVisible ? 'overflow-hidden' : 'mobile-scroll-y overflow-auto'}`}>
          {sourceEditorVisible && !loading && !error && resolvedPath && (
            <Suspense
              fallback={(
                <div className="flex h-full items-center justify-center text-sm text-muted" role="status">
                  {t('files.editorLoading')}
                </div>
              )}
            >
              <MonacoFilePreview
                value={textContent}
                filePath={resolvedPath}
                line={line}
                column={column}
                ariaLabel={t('files.codePreview', { name: resolvedName })}
              />
            </Suspense>
          )}
          {descriptor.kind === 'text' && markdown && markdownView === 'reader' && !loading && !error && (
            <article className="min-h-full p-4 md:p-8" data-testid="markdown-reader">
              <MarkdownDocumentContent
                content={textContent}
                className="mx-auto max-w-3xl"
                resolveImageUrl={resolveMarkdownImageUrl}
                onImageOpen={(src, alt) => setEnlargedImage({ src, alt })}
              />
            </article>
          )}
          {descriptor.kind === 'image' && resolvedPath && !error && (
            <div className="flex min-h-full items-center justify-center p-3 md:p-6">
              <img
                src={previewUrl}
                alt={resolvedName}
                className="max-h-full max-w-full cursor-zoom-in object-contain shadow-xl"
                onLoad={finishMediaLoad}
                onError={failMediaLoad}
                onClick={() => setEnlargedImage({ src: previewUrl, alt: resolvedName })}
              />
            </div>
          )}
          {descriptor.kind === 'pdf' && resolvedPath && !error && (
            <iframe
              src={previewUrl}
              title={resolvedName}
              className="h-full min-h-[60dvh] w-full border-0 bg-white"
              onLoad={finishMediaLoad}
            />
          )}
          {descriptor.kind === 'unsupported' && resolvedPath && !loading && !error && (
            <div className="flex h-full min-h-60 flex-col items-center justify-center gap-3 p-6 text-center">
              <FileIcon width={32} height={32} className="text-muted" aria-hidden="true" />
              <p className="text-sm text-secondary">{t('files.previewUnsupported')}</p>
              <a className="btn btn-primary" href={downloadUrl} download={resolvedName}>{t('files.download')}</a>
            </div>
          )}
          {loading && (
            <div className="absolute inset-0 flex items-center justify-center bg-base/80 text-sm text-muted" role="status">
              {t('files.previewLoading')}
            </div>
          )}
          {error && (
            <div className="flex h-full min-h-60 items-center justify-center p-6 text-center text-sm text-danger" role="alert">
              {error}
            </div>
          )}
        </div>
        {truncated && (
          <p className="shrink-0 border-t border-border px-4 py-2 text-xs text-muted">
            {t('files.previewTruncated')}
          </p>
        )}

      {/* Portaled: a split pane is the containing block of fixed children and would clip it. */}
      {enlargedImage && createPortal(
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-black/90 p-3 md:p-8"
          role="dialog"
          aria-modal="true"
          aria-label={t('files.imagePreview')}
          data-testid="image-lightbox"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setEnlargedImage(null)
          }}
        >
          <img
            src={enlargedImage.src}
            alt={enlargedImage.alt}
            className="max-h-full max-w-full object-contain"
          />
          <button
            type="button"
            className="absolute right-3 top-3 flex h-11 w-11 items-center justify-center rounded-md border border-white/20 bg-black/70 text-white hover:bg-black md:right-6 md:top-6"
            onClick={() => setEnlargedImage(null)}
            aria-label={t('common.close')}
          >
            <XCloseIcon width={18} height={18} />
          </button>
        </div>,
        document.body
      )}
    </>
  )
}
