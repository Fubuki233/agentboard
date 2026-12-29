/**
 * PortEditForm.tsx - Changes a forwarded port's name, page, protocol and who may open it.
 */
import { useState, type FormEvent } from 'react'
import { PORT_LABEL_MAX_LENGTH, type PortEntry, type PortProtocol, type PortVisibility } from '@shared/portForward'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { updatePortRule } from '../lib/portForwardApi'
import { usePortForwardStore } from '../stores/portForwardStore'
import { toastManager } from './Toast'

const fieldClass =
  'h-[44px] rounded-[6px] border border-border bg-base text-[14px] text-primary placeholder:text-muted focus:border-secondary focus:outline-none md:h-auto md:rounded md:py-1 md:text-xs'

export default function PortEditForm({ entry, onClose }: { entry: PortEntry; onClose: () => void }) {
  const { t } = useAppTranslation()
  const showVisibilityControl = usePortForwardStore((state) => state.config.authRequired === true)
  const setSnapshot = usePortForwardStore((state) => state.setSnapshot)
  const [busy, setBusy] = useState(false)
  const [label, setLabel] = useState(entry.label)
  const [path, setPath] = useState(entry.detectedPath || '/')
  const [protocol, setProtocol] = useState<PortProtocol>(entry.protocol)
  const [visibility, setVisibility] = useState<PortVisibility>(entry.visibility ?? 'private')
  const [rewriteHost, setRewriteHost] = useState(entry.rewriteHost)

  const save = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    try {
      const result = await updatePortRule(entry.port, {
        label: label.trim(),
        path: path.trim() || '/',
        protocol,
        ...(showVisibilityControl ? { visibility } : {}),
        rewriteHost,
      })
      setSnapshot(result.ports)
      onClose()
    } catch (error) {
      toastManager.add({
        title: t('ports.saveFailed'),
        description: error instanceof Error ? error.message : String(error),
        type: 'error',
      })
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(event) => void save(event)} className="space-y-[8px] border-t border-border/60 pt-[12px] md:space-y-2 md:pt-2">
      <div className="flex items-center gap-[8px] md:gap-1.5">
        <input
          type="text"
          value={label}
          maxLength={PORT_LABEL_MAX_LENGTH}
          onChange={(e) => setLabel(e.target.value)}
          placeholder={t('ports.labelPlaceholder')}
          className={`${fieldClass} min-w-0 flex-1 px-[10px] md:px-2`}
        />
        <select
          value={protocol}
          onChange={(e) => setProtocol(e.target.value as PortProtocol)}
          aria-label={t('ports.protocol')}
          className={`${fieldClass} px-1.5`}
        >
          <option value="http">HTTP</option>
          <option value="https">HTTPS</option>
        </select>
      </div>
      <input
        type="text"
        value={path}
        onChange={(e) => setPath(e.target.value)}
        placeholder="/water-sim/showcase"
        aria-label={t('ports.previewPath')}
        className={`${fieldClass} w-full px-[10px] font-mono md:px-2`}
      />
      {showVisibilityControl && (
        <div className="flex items-center justify-between gap-2 text-[13px] text-secondary md:text-[11px]">
          <span>{t('ports.visibility')}</span>
          <select
            value={visibility}
            onChange={(e) => setVisibility(e.target.value as PortVisibility)}
            aria-label={t('ports.visibility')}
            className={`${fieldClass} px-1.5`}
          >
            <option value="private">{t('ports.visibilityPrivate')}</option>
            <option value="public">{t('ports.visibilityPublic')}</option>
          </select>
        </div>
      )}
      <label className="flex min-h-[44px] items-center gap-2 text-[13px] text-secondary md:min-h-0 md:text-[11px]">
        <input
          type="checkbox"
          checked={rewriteHost}
          onChange={(e) => setRewriteHost(e.target.checked)}
          className="rounded border-border"
        />
        <span>{t('ports.rewriteHost')}</span>
      </label>
      <div className="flex justify-end gap-[8px] md:gap-1.5">
        <button
          type="button"
          onClick={onClose}
          className="h-[44px] rounded-[6px] border border-border px-[16px] text-[14px] md:h-auto md:rounded md:px-2 md:py-1 md:text-[11px] text-secondary hover:bg-hover hover:text-primary"
        >
          {t('common.cancel')}
        </button>
        <button
          type="submit"
          disabled={busy}
          className="h-[44px] rounded-[6px] bg-accent px-[16px] text-[14px] md:h-auto md:rounded md:px-2 md:py-1 md:text-[11px] font-medium text-accent-foreground hover:bg-accent/90 disabled:opacity-50"
        >
          {t('common.save')}
        </button>
      </div>
    </form>
  )
}
