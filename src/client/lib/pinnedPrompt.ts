/**
 * pinnedPrompt.ts - Which user prompt a chat pins to its top: the latest one that has
 * scrolled out above, and only while no prompt is on screen.
 */
import type { ChatMessage } from '@shared/acp'

export interface PromptPlace {
  /** Entirely above the visible area. */
  above: boolean
  /** At least partly on screen. */
  visible: boolean
}

export function pinnedPromptId(
  order: string[],
  places: ReadonlyMap<string, PromptPlace>
): string | null {
  let pinned: string | null = null
  for (const id of order) {
    const place = places.get(id)
    if (place?.above) pinned = id
    else if (place?.visible) return null
  }
  return pinned
}

export function promptText({ content, attachments }: Pick<ChatMessage, 'content' | 'attachments'>): string {
  return content.trim() || (attachments ?? []).map((attachment) => attachment.name).join('、')
}
