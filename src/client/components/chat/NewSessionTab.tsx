/**
 * NewSessionTab.tsx - The new-session page as a workspace tab. Its tab becomes the chat
 * or terminal started from it. An empty workspace shows the same page without a tab.
 */
import { useCallback, useState } from 'react'
import type { IDockviewPanelHeaderProps, IDockviewPanelProps } from 'dockview-react'
import { PlusIcon, XCloseIcon } from '@untitledui-icons/react/line'
import PaneDim from '../PaneDim'
import { ExplorerContextMenu, type MenuEntry } from '../explorer/ExplorerContextMenu'
import { useWorkspaceActions, type NewSessionTabParams } from '../workspaceContext'
import { closeAllTabs, closeOtherTabs, closeTabsToRight } from '../workspaceHooks'
import NewSessionPage from './NewSessionPage'

export function NewSessionPanel({ params, api }: IDockviewPanelProps<NewSessionTabParams>) {
  const { systemUser, newSessionPage } = useWorkspaceActions()
  return (
    <div className="relative h-full">
      <NewSessionPage
        {...newSessionPage}
        systemUser={systemUser}
        initialCwd={params.cwd}
        autoFocus
        onCreated={newSessionPage.onOpenChat}
      />
      <PaneDim api={api} />
    </div>
  )
}

/** Shown while the workspace has no tabs at all. */
export function EmptyWorkspacePage() {
  const { systemUser, newSessionPage } = useWorkspaceActions()
  return (
    <div className="h-full" data-testid="terminal-grid-empty">
      <NewSessionPage {...newSessionPage} systemUser={systemUser} onCreated={newSessionPage.onOpenChat} />
    </div>
  )
}

export function NewSessionTab({ api }: IDockviewPanelHeaderProps<NewSessionTabParams>) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])
  const groupPanels = api.group?.panels ?? []
  const myIndex = groupPanels.findIndex((panel) => panel.id === api.id)
  const entries: MenuEntry[] = menu
    ? [
        { label: '关闭', onSelect: () => api.close() },
        { label: '关闭其他', disabled: groupPanels.length <= 1, onSelect: () => closeOtherTabs(api) },
        { label: '关闭右侧', disabled: myIndex < 0 || myIndex >= groupPanels.length - 1, onSelect: () => closeTabsToRight(api) },
        { label: '全部关闭', onSelect: () => closeAllTabs(api) },
      ]
    : []

  return (
    <div
      className="group flex h-full items-center gap-[7px] pl-[12px] pr-[6px] text-[12px]"
      data-testid="new-session-tab"
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation?.()
        setMenu({ x: event.clientX, y: event.clientY })
      }}
    >
      <PlusIcon className="size-[13px] shrink-0" />
      <span className="ab-tab-name">新会话</span>
      <button
        type="button"
        aria-label="关闭新会话"
        onClick={(event) => {
          event.stopPropagation()
          api.close()
        }}
        className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted opacity-0 transition-opacity hover:bg-hover hover:text-primary focus-visible:opacity-100 group-hover:opacity-100"
      >
        <XCloseIcon className="h-3 w-3" />
      </button>
      {menu && (
        <ExplorerContextMenu
          x={menu.x}
          y={menu.y}
          entries={entries}
          onClose={closeMenu}
        />
      )}
    </div>
  )
}
