/**
 * PathDropHint.tsx - Overlay shown while a file is dragged over a terminal.
 */
import { useAppTranslation } from '../i18n/useAppTranslation'

export default function PathDropHint() {
  const { t } = useAppTranslation()
  return (
    <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-working/10" data-testid="path-drop-hint">
      <span className="rounded-md bg-working px-3 py-1.5 text-sm font-medium text-accent-foreground">
        {t('workspace.dropPath')}
      </span>
    </div>
  )
}
