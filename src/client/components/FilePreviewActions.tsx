/**
 * FilePreviewActions.tsx - What can be done with a previewed file. A dialog shows the
 * buttons in its header and in a bar below it; a tab has small icons in the tab bar.
 */
import type { ComponentType, HTMLAttributes, MouseEvent, SVGProps } from 'react'
import {
  BookOpen01Icon,
  Code02Icon,
  Download01Icon,
  EyeIcon,
  FolderIcon as FolderLineIcon,
  LinkExternal01Icon,
  RefreshCw01Icon,
  Save01Icon,
} from '@untitledui-icons/react/line'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { DownloadIcon, FileIcon, FolderIcon, XCloseIcon } from './LocalIcons'
import FilePathInput from './FilePathInput'

/** A file that can be read as a rendered view and as its source. */
export interface FileViewSwitch {
  kind: 'markdown' | 'html' | 'table' | 'svg'
  isSource: boolean
  onChange: (isSource: boolean) => void
  /** The page's own address, for pages that can run outside the preview. */
  pageUrl?: string
  onReload?: () => void
}

export interface FileSaveAction {
  dirty: boolean
  saving: boolean
  onSave: () => void
}

interface FileActions {
  name: string
  downloadUrl: string
  onDownload: (event: MouseEvent<HTMLAnchorElement>) => void
  onShowInFileManager?: () => void
  save?: FileSaveAction
  view: FileViewSwitch | null
}

const iconButton =
  'flex size-[28px] shrink-0 items-center justify-center rounded-[6px] text-muted transition-colors hover:bg-hover hover:text-primary'

export function FileTabActions({ name, downloadUrl, onDownload, onShowInFileManager, save, view }: FileActions) {
  const { t } = useAppTranslation()
  const icon = (Icon: ComponentType<SVGProps<SVGSVGElement>>) => <Icon width={15} height={15} />
  const button = (label: string, Icon: ComponentType<SVGProps<SVGSVGElement>>, onClick: () => void, testId: string) => (
    <button type="button" className={iconButton} title={label} aria-label={label} onClick={onClick} data-testid={testId}>
      {icon(Icon)}
    </button>
  )
  return (
    <div className="flex items-center gap-[2px] pr-[8px]" data-testid="file-tab-actions">
      {save?.dirty && (
        <button
          type="button"
          disabled={save.saving}
          onClick={save.onSave}
          data-testid="file-save"
          title={save.saving ? '正在保存…' : '保存 (Ctrl+S)'}
          aria-label={save.saving ? '正在保存' : '保存'}
          className="flex h-[26px] shrink-0 items-center gap-1 rounded-[6px] bg-accent/15 px-2 text-xs font-medium text-accent transition-colors hover:bg-accent/25 disabled:opacity-50"
        >
          <Save01Icon width={13} height={13} />
          <span>{save.saving ? '保存中…' : '保存'}</span>
        </button>
      )}
      {view?.onReload && button(t('files.reload'), RefreshCw01Icon, view.onReload, 'file-reload')}
      {view?.pageUrl && (
        <a
          className={iconButton}
          href={view.pageUrl}
          target="_blank"
          rel="noopener noreferrer"
          title={t('files.openInNewTab')}
          aria-label={t('files.openInNewTab')}
          data-testid="html-open-new-tab"
        >
          {icon(LinkExternal01Icon)}
        </a>
      )}
      {view &&
        (view.isSource
          ? button(
              t(
                view.kind === 'markdown'
                  ? 'files.reader'
                  : view.kind === 'table'
                    ? 'files.table'
                    : 'files.preview'
              ),
              view.kind === 'markdown' ? BookOpen01Icon : EyeIcon,
              () => view.onChange(false),
              'file-view-switch'
            )
          : button(t('files.source'), Code02Icon, () => view.onChange(true), 'file-view-switch'))}
      {onShowInFileManager && button(t('files.showInManager'), FolderLineIcon, onShowInFileManager, 'show-in-file-manager')}
      <a
        className={iconButton}
        href={downloadUrl}
        download={name}
        title={t('files.download')}
        aria-label={`${t('files.download')} ${name}`}
        onClick={onDownload}
      >
        {icon(Download01Icon)}
      </a>
    </div>
  )
}

