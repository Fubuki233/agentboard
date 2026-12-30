/**
 * FileTab.tsx - Tab for a file editor/preview: italic until pinned by double-click
 * or editing, VS Code-style dirty dot + unsaved close guard, and full right-click menu.
 */
import { Suspense, lazy, useCallback, useState } from 'react'
import { createPortal } from 'react-dom'
import type { IDockviewPanelHeaderProps } from 'dockview-react'
import { XCloseIcon } from '@untitledui-icons/react/line'
import { useAppTranslation } from '../i18n/useAppTranslation'
import {
  dispatchChatPromptInsert,
  dispatchRevealInExplorer,
  formatEditorChatSnippet,
  toRelativeWorkspacePath,
} from '../lib/chatPromptInsert'
import { buildFileTabMenuEntries } from '../lib/fileTabMenu'
import { startDownload } from '../stores/downloadStore'
import { useSessionStore } from '../stores/sessionStore'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { ExplorerContextMenu } from './explorer/ExplorerContextMenu'
import type { FileTabParams } from './workspaceContext'
import {
  closeAllTabs,
  closeOtherTabs,
  closeSavedTabs,
  closeTabsToRight,
  splitTabRight,
} from './workspaceHooks'

// The table of file icons is large, and only the file tree and these tabs need it.
const FileIcon = lazy(() => import('./explorer/FileIcon').then((module) => ({ default: module.FileIcon })))

const saveHandlers = new Map<string, () => Promise<boolean>>()

export function registerFileTabSaveHandler(panelId: string, handler: (() => Promise<boolean>) | null): void {
  if (handler) saveHandlers.set(panelId, handler)
  else saveHandlers.delete(panelId)
}

export function fileTabTitle(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path
}

export default function FileTab({ api, containerApi, params }: IDockviewPanelHeaderProps<FileTabParams>) {
  const { t } = useAppTranslation()
  const sessionRoot = useSessionStore(
    (state) => state.sessions.find((item) => item.id === params.sessionId)?.projectPath
  )
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [confirmingClose, setConfirmingClose] = useState(false)
  const [savingBeforeClose, setSavingBeforeClose] = useState(false)

  const closeMenu = useCallback(() => setMenu(null), [])
  const forceClose = useCallback(() => {
    if (containerApi.getPanel(api.id)) api.close()
  }, [api, containerApi])

  const requestClose = useCallback(() => {
    if (params.dirty) {
      setConfirmingClose(true)
      return
    }
    forceClose()
  }, [forceClose, params.dirty])

  const handleSaveAndClose = useCallback(async () => {
    const save = saveHandlers.get(api.id)
    if (!save) {
      setConfirmingClose(false)
      forceClose()
      return
    }
    setSavingBeforeClose(true)
    try {
      const ok = await save()
      if (ok) {
        setConfirmingClose(false)
        forceClose()
      } else {
        // Keep the tab open so the user can see the conflict banner or error.
        setConfirmingClose(false)
      }
    } finally {
      setSavingBeforeClose(false)
    }
  }, [api.id, forceClose])

  const title = fileTabTitle(params.path)
  const relativePath = toRelativeWorkspacePath(params.path, sessionRoot)

  const groupPanels = api.group?.panels ?? []
  const myIndex = groupPanels.findIndex((panel) => panel.id === api.id)
  const canCloseOthers = groupPanels.length > 1
  const canCloseRight = myIndex >= 0 && myIndex < groupPanels.length - 1
  const canCloseSaved = groupPanels.some((panel) => !(panel.params as { dirty?: boolean } | undefined)?.dirty)

  const menuEntries = menu
    ? buildFileTabMenuEntries({
        close: requestClose,
        closeOthers: () => closeOtherTabs(api),
        closeRight: () => closeTabsToRight(api),
        closeSaved: () => closeSavedTabs(api),
        closeAll: () => closeAllTabs(api),
        copyPath: () => void navigator.clipboard?.writeText(params.path).catch(() => {}),
        copyRelativePath: () => void navigator.clipboard?.writeText(relativePath).catch(() => {}),
        addToChat: () =>
          dispatchChatPromptInsert({
            text: formatEditorChatSnippet({
              path: params.path,
              relativePath,
              action: 'add',
            }),
          }),
        revealInExplorer: () => {
          useWorkspaceStore.getState().showSidebarView('files')
          dispatchRevealInExplorer(params.path)
        },
        download: () =>
          void startDownload({ sessionId: params.sessionId, systemUser: params.systemUser }, params.path, title).catch(() => {}),
        keepOpen: params.preview ? () => api.updateParameters({ preview: false }) : undefined,
        splitRight: () => splitTabRight(api, containerApi),
        canCloseOthers,
        canCloseRight,
        canCloseSaved,
      })
    : []

  return (
    <div
      className="ab-tab flex h-full items-center gap-[7px] pl-[12px] pr-[6px]"
      data-testid="file-tab"
      data-path={params.path}
      data-preview={params.preview ? 'true' : undefined}
      data-dirty={params.dirty ? 'true' : undefined}
      title={params.path}
      onDoubleClick={() => {
        if (params.preview) api.updateParameters({ preview: false })
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation?.()
        setMenu({ x: event.clientX, y: event.clientY })
      }}
      onAuxClick={(event) => {
        if (event.button === 1) requestClose()
      }}
    >
      <Suspense fallback={<span className="size-[16px] shrink-0" />}>
        <FileIcon name={title} kind="file" />
      </Suspense>
      <span className={`max-w-[180px] ab-tab-name truncate ${params.preview ? 'italic' : ''}`}>{title}</span>
      {params.dirty && (
        <span
          data-testid="file-tab-dirty"
          aria-label="未保存的更改"
          title="未保存的更改"
          className="size-[7px] shrink-0 rounded-full bg-accent"
        />
      )}
      <button
        type="button"
        data-testid="file-tab-close"
        aria-label={t('workspace.closeTab')}
        title={t('workspace.closeTab')}
        onClick={(event) => {
          event.stopPropagation()
          requestClose()
        }}
        onDoubleClick={(event) => event.stopPropagation()}
        className="ab-tab-close flex h-[22px] w-[22px] items-center justify-center rounded"
      >
        <XCloseIcon width={13} height={13} />
      </button>

      {menu && (
        <ExplorerContextMenu
          x={menu.x}
          y={menu.y}
          entries={menuEntries}
          onClose={closeMenu}
        />
      )}

      {confirmingClose &&
        createPortal(
          <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50">
            <div
              role="dialog"
              aria-modal="true"
              data-testid="file-dirty-close-dialog"
              className="mx-4 w-full max-w-sm rounded-lg border border-border bg-elevated p-4 shadow-xl"
            >
              <h3 className="mb-2 text-base font-medium text-primary">是否保存对 {title} 的更改？</h3>
              <p className="mb-4 text-sm text-secondary">如果不保存，你的更改将会丢失。</p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={savingBeforeClose}
                  onClick={() => setConfirmingClose(false)}
                  className="btn px-3 py-1.5 text-sm"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  disabled={savingBeforeClose}
                  data-testid="file-dirty-discard"
                  onClick={() => {
                    setConfirmingClose(false)
                    forceClose()
                  }}
                  className="btn btn-danger px-3 py-1.5 text-sm"
                >
                  放弃更改
                </button>
                <button
                  type="button"
                  autoFocus
                  disabled={savingBeforeClose}
                  data-testid="file-dirty-save"
                  onClick={() => void handleSaveAndClose()}
                  className="btn btn-primary px-3 py-1.5 text-sm"
                >
                  {savingBeforeClose ? '保存中…' : '保存'}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  )
}
