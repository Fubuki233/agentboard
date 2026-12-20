// Per-file progress rows for uploads in flight; failed uploads keep a row until dismissed.
import { XCloseIcon } from '@untitledui-icons/react/line'
import { formatFileSize } from '../lib/fileManagerFormat'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { useUploadStore, type UploadItem } from '../stores/uploadStore'

export default function FileUploadProgress({ uploads, className }: { uploads: UploadItem[]; className?: string }) {
  const { t } = useAppTranslation()
  const dismiss = useUploadStore((state) => state.dismissUpload)
  return (
    <ul className={className ?? 'max-h-28 shrink-0 space-y-1.5 overflow-y-auto border-t border-border px-3 py-2'} data-testid="file-upload-progress">
      {uploads.map((upload) => {
        const label = upload.displayName ?? upload.name
        const percent = upload.total > 0 ? Math.min(100, Math.round((upload.loaded / upload.total) * 100)) : 0
        if (upload.error !== undefined) {
          return (
            <li key={upload.id} className="flex items-start gap-2 text-xs text-danger" role="alert">
              <div className="min-w-0 flex-1">
                <p className="truncate">{t('files.uploadFailedNamed', { name: label })}</p>
                <p className="truncate text-[11px] opacity-80">
                  {upload.tooLarge ? t('files.uploadTooLarge', { name: label }) : upload.error}
                </p>
              </div>
              <button
                type="button"
                onClick={() => dismiss(upload.id)}
                aria-label={t('files.dismissUpload')}
                title={t('files.dismissUpload')}
                className="shrink-0 rounded p-0.5 hover:bg-hover"
              >
                <XCloseIcon width={12} height={12} />
              </button>
            </li>
          )
        }
        return (
          <li key={upload.id} className="text-xs text-secondary">
            <div className="flex items-center justify-between gap-3">
              <span className="min-w-0 truncate">
                {t(upload.phase === 'receiving' ? 'files.receiving' : 'files.uploading', { name: label })}
              </span>
              <span className="flex shrink-0 gap-2 tabular-nums text-muted">
                <span>{formatFileSize(upload.loaded)} / {formatFileSize(upload.total)}</span>
                <span>{percent}%</span>
              </span>
            </div>
            <div
              className="mt-1 h-1 overflow-hidden rounded bg-surface"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              aria-label={label}
            >
              {/* Keyed by phase so the bar restarts at the server-receiving step instead of sliding back. */}
              <div key={upload.phase} className="h-full bg-accent transition-[width]" style={{ width: `${percent}%` }} />
            </div>
          </li>
        )
      })}
    </ul>
  )
}
