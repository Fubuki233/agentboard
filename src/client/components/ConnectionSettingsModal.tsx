import { useEffect } from 'react'
import { useAppTranslation } from '../i18n/useAppTranslation'
import BackendAddressSettings from './BackendAddressSettings'
import LanguageSelect from './LanguageSelect'

interface ConnectionSettingsModalProps {
  isOpen: boolean
  onClose: () => void
}

export default function ConnectionSettingsModal({
  isOpen,
  onClose,
}: ConnectionSettingsModalProps) {
  const { t } = useAppTranslation()

  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, onClose])

  if (!isOpen) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="w-full max-w-md border border-border bg-elevated p-5 shadow-2xl shadow-black/30 sm:p-6"
        role="dialog"
        aria-modal="true"
        aria-labelledby="connection-settings-title"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="connection-settings-title" className="text-sm font-semibold uppercase tracking-wider text-primary">
              {t('settings.title')}
            </h2>
            <p className="mt-2 text-xs text-muted">{t('backend.settingsDescription')}</p>
          </div>
          <button type="button" className="btn px-3 py-1.5 text-xs" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>

        <div className="mt-5 border-b border-border pb-5">
          <LanguageSelect id="login-settings-language" />
        </div>
        <div className="mt-5">
          <BackendAddressSettings />
        </div>
      </div>
    </div>
  )
}
