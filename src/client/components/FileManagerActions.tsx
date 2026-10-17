// Touch-friendly action bar for the file manager. SVAR only exposes rename,
// delete and download through right-click menus, which phones cannot reach.
import { useEffect, useRef, useState } from 'react'
import type { IParsedEntity } from '@svar-ui/react-filemanager'
import { DownloadIcon, EditIcon, FolderPlusIcon, TrashIcon, UploadIcon } from './LocalIcons'
import { useAppTranslation } from '../i18n/useAppTranslation'

export interface FileManagerActionHandlers {
  onUpload: (files: File[]) => void
  onCreateFolder: (name: string) => Promise<boolean>
  onRename: (entity: IParsedEntity, name: string) => Promise<boolean>
  onDelete: (entities: IParsedEntity[]) => Promise<boolean>
  onDownload: (entity: IParsedEntity) => void
}

interface FileManagerActionsProps extends FileManagerActionHandlers {
  selection: IParsedEntity[]
}

type ActionDialog =
  | { type: 'folder'; value: string }
  | { type: 'rename'; entity: IParsedEntity; value: string }
  | { type: 'delete'; entities: IParsedEntity[] }
  | null

export default function FileManagerActions({
  selection,
  onUpload,
  onCreateFolder,
  onRename,
  onDelete,
  onDownload,
}: FileManagerActionsProps) {
  const { t } = useAppTranslation()
  const [dialog, setDialog] = useState<ActionDialog>(null)
  const [busy, setBusy] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const nameInputRef = useRef<HTMLInputElement>(null)
  const single = selection.length === 1 ? selection[0] : null

  useEffect(() => {
    if (dialog?.type === 'folder' || dialog?.type === 'rename') {
      requestAnimationFrame(() => nameInputRef.current?.select())
    }
  }, [dialog?.type])

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!dialog) return
    setBusy(true)
    try {
      const done = dialog.type === 'folder'
        ? await onCreateFolder(dialog.value.trim())
        : dialog.type === 'rename'
          ? await onRename(dialog.entity, dialog.value.trim())
          : await onDelete(dialog.entities)
      if (done) setDialog(null)
    } finally {
      setBusy(false)
    }
  }

  const button = 'btn flex h-9 shrink-0 items-center gap-1 px-2'
  return (
    <>
      <div
        className="mobile-scroll-x flex shrink-0 items-center gap-1.5 overflow-x-auto border-t border-border px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
        data-testid="file-manager-actions"
      >
        <button type="button" className={`${button} btn-primary`} onClick={() => fileInputRef.current?.click()}>
          <UploadIcon width={14} height={14} />
          <span>{t('files.upload')}</span>
        </button>
        <button type="button" className={button} onClick={() => setDialog({ type: 'folder', value: '' })}>
          <FolderPlusIcon width={14} height={14} />
          <span>{t('files.newFolder')}</span>
        </button>
        {selection.length > 0 && <span className="h-6 w-px shrink-0 bg-border" aria-hidden="true" />}
        {single?.type === 'file' && (
          <button type="button" className={button} onClick={() => onDownload(single)}>
            <DownloadIcon width={14} height={14} />
            <span>{t('files.download')}</span>
          </button>
        )}
        {single && (
          <button type="button" className={button} onClick={() => setDialog({ type: 'rename', entity: single, value: single.name })}>
            <EditIcon width={14} height={14} />
            <span>{t('files.rename')}</span>
          </button>
        )}
        {selection.length > 0 && (
          <button
            type="button"
            className={`${button} border-danger/40 text-danger hover:bg-danger/10`}
            onClick={() => setDialog({ type: 'delete', entities: selection })}
          >
            <TrashIcon width={14} height={14} />
            <span>{t('files.delete')}</span>
          </button>
        )}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          data-testid="file-manager-upload-input"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? [])
            event.target.value = ''
            if (files.length) onUpload(files)
          }}
        />
      </div>

      {dialog && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4" role="presentation" data-file-action-dialog>
          <form
            className="w-full max-w-sm rounded-lg border border-border bg-elevated p-5 shadow-2xl"
            onSubmit={(event) => void submit(event)}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <h3 className="text-sm font-semibold text-primary">
              {dialog.type === 'folder' ? t('files.newFolder') : dialog.type === 'rename' ? t('files.rename') : t('files.deleteTitle')}
            </h3>
            {dialog.type === 'delete' ? (
              <p className="mt-3 text-sm text-secondary">
                {dialog.entities.length === 1
                  ? t('files.deleteConfirm', { name: dialog.entities[0]!.name })
                  : t('files.deleteManyConfirm', { count: dialog.entities.length })}
              </p>
            ) : (
              <input
                ref={nameInputRef}
                className="mt-3 w-full rounded border border-border bg-surface px-3 py-2 text-sm text-primary outline-none focus:border-accent"
                value={dialog.value}
                onChange={(event) => setDialog({ ...dialog, value: event.target.value })}
                aria-label={t('files.name')}
                maxLength={255}
              />
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="btn" onClick={() => setDialog(null)} disabled={busy}>{t('common.cancel')}</button>
              <button
                type="submit"
                className={dialog.type === 'delete' ? 'btn border-danger/40 bg-danger/10 text-danger hover:bg-danger/20' : 'btn btn-primary'}
                disabled={busy || (dialog.type !== 'delete' && !dialog.value.trim())}
              >
                {busy ? t('common.loading') : dialog.type === 'delete' ? t('files.delete') : t('common.save')}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  )
}
