/**
 * endChat.ts - Ends an ACP chat: stops a running turn, then archives it.
 */
import type { AcpChatSummary } from '@shared/acp'
import { useChatStore } from '../stores/chatStore'

export async function endChat(chat: AcpChatSummary, systemUser: string): Promise<void> {
  const { stopTurn, updateChat } = useChatStore.getState()
  if (chat.liveStatus !== 'idle') await stopTurn(chat.id, systemUser).catch(() => {})
  await updateChat(chat.id, { systemUser, archived: true })
}
