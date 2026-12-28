/**
 * chatFirstPaint.ts - How much of a chat to mount in the first paint after it is
 * opened: enough newest messages to fill the screen. The rest mount right after,
 * so a switch shows the chat before its whole history has rendered.
 */
import type { ChatMessage } from '@shared/acp'

const MIN_MESSAGES = 3
const MAX_MESSAGES = 12
const ENOUGH_WEIGHT = 6000
/** A tool call or other part draws about as much as this many characters of text. */
const PART_WEIGHT = 300

/** Index of the first message to mount in a chat's first paint; 0 mounts them all. */
export function firstPaintStart(messages: ChatMessage[]): number {
  let start = messages.length
  let weight = 0
  while (start > 0) {
    start -= 1
    const message = messages[start]!
    weight += message.content.length + PART_WEIGHT * message.parts.length
    const taken = messages.length - start
    if (taken >= MAX_MESSAGES || (taken >= MIN_MESSAGES && weight >= ENOUGH_WEIGHT)) break
  }
  return start
}
