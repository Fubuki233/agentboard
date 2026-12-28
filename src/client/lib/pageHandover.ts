/**
 * pageHandover.ts - Carries unsent text and the open chat over a page reload (a new build,
 * or a phone that dropped the page in the background). Kept per browser tab, used once.
 */
import { composerDrafts, newSessionDraft, seedComposer } from './newSessionDraft'

const HANDOVER_KEY = 'agentboard-page-handover'

interface OpenChat {
  chatId: string
  slot: string
}

type HandoverStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

let reopenChat: OpenChat | null = null

function tabStorage(): HandoverStorage | undefined {
  try {
    return globalThis.sessionStorage
  } catch {
    return undefined
  }
}

export function savePageHandover(
  openChatId: string | null,
  slot: string | null,
  storage: HandoverStorage | undefined = tabStorage()
): void {
  const drafts = composerDrafts()
  const newSessionText = newSessionDraft.text
  const openChat = openChatId && slot ? { chatId: openChatId, slot } : null
  try {
    if (!openChat && !newSessionText && Object.keys(drafts).length === 0) {
      storage?.removeItem(HANDOVER_KEY)
      return
    }
    storage?.setItem(HANDOVER_KEY, JSON.stringify({ drafts, newSessionText, openChat }))
  } catch {
    // Without storage the reload starts empty, as it would have anyway.
  }
}

export function restorePageHandover(storage: HandoverStorage | undefined = tabStorage()): void {
  reopenChat = null
  try {
    const saved = storage?.getItem(HANDOVER_KEY)
    if (!saved) return
    storage?.removeItem(HANDOVER_KEY)
    const { drafts, newSessionText, openChat } = JSON.parse(saved) as Record<string, unknown>
    for (const [chatId, text] of Object.entries(drafts ?? {})) {
      if (typeof text === 'string') seedComposer(chatId, text)
    }
    if (typeof newSessionText === 'string') newSessionDraft.text = newSessionText
    const { chatId, slot } = (openChat ?? {}) as Partial<OpenChat>
    if (typeof chatId === 'string' && typeof slot === 'string') reopenChat = { chatId, slot }
  } catch {
    // Unreadable data counts as none.
  }
}

/** The chat that was open before the reload, once, and only in the slot it was open in. */
export function takeReopenChat(slot: string | null): string | null {
  if (!reopenChat || reopenChat.slot !== slot) return null
  const { chatId } = reopenChat
  reopenChat = null
  return chatId
}
