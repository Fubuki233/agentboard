/**
 * ChatTab.tsx - Dockview tab header for an ACP chat session.
 */
import { useCallback, useState } from 'react'
import { createPortal } from 'react-dom'
import type { IDockviewPanelHeaderProps } from 'dockview-react'
import { XCloseIcon } from '@untitledui-icons/react/line'
import type { AgentType } from '@shared/types'
import { endChat } from '../../lib/endChat'
import { getChatStatusMeta } from '../../lib/sessionBoard'
import { chatMenuActions } from '../../lib/sessionMenu'
import { useChatStore } from '../../stores/chatStore'
import AgentIcon from '../AgentIcon'
import SessionMenu, { type MenuAnchor } from '../SessionMenu'
import StatusGlyph from '../StatusGlyph'
import { useWorkspaceActions, type ChatTabParams } from '../workspaceContext'
import {
  closeAllTabs,
  closeOtherTabs,
  closeTabsToRight,
  splitTabRight,
} from '../workspaceHooks'
import EndChatDialog from './EndChatDialog'

export default function ChatTab({ params, api, containerApi }: IDockviewPanelHeaderProps<ChatTabParams>) {
  const chat = useChatStore((state) => state.chats.find((c) => c.id === params.chatId))
  const liveTurn = useChatStore((state) => state.liveTurns[params.chatId])
  const isUnread = useChatStore((state) => state.unreadChatIds.includes(params.chatId))
  const title = chat?.title || '新聊天'
  const agentType = (chat?.agentId || 'agy') as AgentType
  const { column, label: statusLabel } = getChatStatusMeta(chat, liveTurn, isUnread)

  const actions = useWorkspaceActions()
  const [menu, setMenu] = useState<MenuAnchor>(null)
  const [renameValue, setRenameValue] = useState<string | null>(null)
  const [confirmingEnd, setConfirmingEnd] = useState(false)
  const closeMenu = useCallback(() => setMenu(null), [])
  const { updateChat, forkChat } = useChatStore.getState()

  const close = () => containerApi.getPanel(api.id) && api.close()
  const pin = () => api.updateParameters({ preview: false })

  return (
    <div
      className={`group flex h-full max-w-[200px] items-center gap-[7px] pl-[12px] pr-[6px] text-[12px] transition-colors ${
        isUnread ? 'bg-waiting/15 text-waiting' : ''
      }`}
      onDoubleClick={() => {
        if (params.preview) pin()
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation?.()
        setMenu({ x: event.clientX, y: event.clientY })
      }}
      title={chat ? `${title} (${chat.cwd})` : title}
      data-testid={`chat-tab-${params.chatId}`}
    >
      <AgentIcon agentType={agentType} className="size-[13px] shrink-0" />
      {renameValue !== null ? (
        <input
          autoFocus
          value={renameValue}
          onChange={(event) => setRenameValue(event.target.value)}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onBlur={() => setRenameValue(null)}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (event.key === 'Escape') setRenameValue(null)
            if (event.key === 'Enter') {
              const next = renameValue.trim()
              if (next && next !== title) void updateChat(params.chatId, { systemUser: actions.systemUser, title: next })
              setRenameValue(null)
            }
          }}
          className="w-36 rounded border border-border bg-surface px-1 text-xs text-primary outline-none"
        />
      ) : (
        <span className={`ab-tab-name min-w-0 flex-1 truncate ${params.preview ? 'italic' : ''}`}>{title}</span>
      )}
      <span
        className="inline-flex shrink-0 items-center"
        title={statusLabel}
        aria-label={statusLabel}
        data-testid={`chat-tab-status-${params.chatId}`}
        data-status={column}
      >
        <StatusGlyph column={column} className="!size-[13px]" />
      </span>
      <button
        type="button"
        aria-label={`关闭 ${title}`}
        onClick={(e) => {
          e.stopPropagation()
          api.close()
        }}
        className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted opacity-0 transition-opacity hover:bg-hover hover:text-primary group-hover:opacity-100"
      >
        <XCloseIcon className="h-3 w-3" />
      </button>
      {menu &&
        createPortal(
          <div className="relative z-[80]" onDoubleClick={(event) => event.stopPropagation()}>
            <SessionMenu
              anchor={menu}
              isPinned={chat?.pinned}
              actions={{
                closeTab: close,
                closeOthers: () => closeOtherTabs(api),
                closeRight: () => closeTabsToRight(api),
                closeAll: () => closeAllTabs(api),
                pinTab: params.preview ? pin : undefined,
                splitRight: () => splitTabRight(api, containerApi),
                ...(chat && chatMenuActions(chat, {
                  onRename: () => setRenameValue(chat.title),
                  onTogglePin: () => void updateChat(chat.id, { systemUser: actions.systemUser, pinned: !chat.pinned }),
                  onFork: () => void forkChat(chat.id, actions.systemUser).then((forked) => actions.onOpenChat?.(forked.id)),
                  onEnd: () => setConfirmingEnd(true),
                  onSwitchToTmux: actions.onSwitchChatToTmux,
                })),
              }}
              onClose={closeMenu}
            />
          </div>,
          document.body
        )}
      {confirmingEnd &&
        chat &&
        createPortal(
          <div className="relative z-[80]" onDoubleClick={(event) => event.stopPropagation()}>
            <EndChatDialog
              title={title}
              onCancel={() => setConfirmingEnd(false)}
              onConfirm={() => {
                setConfirmingEnd(false)
                void endChat(chat, actions.systemUser).then(() => {
                  close()
                  actions.onChatDeleted?.(chat.id)
                })
              }}
            />
          </div>,
          document.body
        )}
    </div>
  )
}
