/**
 * PathDropHint.tsx - Overlay shown while an explorer path or desktop file is dragged over a terminal.
 */
import { useAppTranslation } from '../i18n/useAppTranslation'
import type { TerminalDropKind } from '../hooks/useTerminalPathDrop'

export default function PathDropHint({ mode = 'path' }: { mode?: TerminalDropKind }) {
  const { t } = useAppTranslation()
  return (
    <div
      className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-working/10"
      data-testid="path-drop-hint"
      data-drop-mode={mode}
    >
      <span className="rounded-md bg-working px-3 py-1.5 text-sm font-medium text-accent-foreground">
        {t(mode === 'files' ? 'workspace.dropUpload' : 'workspace.dropPath')}
      </span>
    </div>
  )
}
