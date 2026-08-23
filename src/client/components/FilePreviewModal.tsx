import { useEffect, useMemo, useState } from 'react'
import { describeFilePreview, isMarkdownFileName } from '@shared/filePreview'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { DownloadIcon, FileIcon, XCloseIcon } from './LocalIcons'
import MarkdownDocumentContent from './MarkdownDocumentContent'
import { appPath } from '../lib/basePath'

interface FilePreviewModalProps {
  sessionId: string
  systemUser: string
  path: string
  name?: string
  onClose: () => void
}

export function fileUrl(
  action: 'preview' | 'download',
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

export default function FilePreviewModal({
  sessionId,
  systemUser,
  path,
  name = pathName(path),
  onClose,
}: FilePreviewModalProps) {
  const { t } = useAppTranslation()
  const descriptor = useMemo(() => describeFilePreview(name), [name])
  const markdown = useMemo(() => isMarkdownFileName(name), [name])
  const previewUrl = useMemo(
    () => fileUrl('preview', sessionId, systemUser, path),
    [path, sessionId, systemUser]
  )
  const downloadUrl = useMemo(
    () => fileUrl('download', sessionId, systemUser, path),
    [path, sessionId, systemUser]
  )
  const resolveMarkdownImageUrl = useMemo(
    () => (source: string) => {
      const assetPath = resolveMarkdownAssetPath(path, source)
      return assetPath ? fileUrl('preview', sessionId, systemUser, assetPath) : null
    },
    [path, sessionId, systemUser]
  )
  const [textContent, setTextContent] = useState('')
  const [loading, setLoading] = useState(descriptor.kind !== 'unsupported')
  const [truncated, setTruncated] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [markdownView, setMarkdownView] = useState<'reader' | 'source'>('reader')
  const [enlargedImage, setEnlargedImage] = useState<{ src: string; alt: string } | null>(null)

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
  }, [descriptor.kind, previewUrl, t])

  const finishMediaLoad = () => {
    setLoading(false)
    setError(null)
  }

  const failMediaLoad = () => {
    setLoading(false)
    setError(t('files.previewFailed'))
  }

  return (
    <div
      className="fixed inset-0 z-[90] flex items-stretch justify-center bg-black/70 p-0 backdrop-blur-sm sm:items-center sm:p-2 md:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="file-preview-title"
      data-testid="file-preview-modal"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="flex h-[100dvh] w-full max-w-5xl flex-col overflow-hidden border-0 bg-elevated shadow-2xl sm:h-[min(92dvh,900px)] sm:rounded-lg sm:border">
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:gap-3 md:px-4 md:py-3">
          <FileIcon width={17} height={17} className="text-accent" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <h2 id="file-preview-title" className="truncate text-sm font-semibold text-primary" title={name}>
              {name}
            </h2>
            <p className="truncate font-mono text-[10px] text-muted" title={path}>{path}</p>
          </div>
          <a
            className="btn btn-primary flex h-9 items-center gap-1.5 px-2.5"
            href={downloadUrl}
            download={name}
            aria-label={`${t('files.download')} ${name}`}
          >
            <DownloadIcon width={14} height={14} />
            <span>{t('files.download')}</span>
          </a>
          <button type="button" className="btn h-9 w-9 p-0" onClick={onClose} aria-label={t('common.close')}>
            <XCloseIcon width={16} height={16} />
          </button>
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
                className={`rounded px-3 py-1 text-xs transition-colors ${markdownView === 'reader' ? 'bg-accent text-white' : 'text-muted hover:text-primary'}`}
                onClick={() => setMarkdownView('reader')}
                aria-pressed={markdownView === 'reader'}
              >
                {t('files.reader')}
              </button>
              <button
                type="button"
                className={`rounded px-3 py-1 text-xs transition-colors ${markdownView === 'source' ? 'bg-accent text-white' : 'text-muted hover:text-primary'}`}
                onClick={() => setMarkdownView('source')}
                aria-pressed={markdownView === 'source'}
              >
                {t('files.source')}
              </button>
            </div>
          </div>
        )}

        <div className="mobile-scroll-y relative min-h-0 min-w-0 flex-1 overflow-auto bg-base/70">
          {descriptor.kind === 'text' && !error && (!markdown || markdownView === 'source') && (
            <pre className="min-h-full whitespace-pre-wrap break-words p-4 font-mono text-xs leading-5 text-primary md:p-5">
              {textContent}
            </pre>
          )}
          {descriptor.kind === 'text' && markdown && markdownView === 'reader' && !error && (
            <article className="min-h-full p-4 md:p-8" data-testid="markdown-reader">
              <MarkdownDocumentContent
                content={textContent}
                className="mx-auto max-w-3xl"
                resolveImageUrl={resolveMarkdownImageUrl}
                onImageOpen={(src, alt) => setEnlargedImage({ src, alt })}
              />
            </article>
          )}
          {descriptor.kind === 'image' && !error && (
            <div className="flex min-h-full items-center justify-center p-3 md:p-6">
              <img
                src={previewUrl}
                alt={name}
                className="max-h-full max-w-full cursor-zoom-in object-contain shadow-xl"
                onLoad={finishMediaLoad}
                onError={failMediaLoad}
                onClick={() => setEnlargedImage({ src: previewUrl, alt: name })}
              />
            </div>
          )}
          {descriptor.kind === 'pdf' && !error && (
            <iframe
              src={previewUrl}
              title={name}
              className="h-full min-h-[60dvh] w-full border-0 bg-white"
              onLoad={finishMediaLoad}
            />
          )}
          {descriptor.kind === 'unsupported' && (
            <div className="flex h-full min-h-60 flex-col items-center justify-center gap-3 p-6 text-center">
              <FileIcon width={32} height={32} className="text-muted" aria-hidden="true" />
              <p className="text-sm text-secondary">{t('files.previewUnsupported')}</p>
              <a className="btn btn-primary" href={downloadUrl} download={name}>{t('files.download')}</a>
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
      </div>

      {enlargedImage && (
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
        </div>
      )}
    </div>
  )
}
