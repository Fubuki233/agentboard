// FilePreviewContent.tsx - A file's preview: text in Monaco, Markdown, images, PDF. Shown
// in a floating dialog (FilePreviewModal) or a workspace tab.
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type HTMLAttributes, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { describeFilePreview, isHtmlFileName, isMarkdownFileName } from '@shared/filePreview'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { FileIcon } from './LocalIcons'
import ImageLightbox, { ZoomableImageCanvas } from './ImageLightbox'
import MarkdownDocumentContent from './MarkdownDocumentContent'
import { FileDialogHeader, FileTabActions, type FileViewSwitch } from './FilePreviewActions'
import { appPath } from '../lib/basePath'
import { startDownload } from '../stores/downloadStore'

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
  /** A tab has no header: its name is on the tab, and its buttons go into actionsSlot. */
  variant?: 'dialog' | 'tab'
  /** The place in the tab bar for a tab's buttons, null while the tab is not on show. */
  actionsSlot?: HTMLElement | null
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

export function htmlRenderUrl(
  sessionId: string,
  systemUser: string,
  filePath: string
): string {
  const encodedSegments = filePath
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return appPath(
    `/api/files/render/session=${encodeURIComponent(sessionId)}/user=${encodeURIComponent(systemUser)}/${encodedSegments}`
  )
}

function pathName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path
}

export function resolveMarkdownAssetPath(documentPath: string, source: string): string | null {
  let trimmed = source.trim()
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return null
  if (/^file:\/\//i.test(trimmed)) {
    trimmed = trimmed.replace(/^file:\/\//i, '')
    // Windows file:///C:/... -> C:/...
    if (/^\/[a-zA-Z]:\//.test(trimmed)) trimmed = trimmed.slice(1)
  } else if (/^[a-z][a-z\d+.-]*:/i.test(trimmed)) {
    return null
  }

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
  actionsSlot = null,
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
  const html = useMemo(() => isHtmlFileName(resolvedName), [resolvedName])
  const resolveUrl = useMemo(
    () => fileUrl('resolve', sessionId, systemUser, path),
    [path, sessionId, systemUser]
  )
  const previewUrl = useMemo(
    () => resolvedPath ? fileUrl('preview', sessionId, systemUser, resolvedPath) : '',
    [resolvedPath, sessionId, systemUser]
  )
  const renderUrl = useMemo(
    () => resolvedPath ? htmlRenderUrl(sessionId, systemUser, resolvedPath) : '',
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
  const [htmlView, setHtmlView] = useState<'preview' | 'source'>(line ? 'source' : 'preview')
  const [htmlReloadKey, setHtmlReloadKey] = useState(0)
  const [enlargedImage, setEnlargedImage] = useState<{ src: string; alt: string } | null>(null)
  const htmlPreviewVisible = descriptor.kind === 'text' && html && htmlView === 'preview'
  const sourceEditorVisible =
    descriptor.kind === 'text' &&
    (!markdown || markdownView === 'source') &&
    (!html || htmlView === 'source')

  useEffect(() => {
    setMarkdownView('reader')
    setHtmlView(line ? 'source' : 'preview')
    setHtmlReloadKey(0)
    setEnlargedImage(null)
  }, [path, line])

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
    if (descriptor.kind !== 'text' || htmlPreviewVisible) {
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
  }, [descriptor.kind, htmlPreviewVisible, previewUrl, resolvedPath, t])

  const finishMediaLoad = () => {
    setLoading(false)
    setError(null)
  }

  const failMediaLoad = () => {
    setLoading(false)
    setError(t('files.previewFailed'))
  }

  const handleDownloadClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
    event.preventDefault()
    void startDownload({ sessionId, systemUser }, resolvedPath ?? path, resolvedName).catch(() => {})
  }

  const reloadPage = () => {
    setLoading(true)
    setError(null)
    setHtmlReloadKey((key) => key + 1)
  }
  let view: FileViewSwitch | null = null
  if (markdown) {
    view = {
      kind: 'markdown',
      isSource: markdownView === 'source',
      onChange: (isSource) => setMarkdownView(isSource ? 'source' : 'reader'),
    }
  } else if (html) {
    view = {
      kind: 'html',
      isSource: htmlView === 'source',
      onChange: (isSource) => setHtmlView(isSource ? 'source' : 'preview'),
      pageUrl: renderUrl || undefined,
      onReload: htmlView === 'preview' && resolvedPath ? reloadPage : undefined,
    }
  }
  const actions = {
    name: resolvedName,
    downloadUrl,
    onDownload: handleDownloadClick,
    onShowInFileManager: onShowInFileManager && (() => onShowInFileManager(resolvedPath ?? path)),
    view,
  }

  return (
    <>
        {variant === 'dialog' ? (
          <FileDialogHeader
            {...actions}
            location={`${resolvedPath ?? path}${line ? `:${line}${column ? `:${column}` : ''}` : ''}`}
            path={resolvedPath ?? path}
            onOpenPath={onOpenPath}
            onClose={onClose}
            dragProps={headerProps}
            dragging={dragging}
          />
        ) : (
          actionsSlot && createPortal(<FileTabActions {...actions} />, actionsSlot)
        )}

        <div className={`relative min-h-0 min-w-0 flex-1 bg-base/70 ${sourceEditorVisible || htmlPreviewVisible ? 'overflow-hidden' : 'mobile-scroll-y overflow-auto'}`}>
          {htmlPreviewVisible && resolvedPath && !error && (
            <iframe
              key={`${renderUrl}#${htmlReloadKey}`}
              src={renderUrl}
              title={resolvedName}
              data-testid="html-preview-frame"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-presentation"
              allow="autoplay; fullscreen; picture-in-picture; clipboard-read; clipboard-write"
              allowFullScreen
              className="h-full min-h-[60dvh] w-full border-0 bg-white"
              onLoad={finishMediaLoad}
              onError={failMediaLoad}
            />
          )}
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
                className="min-w-0"
                resolveImageUrl={resolveMarkdownImageUrl}
                onImageOpen={(src, alt) => setEnlargedImage({ src, alt })}
              />
            </article>
          )}
          {descriptor.kind === 'image' && resolvedPath && !error && (
            <div className="h-full min-h-[60dvh] w-full p-2 md:p-4">
              <ZoomableImageCanvas
                src={previewUrl}
                alt={resolvedName}
                imageClassName="shadow-xl"
                onLoad={finishMediaLoad}
                onError={failMediaLoad}
                onOpenFullscreen={() => setEnlargedImage({ src: previewUrl, alt: resolvedName })}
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
              <a className="btn btn-primary" href={downloadUrl} download={resolvedName} onClick={handleDownloadClick}>{t('files.download')}</a>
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

      {enlargedImage && (
        <ImageLightbox
          src={enlargedImage.src}
          alt={enlargedImage.alt}
          title={enlargedImage.alt}
          ariaLabel={t('files.imagePreview')}
          closeLabel={t('common.close')}
          dataTestId="image-lightbox"
          onClose={() => setEnlargedImage(null)}
        />
      )}
    </>
  )
}
