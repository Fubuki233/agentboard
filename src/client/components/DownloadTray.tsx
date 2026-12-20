// DownloadTray.tsx - Floating progress rows for large downloads being staged into object storage.
import { XCloseIcon } from '@untitledui-icons/react/line'
import { formatFileSize } from '../lib/fileManagerFormat'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { useDownloadStore } from '../stores/downloadStore'

export default function DownloadTray() {
  const { t } = useAppTranslation()
  const downloads = useDownloadStore((state) => state.downloads)
  const dismiss = useDownloadStore((state) => state.dismissDownload)
  if (downloads.length === 0) return null

  return (
    <section
      aria-label={t('files.downloadsTitle')}
      data-testid="download-tray"
      className="pointer-events-auto w-full overflow-hidden rounded-lg border border-border bg-elevated shadow-2xl"
    >
      <ul className="max-h-60 space-y-2 overflow-y-auto px-3 py-2.5" data-testid="file-download-progress">
        {downloads.map((item) => {
          const percent = item.total > 0 ? Math.min(100, Math.round((item.loaded / item.total) * 100)) : 0
          if (item.state === 'failed') {
            return (
              <li key={item.id} className="flex items-start gap-2 text-xs text-danger" role="alert">
                <div className="min-w-0 flex-1">
                  <p className="truncate">{t('files.downloadFailedNamed', { name: item.name })}</p>
                  {item.error && <p className="truncate text-[11px] opacity-80">{item.error}</p>}
                </div>
                <button
                  type="button"
                  onClick={() => dismiss(item.id)}
                  aria-label={t('files.dismissDownload')}
                  title={t('files.dismissDownload')}
                  className="shrink-0 rounded p-0.5 hover:bg-hover"
                >
                  <XCloseIcon width={12} height={12} />
                </button>
              </li>
            )
          }
          if (item.state === 'ready' && item.url) {
            return (
              <li key={item.id} className="flex items-center gap-2 text-xs text-secondary">
                <span className="min-w-0 flex-1 truncate">{t('files.downloadReadyNamed', { name: item.name })}</span>
                <a
                  href={item.url}
                  rel="noopener noreferrer"
                  onClick={() => dismiss(item.id)}
                  className="shrink-0 rounded px-1.5 py-0.5 font-medium text-accent hover:bg-hover"
                >
                  {t('files.download')}
                </a>
                <button
                  type="button"
                  onClick={() => dismiss(item.id)}
                  aria-label={t('files.dismissDownload')}
                  title={t('files.dismissDownload')}
                  className="shrink-0 rounded p-0.5 text-muted hover:bg-hover hover:text-primary"
                >
                  <XCloseIcon width={12} height={12} />
                </button>
              </li>
            )
          }
          return (
            <li key={item.id} className="text-xs text-secondary">
              <div className="flex items-center justify-between gap-3">
                <span className="min-w-0 truncate">{t('files.preparingDownload', { name: item.name })}</span>
                <span className="flex shrink-0 gap-2 tabular-nums text-muted">
                  <span>{formatFileSize(item.loaded)} / {formatFileSize(item.total)}</span>
                  <span>{percent}%</span>
                </span>
              </div>
              <div
                className="mt-1 h-1 overflow-hidden rounded bg-surface"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                aria-label={item.name}
              >
                <div className="h-full bg-accent transition-[width]" style={{ width: `${percent}%` }} />
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
