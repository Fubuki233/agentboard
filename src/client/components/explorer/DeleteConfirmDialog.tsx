/**
 * DeleteConfirmDialog.tsx - Confirms deleting explorer entries; same look as the file manager's dialog.
 */
import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useAppTranslation } from '../../i18n/useAppTranslation'

interface DeleteConfirmDialogProps {
  names: string[]
  onConfirm: () => void
  onCancel: () => void
}

export function DeleteConfirmDialog({ names, onConfirm, onCancel }: DeleteConfirmDialogProps) {
  const { t } = useAppTranslation()
  const confirmRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    confirmRef.current?.focus()
  }, [])

  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4"
      role="presentation"
      onMouseDown={onCancel}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="explorer-delete-title"
        data-testid="file-tree-delete-dialog"
        className="w-full max-w-sm rounded-lg border border-border bg-elevated p-5 shadow-2xl"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Escape') {
            event.preventDefault()
            onCancel()
          }
        }}
      >
        <h3 id="explorer-delete-title" className="text-sm font-semibold text-primary">{t('files.deleteTitle')}</h3>
        <p className="mt-3 break-words text-sm text-secondary">
          {names.length === 1
            ? t('files.deleteConfirm', { name: names[0] })
            : t('files.deleteManyConfirm', { count: names.length })}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn" onClick={onCancel}>{t('common.cancel')}</button>
          <button
            ref={confirmRef}
            type="button"
            className="btn border-danger/40 bg-danger/10 text-danger hover:bg-danger/20"
            onClick={onConfirm}
          >
            {t('files.delete')}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
