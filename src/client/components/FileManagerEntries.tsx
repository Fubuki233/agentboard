import type { ManagedFileEntry } from '@shared/types'
import { useAppTranslation } from '../i18n/useAppTranslation'
import {
  DownloadIcon,
  EditIcon,
  FileIcon,
  FolderIcon,
  TrashIcon,
} from './LocalIcons'
import { formatFileSize } from '../lib/fileManagerFormat'
import { appPath } from '../lib/basePath'

interface FileManagerEntriesProps {
  entries: ManagedFileEntry[]
  sessionId: string
  systemUser: string
  onOpenDirectory: (path: string) => void
  onPreview: (entry: ManagedFileEntry) => void
  onRename: (entry: ManagedFileEntry) => void
  onDelete: (entry: ManagedFileEntry) => void
}

function downloadUrl(sessionId: string, systemUser: string, path: string): string {
  const params = new URLSearchParams({ sessionId, systemUser, path })
  return appPath(`/api/files/download?${params.toString()}`)
}

function EntryIcon({ entry }: { entry: ManagedFileEntry }) {
  return entry.kind === 'directory'
    ? <FolderIcon width={16} height={16} className="shrink-0 text-accent" />
    : <FileIcon width={16} height={16} className="shrink-0 text-muted" />
}

function FileActions({
  entry,
  sessionId,
  systemUser,
  onRename,
  onDelete,
}: Omit<FileManagerEntriesProps, 'entries' | 'onOpenDirectory' | 'onPreview'> & { entry: ManagedFileEntry }) {
  const { t } = useAppTranslation()
  return (
    <div className="flex shrink-0 items-center justify-end gap-1">
      {entry.kind === 'file' && (
        <a
          className="btn flex h-9 w-9 items-center justify-center p-0 sm:h-8 sm:w-8"
          href={downloadUrl(sessionId, systemUser, entry.path)}
          download={entry.name}
          title={t('files.download')}
          aria-label={`${t('files.download')} ${entry.name}`}
        >
          <DownloadIcon width={13} height={13} />
        </a>
      )}
      <button
        type="button"
        className="btn h-9 w-9 p-0 sm:h-8 sm:w-8"
        onClick={() => onRename(entry)}
        title={t('files.rename')}
        aria-label={`${t('files.rename')} ${entry.name}`}
      >
        <EditIcon width={13} height={13} />
      </button>
      <button
        type="button"
        className="flex h-9 w-9 items-center justify-center rounded border border-danger/30 text-danger hover:bg-danger/10 sm:h-8 sm:w-8"
        onClick={() => onDelete(entry)}
        title={t('files.delete')}
        aria-label={`${t('files.delete')} ${entry.name}`}
      >
        <TrashIcon width={13} height={13} />
      </button>
    </div>
  )
}

export default function FileManagerEntries({
  entries,
  sessionId,
  systemUser,
  onOpenDirectory,
  onPreview,
  onRename,
  onDelete,
}: FileManagerEntriesProps) {
  const { t, i18n } = useAppTranslation()
  const modifiedAt = (entry: ManagedFileEntry) => new Date(entry.modifiedAt).toLocaleString(
    i18n.language,
    { dateStyle: 'short', timeStyle: 'short' },
  )

  return (
    <>
      <ul className="w-full divide-y divide-border/60 sm:hidden" data-testid="mobile-file-list">
        {entries.map((entry) => (
          <li key={entry.path} className="min-w-0 px-3 py-3">
            <button
              type="button"
              className="flex w-full min-w-0 items-center gap-2 text-left hover:text-accent"
              onClick={() => entry.kind === 'directory' ? onOpenDirectory(entry.path) : onPreview(entry)}
              title={entry.kind === 'directory' ? entry.path : `${t('files.preview')}: ${entry.path}`}
              aria-label={entry.kind === 'directory' ? entry.name : `${t('files.preview')} ${entry.name}`}
            >
              <EntryIcon entry={entry} />
              <span className="min-w-0 flex-1 truncate text-sm text-primary">{entry.name}</span>
            </button>
            <div className="mt-2 flex min-w-0 items-center justify-between gap-2 pl-6">
              <div className="min-w-0 text-[10px] leading-4 text-muted">
                <span className="tabular-nums">
                  {entry.kind === 'directory' ? t('files.folder') : formatFileSize(entry.size)}
                </span>
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span className="break-words tabular-nums">{modifiedAt(entry)}</span>
              </div>
              <FileActions
                entry={entry}
                sessionId={sessionId}
                systemUser={systemUser}
                onRename={onRename}
                onDelete={onDelete}
              />
            </div>
          </li>
        ))}
      </ul>

      <table className="hidden w-full table-fixed text-left text-xs sm:table">
        <thead className="sticky top-0 z-10 bg-elevated text-[10px] uppercase tracking-wider text-muted">
          <tr className="border-b border-border">
            <th className="px-4 py-2 font-medium">{t('files.name')}</th>
            <th className="w-24 px-3 py-2 font-medium">{t('files.size')}</th>
            <th className="w-40 px-3 py-2 font-medium">{t('files.modified')}</th>
            <th className="w-36 px-3 py-2 text-right font-medium">{t('files.actions')}</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.path} className="border-b border-border/60 text-secondary hover:bg-hover/70">
              <td className="min-w-0 px-4 py-2">
                <button
                  type="button"
                  className="flex w-full min-w-0 items-center gap-2 text-left hover:text-accent"
                  onClick={() => entry.kind === 'directory' ? onOpenDirectory(entry.path) : onPreview(entry)}
                  title={entry.kind === 'directory' ? entry.path : `${t('files.preview')}: ${entry.path}`}
                  aria-label={entry.kind === 'directory' ? entry.name : `${t('files.preview')} ${entry.name}`}
                >
                  <EntryIcon entry={entry} />
                  <span className="min-w-0 flex-1 truncate text-primary">{entry.name}</span>
                </button>
              </td>
              <td className="px-3 py-2 tabular-nums text-muted">
                {entry.kind === 'directory' ? '—' : formatFileSize(entry.size)}
              </td>
              <td className="px-3 py-2 tabular-nums text-muted">{modifiedAt(entry)}</td>
              <td className="px-3 py-2">
                <FileActions
                  entry={entry}
                  sessionId={sessionId}
                  systemUser={systemUser}
                  onRename={onRename}
                  onDelete={onDelete}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}
