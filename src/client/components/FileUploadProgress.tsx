// Per-file progress rows for uploads in flight in the file manager.
import { formatFileSize } from '../lib/fileManagerFormat'
import { useAppTranslation } from '../i18n/useAppTranslation'

export interface UploadProgress {
  id: number
  name: string
  loaded: number
  total: number
}

export default function FileUploadProgress({ uploads }: { uploads: UploadProgress[] }) {
  const { t } = useAppTranslation()
  return (
    <ul className="max-h-28 shrink-0 space-y-1.5 overflow-y-auto border-t border-border px-3 py-2" data-testid="file-upload-progress">
      {uploads.map((upload) => {
        const percent = upload.total > 0 ? Math.min(100, Math.round((upload.loaded / upload.total) * 100)) : 0
        return (
          <li key={upload.id} className="text-xs text-secondary">
            <div className="flex items-center justify-between gap-3">
              <span className="min-w-0 truncate">{t('files.uploading', { name: upload.name })}</span>
              <span className="shrink-0 tabular-nums text-muted">
                {formatFileSize(upload.loaded)} / {formatFileSize(upload.total)} · {percent}%
              </span>
            </div>
            <div
              className="mt-1 h-1 overflow-hidden rounded bg-surface"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              aria-label={upload.name}
            >
              <div className="h-full bg-accent transition-[width]" style={{ width: `${percent}%` }} />
            </div>
          </li>
        )
      })}
    </ul>
  )
}
