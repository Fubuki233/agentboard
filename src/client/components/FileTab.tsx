/**
 * FileTab.tsx - Tab for a file preview: italic until pinned by a double-click,
 * like a VS Code preview editor; middle-click closes.
 */
import { Suspense, lazy } from 'react'
import type { IDockviewPanelHeaderProps } from 'dockview-react'
import { XCloseIcon } from '@untitledui-icons/react/line'
import { useAppTranslation } from '../i18n/useAppTranslation'
import type { FileTabParams } from './workspaceContext'

// The table of file icons is large, and only the file tree and these tabs need it.
const FileIcon = lazy(() => import('./explorer/FileIcon').then((module) => ({ default: module.FileIcon })))

export function fileTabTitle(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path
}

export default function FileTab({ api, containerApi, params }: IDockviewPanelHeaderProps<FileTabParams>) {
  const { t } = useAppTranslation()
  const close = () => containerApi.getPanel(api.id) && api.close()
  return (
    <div
      className="ab-tab flex h-full items-center gap-[7px] pl-[12px] pr-[6px]"
      data-testid="file-tab"
      data-path={params.path}
      data-preview={params.preview ? 'true' : undefined}
      title={params.path}
      onDoubleClick={() => {
        if (params.preview) api.updateParameters({ preview: false })
      }}
      onAuxClick={(event) => {
        if (event.button === 1) close()
      }}
    >
      <Suspense fallback={<span className="size-[16px] shrink-0" />}>
        <FileIcon name={fileTabTitle(params.path)} kind="file" />
      </Suspense>
      <span className={`max-w-[180px] ab-tab-name truncate ${params.preview ? 'italic' : ''}`}>{fileTabTitle(params.path)}</span>
      <button
        type="button"
        data-testid="file-tab-close"
        aria-label={t('workspace.closeTab')}
        title={t('workspace.closeTab')}
        onClick={(event) => {
          event.stopPropagation()
          close()
        }}
        onDoubleClick={(event) => event.stopPropagation()}
        className="ab-tab-close flex h-[22px] w-[22px] items-center justify-center rounded"
      >
        <XCloseIcon width={13} height={13} />
      </button>
    </div>
  )
}
