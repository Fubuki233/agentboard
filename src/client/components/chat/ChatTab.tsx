/**
 * ChatTab.tsx - Dockview tab header for an ACP chat session.
 */
import type { IDockviewPanelHeaderProps } from 'dockview-react'
import { XCloseIcon } from '@untitledui-icons/react/line'
import type { AgentType } from '@shared/types'
import { getChatStatusMeta } from '../../lib/sessionBoard'
import { useChatStore } from '../../stores/chatStore'
import AgentIcon from '../AgentIcon'
import StatusGlyph from '../StatusGlyph'
import type { ChatTabParams } from '../workspaceContext'

export default function ChatTab({ params, api }: IDockviewPanelHeaderProps<ChatTabParams>) {
  const chat = useChatStore((state) => state.chats.find((c) => c.id === params.chatId))
  const liveTurn = useChatStore((state) => state.liveTurns[params.chatId])
  const isUnread = useChatStore((state) => state.unreadChatIds.includes(params.chatId))
  const title = chat?.title || '新聊天'
  const agentType = (chat?.agentId || 'agy') as AgentType
  const { column, label: statusLabel } = getChatStatusMeta(chat, liveTurn, isUnread)

  return (
    <div
      className={`group flex h-full max-w-[200px] items-center gap-1.5 px-2 text-xs transition-colors ${
        isUnread ? 'bg-waiting/15 text-waiting' : 'text-primary'
      }`}
      onDoubleClick={() => {
        if (params.preview) api.updateParameters({ preview: false })
      }}
      title={chat ? `${title} (${chat.cwd})` : title}
      data-testid={`chat-tab-${params.chatId}`}
    >
      <AgentIcon agentType={agentType} className="h-3.5 w-3.5 shrink-0 text-secondary" />
      <span className={`min-w-0 flex-1 truncate ${params.preview ? 'italic' : ''}`}>
        {title}
      </span>
      <span
        className="inline-flex shrink-0 items-center"
        title={statusLabel}
        aria-label={statusLabel}
        data-testid={`chat-tab-status-${params.chatId}`}
        data-status={column}
      >
        <StatusGlyph column={column} className="h-3.5 w-3.5" />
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
    </div>
  )
}
