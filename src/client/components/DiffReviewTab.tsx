/**
 * DiffReviewTab.tsx - Dockview tab header for a single-turn Diff Review panel.
 */
import { useCallback, useState } from 'react'
import type { IDockviewPanelHeaderProps } from 'dockview-react'
import { FileCode01Icon, XCloseIcon } from '@untitledui-icons/react/line'
import { ExplorerContextMenu, type MenuEntry } from './explorer/ExplorerContextMenu'
import type { DiffReviewTabParams } from './workspaceContext'
import {
  closeAllTabs,
  closeOtherTabs,
  closeTabsToRight,
  splitTabRight,
} from './workspaceHooks'

export default function DiffReviewTab({
  api,
  containerApi,
  params,
}: IDockviewPanelHeaderProps<DiffReviewTabParams>) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])
  const title =
    params.title || (params.turnIndex ? `第 ${params.turnIndex} 轮变更` : '单轮变更审查')

  const close = () => {
    if (containerApi.getPanel(api.id)) api.close()
  }

  const groupPanels = api.group?.panels ?? []
  const myIndex = groupPanels.findIndex((panel) => panel.id === api.id)
  const entries: MenuEntry[] = menu
    ? [
        { label: '关闭', onSelect: close },
        { label: '关闭其他', disabled: groupPanels.length <= 1, onSelect: () => closeOtherTabs(api) },
        { label: '关闭右侧', disabled: myIndex < 0 || myIndex >= groupPanels.length - 1, onSelect: () => closeTabsToRight(api) },
        { label: '全部关闭', onSelect: () => closeAllTabs(api) },
        'separator',
        { label: '向右拆分', onSelect: () => splitTabRight(api, containerApi) },
      ]
    : []

  return (
    <div
      className="ab-tab flex h-full items-center gap-[7px] pl-[12px] pr-[6px]"
      data-testid="diff-review-tab"
      title={title}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation?.()
        setMenu({ x: event.clientX, y: event.clientY })
      }}
      onAuxClick={(event) => {
        if (event.button === 1) close()
      }}
    >
      <FileCode01Icon className="size-[15px] shrink-0 text-accent" aria-hidden="true" />
      <span className="ab-tab-name max-w-[180px] truncate">{title}</span>
      <button
        type="button"
        aria-label="关闭差异审查"
        className="ab-tab-close flex size-[20px] shrink-0 items-center justify-center rounded-[4px] text-muted transition-colors hover:bg-hover hover:text-primary"
        onClick={(event) => {
          event.stopPropagation()
          close()
        }}
      >
        <XCloseIcon width={12} height={12} aria-hidden="true" />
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
