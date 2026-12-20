// Touch-friendly action bar for the file manager. SVAR only exposes rename,
// delete, download and copy/cut/paste through right-click menus, which phones
// cannot reach. Labels collapse to icons below the sm breakpoint so every
// button fits at phone width without scrolling.
import { useEffect, useRef, useState, type InputHTMLAttributes } from 'react'
import type { IParsedEntity } from '@svar-ui/react-filemanager'
import {
  ClipboardIcon,
  CopyIcon,
  DownloadIcon,
  EditIcon,
  FolderIcon,
  FolderPlusIcon,
  ScissorsIcon,
  TrashIcon,
  UploadIcon,
  XCloseIcon,
} from './LocalIcons'
import { useAppTranslation } from '../i18n/useAppTranslation'

export interface FileClipboard {
  mode: 'copy' | 'move'
  ids: string[]
}

export interface FileManagerActionHandlers {
  onUpload: (files: File[]) => void
  onUploadFolder?: (files: File[]) => void
  onCreateFolder: (name: string) => Promise<boolean>
  onRename: (entity: IParsedEntity, name: string) => Promise<boolean>
  onDelete: (entities: IParsedEntity[]) => Promise<boolean>
  onDownload: (entity: IParsedEntity) => void
  onClipboard: (clipboard: FileClipboard | null) => void
  onPaste: () => void
}

interface FileManagerActionsProps extends FileManagerActionHandlers {
  selection: IParsedEntity[]
  clipboard: FileClipboard | null
}

interface ActionButtonProps {
  icon: typeof UploadIcon
  label: string
  onClick: () => void
  tone?: 'primary' | 'danger'
}

function ActionButton({ icon: Icon, label, onClick, tone }: ActionButtonProps) {
  const toneClass = tone === 'primary'
    ? 'btn-primary'
    : tone === 'danger'
      ? 'border-danger/40 text-danger hover:bg-danger/10'
      : ''
  return (
    <button
      type="button"
      className={`btn flex h-9 min-w-9 shrink-0 items-center justify-center gap-1 px-2 ${toneClass}`}
      onClick={onClick}
      aria-label={label}
      title={label}
    >
      <Icon width={14} height={14} aria-hidden="true" />
      <span className="hidden sm:inline">{label}</span>
    </button>
  )
}

type ActionDialog =
  | { type: 'folder'; value: string }
  | { type: 'rename'; entity: IParsedEntity; value: string }
  | { type: 'delete'; entities: IParsedEntity[] }
  | null

export default function FileManagerActions({
  selection,
  clipboard,
  onUpload,
  onUploadFolder,
  onCreateFolder,
  onRename,
  onDelete,
  onDownload,
  onClipboard,
  onPaste,
}: FileManagerActionsProps) {
  const { t } = useAppTranslation()
  const [dialog, setDialog] = useState<ActionDialog>(null)
  const [busy, setBusy] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const folderInputRef = useRef<HTMLInputElement>(null)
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

  const selectedIds = selection.map((entity) => entity.id)
  return (
    <>
      <div
        className="flex shrink-0 items-center gap-1 border-t border-border px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
        data-testid="file-manager-actions"
      >
        <ActionButton icon={UploadIcon} label={t('files.upload')} tone="primary" onClick={() => fileInputRef.current?.click()} />
        {onUploadFolder && (
          <ActionButton icon={FolderIcon} label={t('files.uploadFolder')} onClick={() => folderInputRef.current?.click()} />
        )}
        <ActionButton icon={FolderPlusIcon} label={t('files.newFolder')} onClick={() => setDialog({ type: 'folder', value: '' })} />
        {clipboard && (
          <>
            <ActionButton icon={ClipboardIcon} label={t('files.pasteHere', { count: clipboard.ids.length })} onClick={onPaste} />
            <ActionButton icon={XCloseIcon} label={t('files.clearClipboard')} onClick={() => onClipboard(null)} />
          </>
        )}
        {selection.length > 0 && <span className="mx-0.5 h-6 w-px shrink-0 bg-border" aria-hidden="true" />}
        {single?.type === 'file' && (
          <ActionButton icon={DownloadIcon} label={t('files.download')} onClick={() => onDownload(single)} />
        )}
        {single && (
          <ActionButton
            icon={EditIcon}
            label={t('files.rename')}
            onClick={() => setDialog({ type: 'rename', entity: single, value: single.name })}
          />
        )}
        {selection.length > 0 && (
          <>
            <ActionButton icon={CopyIcon} label={t('files.copy')} onClick={() => onClipboard({ mode: 'copy', ids: selectedIds })} />
            <ActionButton icon={ScissorsIcon} label={t('files.cut')} onClick={() => onClipboard({ mode: 'move', ids: selectedIds })} />
            <ActionButton
              icon={TrashIcon}
              label={t('files.delete')}
              tone="danger"
              onClick={() => setDialog({ type: 'delete', entities: selection })}
            />
          </>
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
        {onUploadFolder && (
          <input
            ref={folderInputRef}
            type="file"
            multiple
            hidden
            data-testid="file-manager-upload-folder-input"
            {...({ webkitdirectory: '', directory: '' } as InputHTMLAttributes<HTMLInputElement>)}
            onChange={(event) => {
              const files = Array.from(event.target.files ?? [])
              event.target.value = ''
              if (files.length) onUploadFolder(files)
            }}
          />
        )}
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
