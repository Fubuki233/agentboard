/**
 * NewSessionTab.tsx - The new-session page as a workspace tab. Its tab becomes the chat
 * or terminal started from it. An empty workspace shows the same page without a tab.
 */
import type { IDockviewPanelHeaderProps, IDockviewPanelProps } from 'dockview-react'
import { PlusIcon, XCloseIcon } from '@untitledui-icons/react/line'
import PaneDim from '../PaneDim'
import { useWorkspaceActions, type NewSessionTabParams } from '../workspaceContext'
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
  return (
    <div className="group flex h-full items-center gap-[7px] pl-[12px] pr-[6px] text-[12px]" data-testid="new-session-tab">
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
    </div>
  )
}
