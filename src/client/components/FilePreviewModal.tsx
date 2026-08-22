import { useEffect, useMemo, useState } from 'react'
import { describeFilePreview } from '@shared/filePreview'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { DownloadIcon, FileIcon, XCloseIcon } from './LocalIcons'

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
  return `/api/files/${action}?${params.toString()}`
}

function pathName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path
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
  const previewUrl = useMemo(
    () => fileUrl('preview', sessionId, systemUser, path),
    [path, sessionId, systemUser]
  )
  const downloadUrl = useMemo(
    () => fileUrl('download', sessionId, systemUser, path),
    [path, sessionId, systemUser]
  )
  const [textContent, setTextContent] = useState('')
  const [loading, setLoading] = useState(descriptor.kind !== 'unsupported')
  const [truncated, setTruncated] = useState(false)
  const [error, setError] = useState<string | null>(null)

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
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/70 p-2 backdrop-blur-sm md:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="file-preview-title"
      data-testid="file-preview-modal"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="flex h-[min(92dvh,900px)] w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-border bg-elevated shadow-2xl">
        <div className="flex shrink-0 items-center gap-3 border-b border-border px-3 py-3 md:px-4">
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

        <div className="relative min-h-0 min-w-0 flex-1 overflow-auto bg-base/70">
          {descriptor.kind === 'text' && !error && (
            <pre className="min-h-full whitespace-pre-wrap break-words p-4 font-mono text-xs leading-5 text-primary md:p-5">
              {textContent}
            </pre>
          )}
          {descriptor.kind === 'image' && !error && (
            <div className="flex min-h-full items-center justify-center p-3 md:p-6">
              <img
                src={previewUrl}
                alt={name}
                className="max-h-full max-w-full object-contain shadow-xl"
                onLoad={finishMediaLoad}
                onError={failMediaLoad}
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
    </div>
  )
}
