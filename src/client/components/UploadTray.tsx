// UploadTray.tsx - Upload rows pinned to the corner while no file manager is open,
// so uploads started there stay visible after it closes.
import { useAppTranslation } from '../i18n/useAppTranslation'
import { useUploadStore } from '../stores/uploadStore'
import FileUploadProgress from './FileUploadProgress'

export default function UploadTray() {
  const { t } = useAppTranslation()
  const uploads = useUploadStore((state) => state.uploads)
  const hidden = useUploadStore((state) => state.managerViews > 0)
  if (hidden || uploads.length === 0) return null
  return (
    <section
      aria-label={t('files.uploadsTitle')}
      data-testid="upload-tray"
      className="fixed bottom-4 right-4 z-[60] w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-lg border border-border bg-elevated shadow-2xl"
    >
      <FileUploadProgress uploads={uploads} className="max-h-60 space-y-2 overflow-y-auto px-3 py-2.5" />
    </section>
  )
}