interface FileDialogHeaderProps extends FileActions {
  /** The path as shown and edited, with the line and column when there are any. */
  location: string
  path: string
  onOpenPath?: (value: string) => Promise<string | null> | void
  onClose?: () => void
  /** Pointer handlers that let the dialog be dragged by this header. */
  dragProps?: HTMLAttributes<HTMLDivElement>
  dragging: boolean
}

export function FileDialogHeader({
  name,
  downloadUrl,
  onDownload,
  onShowInFileManager,
  view,
  location,
  path,
  onOpenPath,
  onClose,
  dragProps,
  dragging,
}: FileDialogHeaderProps) {
  const { t } = useAppTranslation()
  return (
    <>
      <div
        className={`flex shrink-0 items-center gap-2 border-b border-border px-3 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:cursor-grab sm:touch-none sm:gap-3 md:px-4 md:py-3 ${dragging ? 'select-none sm:cursor-grabbing' : ''}`}
        data-testid="file-preview-drag-handle"
        {...dragProps}
      >
        <FileIcon width={17} height={17} className="text-accent" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h2 id="file-preview-title" className="truncate text-sm font-semibold text-primary" title={name}>
            {name}
          </h2>
          <FilePathInput
            className="-ml-1"
            value={location}
            onSubmit={onOpenPath}
            ariaLabel={t('files.pathInput')}
            title={path}
            testId="resolved-file-path"
          />
        </div>
        {onShowInFileManager && (
          <button
            type="button"
            className="btn flex h-9 items-center gap-1.5 px-2.5"
            data-testid="show-in-file-manager"
            onClick={onShowInFileManager}
          >
            <FolderIcon width={14} height={14} />
            <span className="hidden sm:inline">{t('files.showInManager')}</span>
          </button>
        )}
        <a
          className="btn btn-primary flex h-9 items-center gap-1.5 px-2.5"
          href={downloadUrl}
          download={name}
          aria-label={`${t('files.download')} ${name}`}
          onClick={onDownload}
        >
          <DownloadIcon width={14} height={14} />
          <span>{t('files.download')}</span>
        </a>
        {onClose && (
          <button type="button" className="btn h-9 w-9 p-0" onClick={onClose} aria-label={t('common.close')}>
            <XCloseIcon width={16} height={16} />
          </button>
        )}
      </div>
      {view && <FileViewBar view={view} />}
    </>
  )
}

function FileViewBar({ view }: { view: FileViewSwitch }) {
  const { t } = useAppTranslation()
  const viewAriaLabel =
    view.kind === 'markdown'
      ? t('files.markdownView')
      : view.kind === 'table'
        ? t('files.tableView')
        : view.kind === 'svg'
          ? t('files.svgView')
          : t('files.htmlView')
  const renderedLabel =
    view.kind === 'markdown'
      ? t('files.reader')
      : view.kind === 'table'
        ? t('files.table')
        : t('files.preview')
  return (
    <div
      className="flex shrink-0 items-center justify-end gap-2 border-b border-border bg-surface/40 px-3 py-2 md:px-4"
      role="toolbar"
      aria-label={viewAriaLabel}
    >
      {view.onReload && (
        <button type="button" className="btn h-7 px-2.5 text-xs" onClick={view.onReload}>
          {t('files.reload')}
        </button>
      )}
      {view.pageUrl && (
        <a
          className="btn flex h-7 items-center px-2.5 text-xs"
          href={view.pageUrl}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="html-open-new-tab"
        >
          {t('files.openInNewTab')}
        </a>
      )}
      <div className="flex rounded-md border border-border bg-base p-0.5">
        {[false, true].map((isSource) => (
          <button
            key={String(isSource)}
            type="button"
            className={`rounded px-3 py-1 text-xs transition-colors ${view.isSource === isSource ? 'bg-accent text-accent-foreground' : 'text-muted hover:text-primary'}`}
            onClick={() => view.onChange(isSource)}
            aria-pressed={view.isSource === isSource}
          >
            {isSource ? t('files.source') : renderedLabel}
          </button>
        ))}
      </div>
    </div>
  )
}
